#!/usr/bin/env node
/**
* Runs Trinity simulations on the CPU, using all its cores and as much memory as you give it, and saves them as OpenVDB files.
*
* This is the same simulation as in the browser: it loads the same code, and the same kernels (see cpu/glu.js).
*/

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const USAGE = `
Usage: node trinity.js <scene> [options]

The scene is the name of a preset (e.g. "Trinity"), or a scene saved from the browser (.json).

  --resolution N     resolution of the flow along the longest side of the domain (default: that of the scene)
  --detail N         resolution of the smoke relative to the flow: 1, 2, 4 or 8
  --memory GB        memory to use (default: three quarters of that installed)
  --threads N        (default: all of them)
  --until T          simulated time at which to stop (default: the whole simulation)
  --interval T       simulated time between the saved frames (default: save every timestep)
  --steps N          stop after this many timesteps
  --output DIR       where to put the VDB files (default: ./output). Use "none" to save nothing
  --no-velocity      do not save the velocity
  --resume           save everything needed to carry on from each file in the browser, as well as what is needed to render it
  --explosion NAME   for the nuclear scenes: which one (e.g. "Castle Bravo")
  --city NAME        for the City scene: which one (one of the files in ../cities, e.g. london)
  --set NAME=VALUE   change a parameter or setting of the scene (this can be repeated)
  --list             list the presets
`;

function parseArguments(argv)
{
    let options = { scene: null, set: {}, output: 'output' };
    for (let i=0; i<argv.length; ++i)
    {
        let arg = argv[i];
        if (!arg.startsWith('--')) { options.scene = arg; continue; }
        let name = arg.slice(2);
        if (['help', 'list', 'resume', 'no-velocity'].includes(name)) { options[name] = true; continue; }
        let value = argv[++i];
        if (value === undefined) throw new Error('missing value for ' + arg);
        if (name == 'set')
        {
            let [key, v] = value.split('=');
            options.set[key] = JSON.parse(v);
        }
        else if (['output', 'compiler', 'explosion', 'city'].includes(name)) options[name] = value;
        else if (['resolution', 'detail', 'memory', 'threads', 'until', 'interval', 'steps'].includes(name)) options[name] = Number(value);
        else throw new Error('unknown option ' + arg);
    }
    return options;
}

