
/**
* Saves the simulated volumes as OpenVDB files, and opens them again.
*
* VDB files saved with the "resume" option contain the complete scene (programs, settings and all the simulated fields),
* so opening one carries on the simulation from that moment. Files from any other application can be
* opened too, which puts their smoke, fire and velocity into a simulation of their own.
*
* @constructor
*/
var VolumeIO = function()
{
    this.busy = false;          // true while the simulation should wait for us
    this.settings = {
        density: true,
        temperature: true,
        velocity: true,
        resume: true,           // save everything needed to carry on from here
        z_up: false             // are imported files from an application where z is up?
    };
}

// Let the browser do other things for a moment. (Unlike timers, this is not slowed down in background tabs)
VolumeIO.pause = function()
{
    return new Promise(resolve => {
        let channel = new MessageChannel();
        channel.port1.onmessage = resolve;
        channel.port2.postMessage(0);
    });
}

/** Run a job (a generator, see GLU.Pacer) while staying responsive */
VolumeIO.complete = async function(job)
{
    let start = performance.now();
    for (const work of job)
        if (performance.now() - start > 25.0)
        {
            await VolumeIO.pause();
            start = performance.now();
        }
}

/** Do something which needs the simulation to stand still. Any timestep in progress is completed first. */
VolumeIO.prototype.exclusive = async function(task)
{
    if (this.busy) return;
    this.busy = true;
    try
    {
        while (trinity.solving) await new Promise(resolve => setTimeout(resolve, 5));
        return await task();
    }
    catch (e)
    {
        console.error(e);
        trinity.notify(e.message, true);
    }
    finally { this.busy = false; }
}

/** Names for files, such as "trinity-nuke" and "trinity-nuke-12.50s" */
VolumeIO.prototype.scene_slug = function()
{
    let name = (trinity.preset_selection || 'scene').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return name.startsWith('trinity') ? name : 'trinity-' + name;
}

VolumeIO.prototype.filename = function() { return `${this.scene_slug()}-${trinity.getSolver().time.toFixed(2)}s`; }

///////////////////////////////////////////////////////////////
// Writing VDB files
///////////////////////////////////////////////////////////////

// Kernels used only here, which are compiled when first needed
VolumeIO.prototype.getKernel = function(name, source, options)
{
    this.kernels = this.kernels || {};
    let existing = this.kernels[name];
    if (existing && existing.source == source) return existing;
    let kernel = options.bricks ? new GLU.BrickKernel(name, source, options) : new GLU.Kernel(name, source, options);
    if (!kernel.finish()) throw new Error('could not compile ' + name);
    kernel.source = source;
    if (existing) existing.dispose();
    return this.kernels[name] = kernel;
}

/** Temperature of the undisturbed air, as a function of height in voxels of a given size (see VDB.Grid) */
VolumeIO.airProfile = (solver) => (h) => {
    let S = solver.settings;
    let domain = solver.getDomain();
    return { start: S.air_temperature - S.lapse_rate*(domain.boundsMin[1] + 0.5*h), slope: -S.lapse_rate*h, least: Math.min(S.air_temperature, 216.65) };
};

