/**
* A city made of voxels, which the explosion can knock down, set on fire and turn to dust.
*
* The voxels fill a box which stays fixed while the domain of the gas expands around it. They start as the extruded map of a city
* (see js/city.js), and are then updated on the GPU along with the gas (see shaders/structure-*.glsl):
*
*   - the pressure and wind of the shock wave, as computed by the gas solver, break whatever is not strong enough
*   - the pieces fall, and are blown about
*   - the heat of the flash starts fires, which then spread
*
* Instead of a city, they can be any object defined by a scene, as a distance function in its "collide" program (see shaders/structure-model.glsl). These
* come apart in a more detailed way (see shaders/structure-pieces.glsl).
*
* In return, buildings slow down the wind, and crumbling and burning ones are sources of dust, heat and smoke. The "inject"
* and "influence" programs of a scene get this information from sampleStructure().
*
* Most of the box is empty air, since a few towers reach ten times higher than everything else. So only the bricks of 8^3 voxels which
* something could end up in are stored: those from the ground up to somewhat above the buildings.
*
* @constructor
* @param {object} map - { size: [nx, nz] in voxels, height: in voxels, voxel: size of each in meters,
*                         data: Float32Array with (height, material, shade, kind of ground) for each column,
*                         ground: Float32Array with the height of the ground at each column (optional),
*                         terrain: the same over a larger area, as { size: in texels, width: in meters, data: Float32Array } (optional),
*                         colors: Uint8Array with the RGBA color of the walls (optional, with zero alpha to use the usual color of the material),
*                         around: { size: in texels, width: in meters, data: Uint8Array with what covers a larger area } (optional),
*                         dense: set if this is not a city but a model, whose shape is only known to the GPU (so every brick has to be stored) }
*/
var Structure = function(map)
{
    this.map = map;
    this.model = !!map.dense;
    this.N = [map.size[0], map.height, map.size[1]];
    this.voxel = map.voxel;
    this.random = 1;
    this.hills = [0.0, 0.03];
    this.flattened = [0.0, 0.0]; // distances within which the shock wave was strong enough to flatten, and to damage, ordinary buildings

    // The lowest ground in each column of bricks, and the tallest building
    let [nx, ny, nz] = this.N;
    let [bx, by, bz] = this.size = this.N.map(n => n/Structure.BRICK);
    let low = new Float32Array(bx*bz).fill(Infinity);
    let high = new Float32Array(bx*bz);
    let tall = new Float32Array(bx*bz);
    for (let k=0, n=0; k<nz; ++k)
        for (let i=0; i<nx; ++i, ++n)
        {
            let b = (k >> 3)*bx + (i >> 3);
            let ground = map.ground ? map.ground[n] : 0.0;
            low[b] = Math.min(low[b], ground);
            high[b] = Math.max(high[b], ground);
            tall[b] = Math.max(tall[b], map.data[4*n]);
        }
    let bricks = [];
    if (this.model)
        for (let n=0; n<bx*by*bz; ++n) bricks.push([n % bx, Math.floor(n/bx) % by, Math.floor(n/(bx*by))]);
    else for (let k=0; k<bz; ++k)
        for (let i=0; i<bx; ++i)
        {
            // (the neighbors of tall buildings are taller too, to make room for falling pieces)
            let b = k*bx + i;
            let height = tall[b];
            for (let m=0; m<9; ++m)
            {
                let x = i + m % 3 - 1, z = k + Math.floor(m/3) - 1;
                if (x >= 0 && z >= 0 && x < bx && z < bz) height = Math.max(height, 0.6*tall[z*bx + x]);
            }
            if (height == 0.0) continue;
            let first = Math.floor(low[b]/this.voxel/Structure.BRICK);
            let last = Math.min(by, Math.ceil(((high[b] + height)/this.voxel + 1.0)/Structure.BRICK));
            for (let j=first; j<last; ++j) bricks.push([i, j, k]);
        }

    // Lay them out in the pool, filling whole layers as far as possible
    let limit = Math.min(256, Math.floor(GLU.max3D/Structure.BRICK));
    let across = Math.min(limit, Math.max(1, Math.ceil(Math.sqrt(bricks.length/Math.max(1, Math.round(Math.cbrt(bricks.length)/2))))));
    this.pool = [across, across, Math.max(1, Math.ceil(bricks.length/(across*across)))];
    this.rows = Array.from({length: this.pool[2]}, () => []);
    bricks.forEach((brick, n) => {
        let tile = [n % across, Math.floor(n/across) % across, Math.floor(n/(across*across))];
        this.rows[tile[2]].push({ tile: tile, brick: brick });
    });
}