/** Load the code shared with the browser, and make a minimal version of the application object which it expects */
function load(options)
{
    const root = path.join(__dirname, '..', 'js');
    const run = file => vm.runInThisContext(fs.readFileSync(path.join(root, file), 'utf8'), { filename: file });
    global.window = global;
    options.quiet = options.list;
    global.GLU = require('./glu.js')(options);
    ['shaders.js', 'presets.js'].forEach(run);
    fs.readdirSync(path.join(root, 'presets')).sort().forEach(file => run('presets/' + file));
    ['multigrid.js', 'bricks.js', 'flow.js', 'fragments.js', 'blast.js', 'city.js', 'structure.js', 'solver.js', 'renderer.js', 'vdb.js', 'io.js'].forEach(run);

    // Only keep one copy of the smoke in memory (rather than three, as on the GPU), by working through it a layer of bricks at a time. Each layer
    // only depends on those which the gas can have come from, so the memory of the others can be given back.
    BrickGrid.prototype.advect = function*(variants, uniforms)
    {
        let native = GLU.native;
        let displacements = variants.flatMap(v => v.uniforms ? [v.uniforms.flow_back_sampler, v.uniforms.flow_forward_sampler] : [uniforms.back_sampler, uniforms.forward_sampler]);
        let travel = Math.max(...displacements.map(texture => native.max(texture.pointer, 2))) + 12.0*(uniforms.uTurbulence || 0.0);
        let reach = this.levels + Math.ceil((travel*this.scale + 2*this.levels)/BrickGrid.BRICK);
        let depth = this.size[2];
        let layers = (table, last, accepts=() => true) => { // (blocks which share a tile are two layers deep: include them in either the first or the last of these)
            let lists = Array.from({length: depth}, () => []);
            for (const entry of this.listTiles(table).flat().filter(accepts)) lists[Math.min(depth - 1, ((entry.brick[2] + (last ? 1 : 0)) << entry.level) - (last ? 1 : 0))].push(entry);
            return lists.map(list => { let tiles = new GLU.TileList(); tiles.set([list]); return tiles; });
        };
        let before = layers(this.current, true), after = layers(this.next, true);
        for (const v of variants) { v.starting = layers(this.next, false, v.accepts); v.ending = layers(this.next, true, v.accepts); }
        let [old, middle, result] = this.pools;
        uniforms = Object.assign({ pool1_sampler: middle, table1_sampler: this.tables[1] }, uniforms);
        let done = 0;
        for (let k=0; k<depth+reach; ++k)
        {
            for (; done<depth && done<=k+reach; ++done)
                for (const v of variants) yield* v.first.jobs(v.starting[done], middle, Object.assign({}, uniforms, v.uniforms));
            if (k < depth)
                for (const v of variants) yield* v.second.jobs(v.ending[k], result, Object.assign({}, uniforms, v.uniforms));
            let finished = k - reach;
            if (finished < 0) continue;
            if (before[finished].count) native.clearTiles(old.pointer, before[finished].data, before[finished].count);
            if (after[finished].count) native.clearTiles(middle.pointer, after[finished].data, after[finished].count);
        }
    }

    // (the second stage also fills in the voxels around the edges)
    BrickGrid.prototype.finish = function*() { [this.pools[1], this.pools[2]] = [this.pools[2], this.pools[1]]; }

    const programs = {};
    const names = ['common', 'initial', 'inject', 'influence', 'collide', 'render'];
    let parameters = {};
    let solver, renderer, camera;
    global.trinity = {
        getGlsl: name => programs[name] || '',
        getProgramGlsl: list => list.map(name => '\n' + (programs[name] || '') + '\n').join(''),
        getSolver: () => solver,
        getRenderer: () => renderer,
        notify: message => console.log(message),
        render_dirty: () => {},
        get_state: () => {
            let state = { RENDERER_STATE: renderer.settings, SOLVER_STATE: solver.settings, SIMULATION_STATE: solver.uniforms_user, CAMERA_STATE: camera, EDITOR_STATE: {} };
            for (const name of names) state.EDITOR_STATE[name + '_glsl'] = programs[name];
            return state;
        },
        getGUI: () => ({
            refresh: () => {
                // The parameters are declared by comments next to the uniforms, as in the browser (see js/gui.js)
                for (const name of names)
                    for (const line of (programs[name] || '').split('\n'))
                    {
                        let m = /^\s*uniform\s+\w+\s+\w+\s*;.*?\/\/\s*(\{.*\})/.exec(line);
                        if (!m) continue;
                        let binding = JSON.parse(m[1]);
                        solver.uniforms_user[binding.name] = (binding.name in parameters) ? parameters[binding.name] : binding.default;
                    }
            }
        })
    };

    return {
        open: function(scene)
        {
            names.forEach(name => { programs[name] = scene.programs[name]; });
            parameters = Object.assign({}, scene.parameters);
            camera = scene.camera;
            solver = new Solver();
            Object.assign(solver.settings, scene.solver);
            renderer = { settings: Object.assign(Renderer.defaultSettings(), scene.renderer) };
            renderer.mediumUniforms = Renderer.prototype.mediumUniforms;
            for (const name in options.set)
            {
                if (name in solver.settings) solver.settings[name] = options.set[name];
                else if (name in renderer.settings) renderer.settings[name] = options.set[name];
                else parameters[name] = options.set[name];
            }
            return solver;
        }
    };
}