/**
* Decide what to save. Returns a list of grids (see VDB.Grid), and for each, which channel of which texture it comes from.
* The possible contents are:
*
*   density:       extinction coefficient, i.e. optical depth per unit length
*   temperature:   (in Kelvin, if the scene is in SI units)
*   v:             velocity
*   structure:     for cities, what each voxel is, its damage, and how fiercely it is burning
*
* and with the "resume" option, all the other fields which the scene makes use of, and the temperature etc. of the
* clear air outside the smoke.
*
* If the voxels are not all the same size, the first three are resampled (see evenBlocks, whose result is then needed here). The fields which are only used to
* carry on from here are saved as they are, as if they did have the same size. Their names start with "grid_".
*/
VolumeIO.describeGrids = function(solver, options, even=null)
{
    let S = solver.settings;
    let domain = solver.getDomain();
    let bricks = solver.getBricks();

    // VDB voxels have their centers, rather than their corners, at integer positions
    let transform = h => [0, 1, 2].map(row => [0, 1, 2].map(column => (row == column) ? h : 0.0).concat([domain.boundsMin[row] + 0.5*h]));
    let fine = transform(domain.dL/(bricks ? bricks.scale : 1));
    let coarse = transform(domain.dL);

    let grids = [];
    let add = (source, channel, description) => {
        let isCoarse = ['velocity', 'faces', 'coarse', 'pattern0', 'pattern1'].includes(source);
        let placement = (source == 'even') ? transform(even.voxel) : (source == 'even-velocity') ? transform(even.voxel*bricks.scale) : isCoarse ? coarse : fine;
        if (even && !source.startsWith('even') && !description.transform) description.name = 'grid_' + description.name;
        if (description.air) description = Object.assign({}, description, { air: description.air(placement[0][0]) });
        grids.push({ source: source, channel: channel, grid: new VDB.Grid(Object.assign({ type: 'float', transform: placement }, description)) });
    };
    let warmth = { gridClass: 'fog volume', threshold: S.si_units ? 0.5/S.air_temperature : 1.0e-5, air: S.si_units ? VolumeIO.airProfile(solver) : null };
    if (options.density || options.resume)
        add(even ? 'even' : 'medium', 0, { name: 'density', gridClass: 'fog volume', threshold: 1.0e-5/domain.dL });
    if (even && options.temperature && S.channels[0])
        add('even', 1, Object.assign({ name: S.channels[0] }, warmth));
    S.channels.forEach((name, c) => {
        if (!name) return;
        if (!options.resume && !(c == 0 && options.temperature && !even)) return;
        let description = (c == 0) ? warmth : { gridClass: 'fog volume', threshold: 1.0e-5 };
        add('T', c, Object.assign({ name: name }, description));
        if (options.resume && bricks) add('coarse', c, Object.assign({ name: 'coarse_' + name }, description));
    });
    // (the coordinates which the gas carries along, so that the billows on its surface carry on too)
    if (options.resume && solver.usesBillows())
        for (const n of [0, 1]) add('pattern' + n, 0, { name: 'pattern' + n, type: 'vec3s', threshold: 1.0e-3 });
    if (options.resume && S.use_medium)
    {
        add('absorption', 0, { name: 'absorption', type: 'vec3s', threshold: 1.0e-6 });
        add('scattering', 0, { name: 'scattering', type: 'vec3s', threshold: 1.0e-6 });
    }
    let structure = solver.getStructure();
    if (structure)
    {
        // (see shaders/structure-common.glsl)
        let h = structure.voxel;
        let center = [0, 1, 2].map(a => domain.boundsMin[a] + domain.anchor[a]*domain.L[a]);
        let placement = { transform: [0, 1, 2].map(row => [0, 1, 2].map(column => (row == column) ? h : 0.0).concat([center[row] + (0.5 - domain.anchor[row]*structure.N[row])*h])) };
        add('structure', 0, Object.assign({ name: 'structure', type: 'vec3s' }, placement));
        if (options.resume) add('structure', 3, Object.assign({ name: 'structure_fuel' }, placement));
        if (options.resume && structure.model)
        {
            // (see shaders/structure-pieces.glsl)
            add('origin', 0, Object.assign({ name: 'structure_moved', type: 'vec3s' }, placement));
            add('origin', 3, Object.assign({ name: 'structure_moved_further' }, placement));
            add('motion', 0, Object.assign({ name: 'structure_motion', type: 'vec3s' }, placement));
            add('motion', 3, Object.assign({ name: 'structure_strength' }, placement));
        }
    }
    if (options.velocity || (options.resume && !even))
        add(even ? 'even-velocity' : 'velocity', 0, { name: 'v', type: 'vec3s', threshold: 1.0e-4*domain.dL/Math.max(1.0e-9, S.timestep), vectorType: 'contravariant relative' });
    // (the solver stores each component of the velocity in the middle of a face of the voxel, rather than at its center)
    if (options.resume)
        add('faces', 0, { name: 'v_staggered', type: 'vec3s', gridClass: 'staggered', vectorType: 'contravariant relative' });
    return grids;
}