Structure.BRICK = 8;
Structure.TURNS = 4; // (the same as in shaders/structure-busy.glsl)

/** Returns whether there was enough memory */
Structure.prototype.allocate = function()
{
    if (this.pool[2] > GLU.max3D/Structure.BRICK) return false;
    let summary = this.N.map(n => n/4);
    let ok = GLU.tryAllocate(() => {
        this.state = [0, 1].map(() => new GLU.Texture3D(this.pool.map(n => n*Structure.BRICK), 'rgba8'));
        this.table = new GLU.Texture3D(this.size, 'rgba8ui');
        this.summary = new GLU.Texture3D(summary, 'rgba8', {linear: true, mips: true});
        this.blocks = new GLU.Texture3D(this.size, 'rgba8');
        this.busy = new GLU.Texture3D(this.size, 'r8');
        this.mapTexture = new GLU.Texture3D([this.N[0], this.N[2], 1], 'rgba16f', {linear: true});
        this.colors = new GLU.Texture3D([this.N[0], this.N[2], 1], 'rgba8', {linear: true});
        let around = this.map.around || { size: 1, data: new Uint8Array(4) };
        this.around = new GLU.Texture3D([around.size, around.size, 1], 'rgba8', {linear: true});
        let terrain = this.map.terrain || { size: 1, width: 1.0e6 };
        this.terrain = new GLU.Texture3D([terrain.size, terrain.size, 1], 'rgba16f', {linear: true});
        this.textures = this.state.concat([this.table, this.summary, this.blocks, this.busy, this.mapTexture, this.colors, this.around, this.terrain]);
        if (this.model)
        {
            this.origin = [0, 1].map(() => new GLU.Texture3D(this.pool.map(n => n*Structure.BRICK), 'rgba8'));
            this.motion = [0, 1].map(() => new GLU.Texture3D(this.pool.map(n => n*Structure.BRICK), 'rgba16f'));
            this.movement = new GLU.Texture3D(summary, 'rgba16f', {linear: true});
            this.textures = this.textures.concat(this.origin, this.motion, [this.movement]);
        }
        return this.textures;
    });
    if (!ok) { this.textures = []; return false; }
    if (this.model)
    {
        this.columns = Math.ceil(Math.sqrt(this.size[2]));
        this.activity = new GLU.RenderTarget([new GLU.Texture([this.size[0]*this.columns, this.size[1]*Math.ceil(this.size[2]/this.columns)], 'rgba8')]);
        this.active = new GLU.TileList(); // the bricks which could change
    }

    let table = new Uint8Array(4*this.size[0]*this.size[1]*this.size[2]);
    for (const {tile, brick} of this.rows.flat())
        table.set([tile[0], tile[1], tile[2], 1], 4*((brick[2]*this.size[1] + brick[1])*this.size[0] + brick[0]));
    this.table.upload(table);
    this.tiles = new GLU.TileList();
    this.tiles.set(this.rows);
    return true;
}

Structure.prototype.dispose = function()
{
    (this.textures || []).forEach(t => t.dispose());
    [this.tiles, this.active, this.activity].forEach(t => t && t.dispose());
    this.tiles = this.active = this.activity = null;
    this.textures = [];
}

Structure.prototype.bytes = function()
{
    let voxels = Math.pow(Structure.BRICK, 3)*this.pool[0]*this.pool[1]*this.pool[2];
    return 4*((this.model ? 8 : 2)*voxels + this.N[0]*this.N[1]*this.N[2]/64 + 3*this.N[0]*this.N[2]);
}

/** What things can be made of. (In a city, GLASS means a tower) */
Structure.MATERIALS = { GLASS: 1, CONCRETE: 2, MASONRY: 3, WOOD: 4, TREE: 5, STEEL: 6, BRIDGE: 6 };