function findScene(name)
{
    if (/\.json$/.test(name))
    {
        let state = JSON.parse(fs.readFileSync(name, 'utf8'));
        let programs = {};
        for (const key in state.EDITOR_STATE) programs[key.replace(/_glsl$/, '')] = state.EDITOR_STATE[key];
        return { solver: state.SOLVER_STATE, renderer: state.RENDERER_STATE, parameters: state.SIMULATION_STATE, camera: state.CAMERA_STATE, programs: programs };
    }
    let scene = Presets.table[name];
    if (!scene) throw new Error(`There is no preset called "${name}" (use --list to see them)`);
    return JSON.parse(JSON.stringify(scene));
}

const time = seconds => (seconds < 90) ? seconds.toFixed(1) + ' s' : (seconds < 5400) ? (seconds/60).toFixed(1) + ' min' : (seconds/3600).toFixed(1) + ' h';

function main()
{
    let options = parseArguments(process.argv.slice(2));
    if (options.help || !(options.scene || options.list)) { console.log(USAGE); return; }
    let app = load(options);
    if (options.list)
    {
        for (const name in Presets.table) if (!Presets.table[name].hidden) console.log(`${name.padEnd(24)} ${Presets.table[name].description || ''}`);
        return;
    }

    let scene = findScene(options.scene);
    if (options.explosion) scene = JSON.parse(JSON.stringify(Presets.table[options.scene].explode(options.explosion)));
    if (options.city) scene.solver.structure = Object.assign({}, scene.solver.structure, { city: options.city });
    let city = scene.solver.structure && scene.solver.structure.city;
    if (city) City.files.set(city, City.read(fs.readFileSync(path.join(__dirname, '..', 'cities', city + '.city'))));
    let solver = app.open(scene);
    let S = solver.settings;
    if (options.detail) S.detail = options.detail;
    solver.quality = options.resolution ? options.resolution/Math.max(S.Nx, S.Ny, S.Nz) : 1.0;
    solver.memory_budget = options.memory ? options.memory*1.0e9 : 0.75*os.totalmem();
    solver.output_interval = options.interval || 0.0;
    solver.compileShaders();
    solver.finishShaders();
    GLU.compile();
    solver.allocate();
    console.log(`Flow: ${solver.N.join('×')}, smoke: ${solver.getFineResolution().join('×')}${solver.bricks ? ` (up to ${(solver.bricks.capacity*4096/1.0e6).toFixed(0)} million voxels stored)` : ''}`);

    let writer = null;
    if (options.output != 'none')
    {
        fs.mkdirSync(options.output, { recursive: true });
        writer = require('./export.js')(GLU, { density: true, temperature: true, velocity: !options['no-velocity'], resume: !!options.resume });
    }

    let start = performance.now();
    let saved = 0;
    while (!solver.isOver() && !(solver.frame >= options.steps) && !(solver.time >= 0.9999*options.until))
    {
        let before = performance.now();
        solver.step();
        let simulated = performance.now();
        let line = `step ${String(solver.frame).padStart(4)}  t = ${solver.time.toFixed(4)}  ${((simulated - before)/1000).toFixed(2)} s`;
        if (solver.bricks) line += `  ${(solver.bricks.stored*4096/1.0e6).toFixed(1)}M voxels`;
        line += `  ${(GLU.native.memoryUsed()/1.0e9).toFixed(1)} GB`;

        let frames = solver.time/options.interval;
        let due = !options.interval || (Math.round(frames) > 0 && Math.abs(frames - Math.round(frames)) < 1.0e-3);
        if (writer && due)
        {
            let name = path.join(options.output, `${path.basename(options.scene, '.json').replace(/\W+/g, '_')}.${String(++saved).padStart(4, '0')}.vdb`);
            let size = writer.save(solver, name);
            line += `  saved ${path.basename(name)} (${(size/1.0e6).toFixed(1)} MB, ${((performance.now() - simulated)/1000).toFixed(2)} s)`;
        }
        console.log(line);
    }
    console.log(`Finished in ${time((performance.now() - start)/1000)}`);
}

if (require.main === module)
{
    try { main(); }
    catch (e) { console.error(String(e.stack || e)); process.exit(1); }
}
else module.exports = { load, findScene };