/** Evaluate the density of the current state (in scenes without a sparse grid). Returns the texture it is written to. (This one, and that of the
*   velocity below, are only used in the middle of each timestep, so can be overwritten) */
VolumeIO.prototype.evaluateDensity = function*(solver)
{
    yield* this.getKernel('export', VolumeIO.mediumShader(solver) + '\n#define uExportScale 1\n' + Shaders['export-medium'], { slab: 4, preamble: 'init();' }).jobs(
        [solver.T[1]], VolumeIO.mediumUniforms(solver));
    return solver.T[1];
}

/** What is needed to evaluate the optical properties of the gas */
VolumeIO.mediumShader = function(solver)
{
    return Renderer.programOptions() + solver.commonShader() + trinity.getProgramGlsl(['common', 'collide', 'render'])
         + (solver.getBricks() ? '#define HAS_BRICKS\n' + Shaders['bricks'] : '') + solver.billowsShader() + Shaders['render-medium'];
}

VolumeIO.mediumUniforms = function(solver)
{
    solver.setGridUniforms(solver.getDomain(), solver.time, 0.0);
    return Object.assign({}, solver.getUserUniforms(), solver.uniforms_grid, trinity.getRenderer().mediumUniforms(), solver.scalarUniforms(0),
                         solver.getBricks() ? solver.getBricks().getUniforms() : {}, solver.billowUniforms());
}

/** In scenes with a sparse grid, evaluate the density (if the source is 'medium') or the stored fields (if it is 'T') of everything which it contains, all at its
*   finest level. This works in the same way as evaluateEven */
VolumeIO.prototype.evaluateBricks = function*(solver, source, most=Infinity)
{
    let bricks = solver.getBricks();
    let uniforms = VolumeIO.mediumUniforms(solver);
    let kernel = (source == 'medium') ? this.getKernel('export-bricks', VolumeIO.mediumShader(solver) + '\n#define uExportScale uScale\n' + Shaders['export-medium'], { bricks: true, preamble: 'init();' })
                                      : this.getKernel('export-fields', solver.commonShader() + Shaders['bricks'] + Shaders['export-fields'], { bricks: true });
    yield* VolumeIO.evaluateBlocks(solver, kernel, uniforms, bricks.listBricks(bricks.current), most);
}

/** Run one of these programs for some blocks of 16^3 voxels, given their positions. Yields batches of them: for each, the texture which they were written to, and a list
*   of blocks of 8^3 texels in the same form as that from listBlocks */
VolumeIO.evaluateBlocks = function*(solver, kernel, uniforms, blocks, most)
{
    let bricks = solver.getBricks();
    let [nx, ny, nz] = bricks.tiles;
    let batch = Math.min(most, nx*ny*nz);
    for (let first=0; first<blocks.length; first+=batch)
    {
        let rows = Array.from({length: nz}, () => []);
        blocks.slice(first, first + batch).forEach((block, n) => { let z = Math.floor(n/(nx*ny)); rows[z].push({ tile: [n % nx, Math.floor(n/nx) % ny, z], brick: block }); });
        bricks.selected.set(rows);
        GLU.complete(kernel.jobs(bricks.selected, bricks.pools[1], uniforms));
        yield { texture: bricks.pools[1], layers: VolumeIO.listBlocks(solver, 'T', bricks.pools[1].size, rows) };
    }
}

/** Evaluate the velocity at the center of each voxel. Returns the texture it is written to. */
VolumeIO.prototype.evaluateVelocity = function*(solver)
{
    solver.setGridUniforms(solver.getDomain(), solver.time, 0.0);
    yield* this.getKernel('export-velocity', Renderer.programOptions() + trinity.getSolver().commonShader() + Shaders['export-velocity'], { slab: 8 }).jobs(
        [solver.V[1]], Object.assign({ V_sampler: solver.V[0] }, solver.uniforms_grid));
    return solver.V[1];
}