/** Definitions for the shaders, which include the optional functions that a model can define in its "collide" program */
Structure.programOptions = function()
{
    let code = trinity.getGlsl('collide');
    let materials = Object.entries(Structure.MATERIALS).map(([name, n]) => `#define ${name} ${n}\n`).join('');
    return materials + (trinity.getSolver().settings.structure.model ? '#define HAS_MODEL\n' : '')
         + (Solver.defines(code, 'float', 'structureLoad') ? '#define HAS_STRUCTURE_LOAD\n' : '');
}

/** The kernels which this needs, in the form used by Solver.compileShaders */
Structure.kernels = function(common)
{
    let prefix = common + Shaders['structure-common'];
    let model = !!trinity.getSolver().settings.structure.model;
    let bricks = { bricks: true, brick: Structure.BRICK, border: 0 };
    let kernels = {
        'structure-summary': [prefix, 'structure-summary', { slab: model ? 8 : 2, fields: model ? 2 : 1 }], // (in a city, it leaves out some of the bricks, which are two layers deep)
        'structure-blocks':  ['', 'structure-blocks', { slab: 8 }]
    };
    if (model)
    {
        let code = prefix + trinity.getProgramGlsl(['common', 'collide']) + Shaders['structure-model'];
        kernels['structure-initial']  = [code, 'structure-initial', Object.assign({ slab: 2, fields: 3, preamble: 'init();' }, bricks)];
        kernels['structure-pieces']   = [code, 'structure-pieces', Object.assign({ slab: 2, fields: 3, preamble: 'init();' }, bricks)];
        kernels['structure-activity'] = ['', 'structure-activity', { image: true }];
    }
    else
    {
        kernels['structure-initial'] = ['', 'structure-initial', Object.assign({ slab: 8 }, bricks)];
        let load = prefix + Shaders['blast-common'] + Shaders['structure-load'];
        kernels['structure-update']  = [load, 'structure-update', Object.assign({ slab: 8, cull: true }, bricks)];
        kernels['structure-busy']    = [load, 'structure-busy', { slab: 8 }];
    }
    return kernels;
}

Structure.prototype.getUniforms = function()
{
    return { structure_sampler: this.state[0], structure_table: this.table, summary_sampler: this.summary, blocks_sampler: this.blocks, busy_sampler: this.busy,
             origin_sampler: this.model && this.origin[0], motion_sampler: this.model && this.motion[0], movement_sampler: this.movement,
             map_sampler: this.mapTexture, colors_sampler: this.colors, around_sampler: this.around,
             terrain_sampler: this.terrain, uTerrainWidth: this.map.terrain ? this.map.terrain.width : 1.0e6, uHills: this.hills,
             uAroundWidth: this.map.around ? this.map.around.width : 0.0, uStructureN: this.N, uStructureH: this.voxel, uFlattened: this.flattened };
}

/** Put the map and the terrain in textures */
Structure.prototype.uploadMap = function()
{
    // (height, material, kind of ground plus 0.9 times shade, level of the ground)
    let { data, ground, terrain } = this.map;
    let packed = new Float32Array(data.length);
    for (let n=0; n<data.length; n+=4)
        packed.set([data[n], data[n + 1], data[n + 3] + 0.9*data[n + 2], ground ? ground[n/4] : 0.0], n);
    this.mapTexture.upload(packed);

    // (height, slope in each direction)
    let size = terrain ? terrain.size : 1;
    let heights = terrain ? terrain.data : [0.0];
    let spacing = terrain ? terrain.width/size : 1.0;
    let texels = new Float32Array(4*size*size);
    let slopes = [];
    for (let k=0, n=0; k<size; ++k)
        for (let i=0; i<size; ++i, n+=4)
        {
            let at = (i, k) => heights[Math.min(size - 1, Math.max(0, k))*size + Math.min(size - 1, Math.max(0, i))];
            let slope = [at(i + 1, k) - at(i - 1, k), at(i, k + 1) - at(i, k - 1)].map(d => d/(2.0*spacing));
            texels.set([at(i, k), ...slope], n);
            slopes.push(Math.hypot(...slope));
        }
    this.terrain.upload(texels);
    slopes.sort((a, b) => a - b);
    this.hills = [heights.reduce((a, b) => Math.max(a, b), 0.0), Math.max(0.03, slopes[Math.floor(0.998*slopes.length)])]; // the highest and steepest
}