/** Most other applications need voxels which are all the same size. If they are not (see shaders/grid.glsl), this chooses a size for them to be resampled at, and
*   returns this, and the positions of blocks of 16^3 such voxels which cover all of the smoke */
VolumeIO.evenBlocks = function(solver)
{
    const B = BrickGrid.BRICK;
    let bricks = solver.getBricks();
    if (!solver.isStretched() || !bricks) return null;
    let domain = solver.getDomain();
    let volume = 0.0;
    let boxes = bricks.listTiles(bricks.current).flat().map(({brick, level}) => {
        let [low, high] = [0, 1].map(side => brick.map((x, a) => domain.position((x + side)*(B << level)/bricks.scale, a) - domain.boundsMin[a]));
        volume += high.reduce((product, x, a) => product*(x - low[a]), 1.0);
        return [low, high];
    });

    // As small as the smallest there are now, unless that would take many more of them
    let voxel = Math.max(domain.dL/bricks.scale, Math.cbrt(volume/(3.0*B*B*B*Math.max(1, boxes.length))));
    let size = B*voxel;
    let blocks = new Set();
    for (const [low, high] of boxes)
    {
        let [a, b] = [low.map(x => Math.floor(x/size + 1.0e-4)), high.map(x => Math.ceil(x/size - 1.0e-4))];
        for (let k=a[2]; k<b[2]; ++k)
            for (let j=a[1]; j<b[1]; ++j)
                for (let i=a[0]; i<b[0]; ++i) blocks.add([i, j, k].join());
    }
    return { voxel: voxel, blocks: Array.from(blocks, key => key.split(',').map(Number)) };
}

/** Evaluate the density and temperature in these blocks, or the velocity (at a lower resolution). See evaluateBlocks for what this returns */
VolumeIO.prototype.evaluateEven = function*(solver, even, velocity=false, most=Infinity)
{
    let bricks = solver.getBricks();
    let uniforms = Object.assign(VolumeIO.mediumUniforms(solver), { V_sampler: solver.V[0], uEvenVoxel: even.voxel*(velocity ? bricks.scale : 1) });
    let source = (velocity ? '#define EXPORT_VELOCITY\n' : '') + VolumeIO.mediumShader(solver) + Shaders['export-even'];
    let kernel = this.getKernel(velocity ? 'export-even-velocity' : 'export-even', source, { bricks: true, preamble: 'init();' });
    let blocks = velocity ? Array.from(new Set(even.blocks.map(block => block.map(x => Math.floor(x/bricks.scale)).join())), key => key.split(',').map(Number)) : even.blocks;
    yield* VolumeIO.evaluateBlocks(solver, kernel, uniforms, blocks, most);
}

/** Those of the sources listed by describeGrids which are worked out a batch at a time, by one of the above. Returns nothing for the others */
VolumeIO.prototype.evaluateBatches = function(solver, source, even, most=Infinity)
{
    let bricks = solver.getBricks();
    if (source.startsWith('even')) return this.evaluateEven(solver, even, source == 'even-velocity', most);
    if (bricks && (source == 'medium' || (source == 'T' && bricks.has.includes(2)))) return this.evaluateBricks(solver, source, most);
    return null;
}

/** The textures which already contain the fields of the current state, by the names used by describeGrids */
VolumeIO.stateTextures = function(solver)
{
    let structure = solver.getStructure();
    return { T: solver.getBricks() ? solver.getBricks().pools[0] : solver.T[0], coarse: solver.T[0], faces: solver.V[0],
             pattern0: solver.offsets[0][0], pattern1: solver.offsets[0][1], absorption: solver.absorption[0], scattering: solver.scattering[0],
             structure: structure && structure.state[0], origin: structure && structure.model && structure.origin[0], motion: structure && structure.model && structure.motion[0] };
}

/** The blocks of 8^3 texels which make up a texture, each of which becomes a leaf of a VDB grid. These are
*   listed for each layer of blocks, as { texel: position of the lowest corner in the texture, origin: position in the grid }.
*   @param {object[][]} [tiles] - for the sparse grid, which tiles to include (defaults to all, see BrickGrid.listTiles) */
VolumeIO.listBlocks = function(solver, source, size, tiles)
{
    let bricks = solver.getBricks();
    let layers = [];
    if (['structure', 'origin', 'motion'].includes(source))
        return solver.getStructure().rows.map(row => row.map(({tile, brick}) => ({ texel: tile.map(x => x*Structure.BRICK), origin: brick.map(x => x*Structure.BRICK) })));
    if (bricks && (source == 'T' || source == 'medium'))
    {
        const B = BrickGrid.BRICK, TILE = BrickGrid.TILE;
        for (const row of tiles || bricks.listTiles(bricks.current))
            for (const dz of [0, 8])
            {
                let blocks = [];
                for (const {tile, brick} of row)
                    for (const dy of [0, 8])
                        for (const dx of [0, 8])
                            blocks.push({ texel: [tile[0]*TILE + 1 + dx, tile[1]*TILE + 1 + dy, tile[2]*TILE + 1 + dz],
                                          origin: [brick[0]*B + dx, brick[1]*B + dy, brick[2]*B + dz] });
                layers.push(blocks);
            }
        return layers;
    }
    for (let z=0; z<size[2]; z+=8)
    {
        let blocks = [];
        for (let y=0; y<size[1]; y+=8)
            for (let x=0; x<size[0]; x+=8)
                blocks.push({ texel: [x, y, z], origin: [x, y, z] });
        layers.push(blocks);
    }
    return layers;
}

/** Unless everything is to be saved, the velocity is only needed close to the smoke. This returns a function of position in the coarse
*   grid which decides that, given the grid of the density (after it has been filled). */
VolumeIO.nearSmoke = function(solver, density)
{
    let scale = solver.getBricks() ? solver.getBricks().scale : 1;
    let near = new Set();
    for (const leaf of density.leaves)
        for (let n=0; n<27; ++n)
            near.add(leaf.origin.map((x, a) => Math.floor((x/scale + ([n % 3, Math.floor(n/3) % 3, Math.floor(n/9)][a] - 1)*8/scale)/8)*8).join());
    return origin => near.has(origin.join());
}

/** Information to store in the file, including the complete scene with the "resume" option */
VolumeIO.describeFile = function(solver, options)
{
    let metadata = [['creator', 'string', 'Trinity (https://github.com/jamportz/Trinity)'], ['time', 'float', solver.time]];
    if (options.resume)
        metadata.push(['trinity_scene', 'string', JSON.stringify(Object.assign({ TIME: solver.time, FRAME: solver.frame, PATTERN: solver.pattern_phase }, trinity.get_state()))]);
    return metadata;
}

/** Write the current state of the simulation to a VDB file (see describeGrids).
* @returns {Blob} */
VolumeIO.prototype.createVDB = async function(options)
{
    let solver = trinity.getSolver();
    if (!solver.compiled_successfully || solver.frame == 0) throw new Error('There is nothing to save yet');
    let even = VolumeIO.evenBlocks(solver);
    let grids = VolumeIO.describeGrids(solver, options, even);
    let textures = VolumeIO.stateTextures(solver);
    let io = this;

    // Read each texture back, 8 layers at a time
    let start = performance.now();
    let read = async function(source, texture, layers)
    {
        let [w, h, d] = texture.size;
        let texels = new Float32Array(32*w*h);
        let outputs = grids.filter(g => g.source == source).map(g => ({ grid: g.grid, channel: g.channel, values: new Float32Array(512*g.grid.components) }));
        for (const blocks of layers)
        {
            if (!blocks.length) continue;
            let first = blocks[0].texel[2];
            let count = Math.min(8, d - first);
            for (let k=0; k<count; ++k)
                texture.readLayer(first + k, texels.subarray(4*w*h*k, 4*w*h*(k + 1)));
            for (const {texel, origin} of blocks)
            {
                for (const {grid, channel, values} of outputs)
                {
                    let C = grid.components;
                    let n = 0;
                    for (let i=0; i<8; ++i)
                        for (let j=0; j<8; ++j)
                            for (let k=0; k<8; ++k)
                            {
                                let inside = (texel[0] + i < w && texel[1] + j < h && k < count);
                                let t = 4*((k*h + texel[1] + j)*w + texel[0] + i) + channel;
                                for (let c=0; c<C; ++c) values[n++] = inside ? texels[t + c] : 0.0;
                            }
                    grid.add(origin, values);
                }
                if (performance.now() - start > 50.0)
                {
                    await VolumeIO.pause();
                    start = performance.now();
                }
            }
        }
    };
    let sources = new Set(grids.map(g => g.source));
    await VolumeIO.complete((function*() {
        if (sources.has('medium') && !solver.getBricks()) textures.medium = yield* io.evaluateDensity(solver);
        if (sources.has('velocity')) textures.velocity = yield* io.evaluateVelocity(solver);
    })());
    for (const source of sources)
    {
        let batches = this.evaluateBatches(solver, source, even);
        if (batches)
        {
            for (const { texture, layers } of batches) await read(source, texture, layers);
            continue;
        }
        let density = grids.find(g => g.source == 'medium');
        let wanted = (source == 'velocity' && density && !options.resume) ? VolumeIO.nearSmoke(solver, density.grid) : () => true;
        await read(source, textures[source], VolumeIO.listBlocks(solver, source, textures[source].size).map(layer => layer.filter(block => wanted(block.origin))));
    }
    return new Blob(VDB.write(grids.map(g => g.grid), VolumeIO.describeFile(solver, options)), { type: 'application/octet-stream' });
}