/** Run one of the kernels which update the voxels */
Structure.prototype.run = function*(solver, name, output, uniforms, tiles=this.tiles)
{
    yield* solver.kernels[name].jobs(tiles, output, Object.assign({}, solver.uniforms_user, solver.uniforms_grid, uniforms));
}

Structure.prototype.initialize = function*(solver)
{
    this.uploadMap();
    this.colors.upload(this.map.colors || new Uint8Array(4*this.N[0]*this.N[2]));
    if (this.map.around) this.around.upload(this.map.around.data);
    this.shock = null;
    this.flattened = [0.0, 0.0];
    if (solver.blast) solver.blast.front = null;
    this.random = 1;
    if (this.model)
        for (const n of [1, 0]) yield* this.run(solver, 'structure-initial', [this.state[n], this.origin[n], this.motion[n]], this.getUniforms());
    else for (const state of this.state) yield* this.run(solver, 'structure-initial', state, this.getUniforms());
    this.recent = [];
    yield* this.summarize(solver, true);

    // Let the weight of each block find its way to the ground, to see how strong the object has to be to stand up
    if (this.model)
        for (let n=0; n<1.5*this.N[1] + 20; ++n) yield* this.updatePieces(solver, { uSettle: true, uReact: false, uMove: [0, 1, 0], uMoveDt: 0.0, uRoll: 1.0 });
}

/** Replace the state with that from a file, given a sampler of its first three channels and one of the last (see VDB.Sampler). For objects, there can
*   also be a list of such pairs for the other textures which describe it */
Structure.prototype.restore = function*(solver, main, fuel, others=[])
{
    const B = Structure.BRICK;
    let scale = [0, 1, 2].map(a => this.voxel*main.inverse[a][a]); // (the resolution could be different)
    let corner = main.inverse.map((m, a) => { let d = solver.getDomain(); return m[a]*(d.boundsMin[a] + d.anchor[a]*(d.L[a] - this.N[a]*this.voxel)) + m[3]; });
    let index = (n, a) => Math.round(corner[a] + (n + 0.5)*scale[a]);
    let texels = new Float32Array(4*B*B*B);
    let targets = [[this.state, main, fuel]];
    if (this.model && others.length == 2) targets.push([this.origin, ...others[0]], [this.motion, ...others[1]]);
    for (const {tile, brick} of this.rows.flat())
    {
        for (const [textures, first, last] of targets)
        {
            for (let k=0, n=0; k<B; ++k)
                for (let j=0; j<B; ++j)
                    for (let i=0; i<B; ++i, n+=4)
                    {
                        let x = index(B*brick[0] + i, 0), y = index(B*brick[1] + j, 1), z = index(B*brick[2] + k, 2);
                        for (let c=0; c<3; ++c) texels[n + c] = first.get(x, y, z, c);
                        texels[n + 3] = last ? last.get(x, y, z, 0) : 0.0;
                    }
            textures.forEach(t => t.uploadBlock(tile.map(t => t*B), [B, B, B], texels));
        }
        yield B*B*B;
    }
    yield* this.summarize(solver, true);
}

/** Update the summary of the state (of all of it, or only of what could have changed since the last time) */
Structure.prototype.summarize = function*(solver, all=false)
{
    yield* solver.run('structure-summary', this.model ? [this.summary, this.movement] : [this.summary], Object.assign(this.getUniforms(), { uAll: all }));
    yield* solver.run('structure-blocks', [this.blocks], { summary_sampler: this.summary });
    if (this.model) yield* this.findActive(solver);
}