/** Save the current state as a VDB file */
VolumeIO.prototype.exportVDB = function()
{
    return this.exclusive(async () => {
        trinity.notify('Writing VDB file…');
        let name = this.filename() + '.vdb';
        let blob = await this.createVDB(this.settings);
        Trinity.download(blob, name);
        trinity.notify(`Saved ${name} (${(blob.size/1.0e6).toFixed(1)} MB)`);
    });
}

///////////////////////////////////////////////////////////////
// Reading VDB files
///////////////////////////////////////////////////////////////

/** Open a VDB file */
VolumeIO.prototype.open = function(file)
{
    return this.exclusive(async () => {
        trinity.notify(`Reading ${file.name}…`);
        await new Promise(resolve => setTimeout(resolve, 30)); // (so that the message appears)
        let data = VDB.read(await file.arrayBuffer());
        if (!data.grids.some(grid => grid.leaves.length || grid.tiles.length))
            throw new Error(`${file.name} contains no volumes which can be read` + (data.skipped.length ? ` (${data.skipped[0].reason})` : ''));
        if (data.metadata.trinity_scene) await this.resume(data);
        else await this.importScene(data, file.name);
        trinity.notify(`Opened ${file.name}`);
    });
}

/** Carry on from a file saved by createVDB */
VolumeIO.prototype.resume = async function(data)
{
    let state = JSON.parse(data.metadata.trinity_scene);
    if (state.SOLVER_STATE && state.SOLVER_STATE.structure) await trinity.fetch_city(state.SOLVER_STATE.structure);
    trinity.preset_selection = state.NAME || 'Saved scene';
    if (!trinity.load_state(state)) throw new Error('The scene stored in this file is not valid');
    let S = trinity.getSolver().settings;
    let samplers = {};
    let stretched = trinity.getSolver().isStretched();
    for (const grid of data.grids)
    {
        // (see describeGrids)
        if (stretched && ['density', 'v', S.channels[0]].includes(grid.name)) continue;
        if (stretched) grid.name = grid.name.replace(/^grid_/, '');

        // Files contain the temperature in kelvin, but the simulation works with the lightness of the gas (see shaders/atmosphere.glsl)
        if (S.si_units && (grid.name == S.channels[0] || grid.name == 'coarse_' + S.channels[0]))
            for (const leaf of grid.leaves)
                for (let i=0; i<512; ++i)
                {
                    if (!(leaf.mask[i >> 3] & (1 << (i & 7)))) continue;
                    let height = grid.transform[1][1]*(leaf.origin[1] + ((i >> 3) & 7)) + grid.transform[1][3];
                    leaf.values[i] = 1.0 - trinity.getSolver().airTemperature(height)/leaf.values[i];
                }
        samplers[grid.name] = new VDB.Sampler(grid);
    }
    let channels = S.channels.map(name => samplers[name] || null);
    let coarse = S.channels.map(name => samplers['coarse_' + name] || null);
    let stored = channels.filter(sampler => sampler);
    let sample = list => (x, y, z, out) => { for (let c=0; c<4; ++c) out[c] = list[c] ? list[c].sample(x, y, z) : 0.0; };
    let velocity = samplers.v ? (x, y, z, component) => samplers.v.sample(x, y, z, component) : null;
    if (samplers.v_staggered)
    {
        let offsets = [0, 1, 2].map(component => [0, 1, 2].map(a => (a == component) ? 0.5/samplers.v_staggered.inverse[a][a] : 0.0));
        velocity = (x, y, z, component) => { let o = offsets[component]; return samplers.v_staggered.sample(x + o[0], y + o[1], z + o[2], component); };
    }
    await this.restore({
        time: state.TIME,
        frame: state.FRAME,
        covers: trinity.getSolver().getBricks() ? (x, y, z) => stored.some(sampler => sampler.covers(x, y, z)) : () => true,
        scalars: sample(channels),
        coarse: coarse.some(sampler => sampler) ? sample(coarse) : null,
        velocity: velocity,
        patterns: samplers.pattern0 && samplers.pattern1 ? [samplers.pattern0, samplers.pattern1] : null,
        pattern_phase: state.PATTERN || 0.0,
        absorption: samplers.absorption,
        scattering: samplers.scattering,
        structure: samplers.structure ? [samplers.structure, samplers.structure_fuel,
                                         samplers.structure_moved ? [[samplers.structure_moved, samplers.structure_moved_further], [samplers.structure_motion, samplers.structure_strength]] : []] : null
    });
}