/** Most of the space around an object is empty, so only update the bricks with something in them, and the ones next to those */
Structure.prototype.findActive = function*(solver)
{
    let [nx, ny, nz] = this.size;
    let [w, h] = this.activity.size;
    yield* solver.kernels['structure-activity'].request(this.activity, { blocks_sampler: this.blocks, uBricks: this.size, uColumns: this.columns });
    let image = yield* this.activity.receive(new Uint8Array(4*w*h));
    let near = new Uint8Array(nx*ny*nz);
    for (let k=0, n=0; k<nz; ++k)
        for (let j=0; j<ny; ++j)
            for (let i=0; i<nx; ++i, ++n)
            {
                if (!image[4*((Math.floor(k/this.columns)*ny + j)*w + (k % this.columns)*nx + i)]) continue;
                for (let c=Math.max(0, k-1); c<=Math.min(nz-1, k+1); ++c)
                    for (let b=Math.max(0, j-1); b<=Math.min(ny-1, j+1); ++b)
                        for (let a=Math.max(0, i-1); a<=Math.min(nx-1, i+1); ++a) near[(c*ny + b)*nx + a] = 1;
            }

    // (Include those which were active in the last step too, so that whatever they used to contain gets cleared from both copies of the state)
    let before = this.near || near;
    this.active.set(this.rows.map(row => row.filter(({brick}) => { let n = (brick[2]*ny + brick[1])*nx + brick[0]; return near[n] || before[n]; })));
    this.near = near;
}

/** Thermal energy radiated by a nuclear fireball up to the given time, as a fraction of the total (from the standard shape
*   of the thermal pulse, see "The Effects of Nuclear Weapons", Glasstone & Dolan, section 7.86) */
Structure.thermalPulse = function(time, yield_kt)
{
    let peak = 0.0417*Math.pow(yield_kt, 0.44);
    let x = time/peak;
    let sum = 0.0;
    const steps = 64;
    for (let n=0; n<steps; ++n)
    {
        let u = (n + 0.5)*x/steps;
        sum += 2.0*u*u/(1.0 + u*u*u*u)*x/steps;
    }
    return Math.min(1.0, sum/2.22);
}

/** Follow the shock wave beyond the domain of the gas, given the state of the blast. Returns the range of distances from the center which it
*   covers during this step, and its pressure. (peak is the factor by which the grid underestimates this) */
Structure.prototype.followShock = function(solver, dt, peak)
{
    let front = solver.blast && solver.blast.front;
    if (front) front = Object.assign({}, front, { pressure: peak*front.pressure });
    if (!this.shock && front && (front.left || !solver.blasting) && front.pressure > 0.0) this.shock = { radius: front.radius, pressure: front.pressure };
    let { radius: reached, pressure: strength } = this.shock || front || { radius: 0.0, pressure: 0.0 };
    this.flattened = [3.5e4, 1.4e4].map((least, n) => (strength > least) ? Math.max(this.flattened[n], reached) : this.flattened[n]);
    if (!this.shock) return [0.0, 0.0, 0.0];

    // It travels slightly faster than sound, and weakens as it spreads out
    let { radius, pressure } = this.shock;
    let S = solver.settings;
    let further = radius + dt*Math.sqrt(1.4*287.0*S.air_temperature*(1.0 + 6.0/7.0*pressure/S.air_pressure));
    this.shock = { radius: further, pressure: pressure*Math.pow(radius/further, pressure > 6.0e3 ? 1.5 : 1.25) };
    return [radius, further, pressure];
}