VolumeIO.prototype.restore = async function(state)
{
    let solver = trinity.getSolver();
    await trinity.compiled();
    await VolumeIO.complete(solver.restoreJobs(state));
    trinity.follow_domain();
    trinity.getRenderer().resetLighting();
}

/** Make a scene from a file which came from some other application */
VolumeIO.prototype.importScene = async function(data, filename)
{
    // Identify the grids by their names
    let find = (names, components) => {
        for (const name of names)
        {
            let grid = data.grids.find(g => g.name.toLowerCase() == name && g.components == components);
            if (grid) return grid;
        }
        return null;
    };
    let temperature = find(['temperature', 'temp', 'heat', 'flame', 'flames', 'fire', 'burn'], 1);
    let density = find(['density', 'smoke', 'soot', 'cloud', 'fog', 'extinction'], 1)
               || data.grids.find(g => g.components == 1 && g != temperature && (g.leaves.length || g.tiles.length));
    let velocity = find(['v', 'vel', 'velocity'], 3);
    let components = [0, 1, 2].map(a => find(['vel', 'v', 'velocity'].flatMap(s => ['.', '_', ''].map(dot => s + dot + 'xyz'[a])), 1));
    let main = density || temperature;
    if (!main) throw new Error('This file does not contain a density or temperature grid');

    let zUp = this.settings.z_up || Object.keys(data.metadata).some(key => /^blender/.test(key));

    // A level set (the distance from a surface) is turned into smoke of the same shape
    if (density && density.metadata.class == 'level set')
    {
        let h = Math.hypot(density.transform[0][0], density.transform[1][0], density.transform[2][0]);
        let solid = x => Math.min(1.0, Math.max(0.0, 0.5 - 0.5*x/h));
        for (const leaf of density.leaves) leaf.values = leaf.values.map(solid);
        for (const tile of density.tiles) { tile.value = tile.value.map(solid); tile.active = tile.active || tile.value[0] > 0.0; }
        density.background = density.background.map(solid);
    }

    // Find the bounds of the data, in our world space (where y is up)
    let toWorld = (m, p) => m.map(r => r[0]*p[0] + r[1]*p[1] + r[2]*p[2] + r[3]);
    let fromFile = p => zUp ? [p[0], p[2], -p[1]] : p;
    let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const grid of [density, temperature])
    {
        let bounds = grid && VDB.bounds(grid);
        if (!bounds) continue;
        for (let n=0; n<8; ++n)
        {
            let p = fromFile(toWorld(grid.transform, [0, 1, 2].map(a => ((n >> a) & 1) ? bounds.max[a] : bounds.min[a])));
            for (let a=0; a<3; ++a) { min[a] = Math.min(min[a], p[a]); max[a] = Math.max(max[a], p[a]); }
        }
    }
    let size = max.map((x, a) => x - min[a]);
    if (!(Math.max(...size) > 0.0)) throw new Error('This file contains no active voxels');

    // Use voxels of the same size as the file, if there is enough memory for that. Leave some room for the smoke to move, especially upwards
    let solver = trinity.getSolver();
    let h = Math.hypot(main.transform[0][0], main.transform[1][0], main.transform[2][0]);
    let margin = 0.2*Math.max(...size);
    let room = size.map((x, a) => x + ((a == 1) ? 3.0 : 2.0)*margin);
    const detail = 4, most = 160;
    let quality = Math.max(0.25, solver.quality);
    let coarsest = Math.max(...room)/(most*quality);
    let voxel = (coarsest > detail*h) ? coarsest : detail*h;
    let N = room.map(x => Math.max(16, 8*Math.ceil(x/(8*voxel))));
    let corner = min.map((x, a) => x - 0.5*(N[a]*voxel - size[a])*((a == 1) ? 0.8 : 1.0));
    let snap = h*Math.max(1, Math.round(voxel/(detail*h)));
    let first = fromFile(toWorld(main.transform, [0, 0, 0])).map(x => x - 0.5*h);
    corner = corner.map((x, a) => first[a] + snap*Math.round((x - first[a])/snap)); // align the voxels with those of the file

    // Work out suitable units for the density and temperature
    let typical = grid => {
        let values = [];
        let step = Math.max(1, Math.floor(grid.leaves.length/2000));
        for (let n=0; n<grid.leaves.length; n+=step)
            for (let i=0; i<512; i+=7) if (grid.leaves[n].values[i] > 0.0) values.push(grid.leaves[n].values[i]);
        for (const tile of grid.tiles) if (tile.active) values.push(tile.value[0]);
        values.sort((a, b) => a - b);
        return values.length ? values[Math.floor(0.95*values.length)] : 1.0;
    };
    let preset = JSON.parse(JSON.stringify(Presets.table['Imported volume']));
    Object.assign(preset.solver, { Nx: N[0], Ny: N[1], Nz: N[2], voxel_size: voxel, detail: detail });
    preset.parameters.density_scale = density ? 25.0/(typical(density)*Math.max(...size)) : 0.0;
    let hottest = temperature ? typical(temperature) : 1.0;
    preset.parameters.temperature_scale = (hottest > 400.0) ? 1.0 : 1800.0/hottest;
    preset.parameters.glow = temperature ? 1.0 : 0.0;
    let center = min.map((x, a) => 0.5*(x + max[a]) - corner[a]);
    let extent = Math.max(...size);
    preset.camera = { pos: [center[0] + 0.5*extent, center[1] + 0.25*extent, center[2] + 1.9*extent], tar: center, near: 1.0e-3*extent, far: 100.0*extent, fov: 40.0 };
    trinity.preset_selection = filename.replace(/\.vdb$/i, '');

    // (N is the resolution wanted here, whatever the quality setting)
    let scaled = N.map(n => n/quality);
    Object.assign(preset.solver, { Nx: scaled[0], Ny: scaled[1], Nz: scaled[2], voxel_size: voxel*quality });
    trinity.presets.load(preset);

    let samplers = [temperature, density].map(grid => grid ? new VDB.Sampler(grid) : null);
    let V = velocity ? new VDB.Sampler(velocity) : null;
    let Vc = components.every(grid => grid) ? components.map(grid => new VDB.Sampler(grid)) : null;
    let toFile = (x, y, z) => { x += corner[0]; y += corner[1]; z += corner[2]; return zUp ? [x, -z, y] : [x, y, z]; };
    let start = {
        time: 0.0,
        frame: 1,
        covers: (x, y, z) => { let p = toFile(x, y, z); return samplers.some(s => s && s.covers(...p)); },
        scalars: (x, y, z, out) => {
            let p = toFile(x, y, z);
            out[0] = samplers[0] ? samplers[0].sample(...p) : 0.0;
            out[1] = samplers[1] ? samplers[1].sample(...p) : 0.0;
            out[2] = out[3] = 0.0;
        },
        velocity: (V || Vc) ? (x, y, z, component) => {
            let p = toFile(x, y, z);
            let [axis, sign] = zUp ? [[0, 1], [2, 1], [1, -1]][component] : [component, 1];
            return sign*(V ? V.sample(...p, axis) : Vc[axis].sample(...p));
        } : null
    };
    solver.initial_state = start; // (so that restarting goes back to it)
    await this.restore(start);

    // Show it as it is, until the user starts the simulation
    if (!solver.paused) trinity.pauseSimToggle();
}