/** Advance by a timestep (a generator, see GLU.Pacer), given the velocity and temperature of the gas at the end of the step */
Structure.prototype.step = function*(solver, time, dt, V, T)
{
    if (this.model)
    {
        yield* this.stepModel(solver, dt, V, T);
        return;
    }
    let parameters = solver.getUserUniforms();
    let bomb = !!parameters.yield_kt; // (not every scene has one)
    let yield_kt = bomb ? parameters.yield_kt : 20.0;
    let height = City.groundLevel(this.map.terrain, 0.0, 0.0) + (parameters.burst_height || 0.0) + 90.0*Math.pow(yield_kt/20.0, 1.0/3.0);
    let radiated = Structure.thermalPulse(time + dt, yield_kt) - Structure.thermalPulse(time, yield_kt);
    let energy = bomb ? 0.35*yield_kt*4.184e12*radiated/(4.0*Math.PI)*0.75 : 0.0; // (some is absorbed by the air)

    // Pieces can only move by one voxel at a time, so this may take several rounds
    let rounds = Math.min(12, Math.max(1, Math.ceil(dt*26.0/this.voxel)));
    // The peak pressure is smeared out over a few voxels, compared with the length of the shock wave
    let peak = 1.0/(1.0 - Math.min(0.35, 1.5*solver.domain.dL*(solver.blast ? solver.blast.scale : 1.0)/(100.0*Math.cbrt(yield_kt))));
    let uniforms = { V_sampler: V, uBlasting: solver.blasting, uPeak: peak, uMoveDt: dt/rounds, uShock: this.followShock(solver, dt, peak),
                     uFlash: [0.5*this.N[0], height/this.voxel, 0.5*this.N[2]], uFireSpeed: solver.settings.fire_speed };
    if (solver.blasting) Object.assign(uniforms, solver.blast.getUniforms());
    else Object.assign(uniforms, { U0_sampler: GLU.emptyFloat(), U1_sampler: GLU.emptyFloat(), uBlastN: [1, 1, 1] });

    // Parts of the city where nothing much is happening are only updated every few steps, or not at all (see shaders/structure-busy.glsl)
    this.recent = (this.recent || []).concat({ dt: dt, energy: energy }).slice(-Structure.TURNS);
    let sum = name => this.recent.reduce((total, step) => total + step[name], 0.0);
    Object.assign(uniforms, { uSlowDt: sum('dt'), uFlashEnergy: [energy, sum('energy')], uTurn: solver.frame % Structure.TURNS });
    yield* solver.run('structure-busy', [this.busy], Object.assign(uniforms, this.getUniforms()));
    for (let round=0; round<rounds; ++round)
        for (const move of [[0, -1, 0], [1, 0, 0], [0, 0, 1]])
        {
            let react = (round == 0 && move[1] != 0);
            yield* this.run(solver, 'structure-update', this.state[1], Object.assign(uniforms, this.getUniforms(), {
                uMove: move, uReact: react, uSeed: this.random++ }));
            this.state.reverse();
        }
    yield* this.summarize(solver);
}

/** Run one pass of the kernel which updates an object defined by the scene */
Structure.prototype.updatePieces = function*(solver, settings)
{
    let S = solver.settings;
    let uniforms = Object.assign({ uFireSpeed: S.fire_speed, uWindLoad: S.wind_load, uReach: S.reach, uScatter: S.scatter, uSeed: this.random++,
                                   uPieceSize: Math.min(40.0, Math.max(1.5, S.piece_size/this.voxel)) }, this.getUniforms(), settings);
    yield* this.run(solver, 'structure-pieces', [this.state[1], this.origin[1], this.motion[1]], uniforms, this.active);
    [this.state, this.origin, this.motion].forEach(pair => pair.reverse());
}

/** The same as above for an object defined by the scene */
Structure.prototype.stepModel = function*(solver, dt, V, T)
{
    let pass = settings => this.updatePieces(solver, Object.assign({ V_sampler: V, T_sampler: T, uSettle: false }, settings));

    // First see what breaks, then move whatever is loose. Blocks can only move by one place at a time, so this may take several rounds. (The
    // rolls of the dice are spread out evenly, so that they move at a steady speed)
    yield* pass({ uReact: true, uMove: [0, 0, 0], uMoveDt: 0.0, uRoll: 1.0 });
    let fastest = Math.min(64.0, Math.sqrt(2.0*9.81*this.N[1]*this.voxel));
    let rounds = 2*Math.min(6, Math.max(3, Math.ceil(0.6*dt*fastest/this.voxel)));
    for (let round=0; round<rounds; ++round)
    {
        let across = (round % 2) ? [0, 0, 1] : [1, 0, 0];
        yield* pass({ uReact: false, uMove: [0, 1, 0], uMoveDt: dt/rounds, uRoll: (this.random*0.5*0.618034) % 1.0 });
        yield* pass({ uReact: false, uMove: across, uMoveDt: 2.0*dt/rounds, uRoll: (Math.floor(this.random/4)*0.618034) % 1.0 });
    }
    yield* this.summarize(solver);
}
