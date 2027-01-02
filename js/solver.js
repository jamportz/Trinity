
/**
* Solves for the flow of gas on a grid of voxels, stored in 3D textures and updated entirely on the GPU.
*
* Each step does the following (see the corresponding GLSL kernels, shaders/sim-*.glsl):
*
*   - trace the flow through each voxel backwards and forwards in time
*   - advect the temperature and medium with it, then apply the user's "inject" program
*   - optionally, do the same on a sparse grid of up to 8x the resolution (see js/bricks.js)
*   - advect the velocity, add the forces from the user's "influence" program, and vorticity confinement
*   - solve for the pressure which gives the flow the required divergence (zero, except where the gas is expanding)
*
* @constructor
*/
var Solver = function()
{
    this.settings = Object.assign({}, Solver.defaults);

    // These are properties of the machine rather than of the scene, so are not saved with it
    this.quality = 1.0;             // resolution multiplier
    this.detail_boost = 1.0;        // the same for the resolution of the smoke relative to the flow (in scenes where they differ)
    this.memory_budget = 2.0e9;     // bytes of GPU memory to use (approximately)
    this.flow_share = 0.15;         // fraction of the memory for the sparse grids which is used to refine the flow (see js/flow.js)
    this.output_interval = 0.0;     // when recording, make sure that the timesteps reach every multiple of this time
    this.most_substeps = Infinity;  // during a blast, divide any timestep which would need more substeps than this (see js/blast.js)
    this.haste = 1.0;               // length of the last timestep relative to what it would have been without this
    this.hold = null;               // if set, a function which returns whether to keep the previous state for a while, when the next is ready (see stepJobs)
    this.initial_state = null;      // if set, start from this rather than from the "initial" program (see restoreJobs)

    this.uniforms_user = {};
    this.kernels = {};
    this.new_kernels = {};          // those which are still being compiled
    this.compiled_successfully = false;
    this.paused = false;
    this.frame = 0;
    this.time = 0.0;
    this.pattern_phase = 0.0;       // (see stepPatterns)
    this.pattern_phase_next = null;
}

Solver.defaults = {
    // Grid
    Nx: 0, Ny: 0, Nz: 0,        // resolution of the flow
    voxel_size: 1.0,            // in world units
    stretch: [1.0, 1.0, 1.0],   // the voxels can get larger towards the sides (see shaders/grid.glsl). How much larger does this make the domain along each axis?
    core: [0.5, 0.6, 0.5],      // and how far out does this start, as a fraction of the voxels?
    detail: 1,                  // resolution of the smoke relative to the flow: 1, or 2, 4 or 8 to use a sparse grid
    refine: true,               // double the resolution of the flow near the surface of the smoke (this needs the sparse grid)

    // Timestep: either constant, or increasing with time from timestep_start at the given rate, up to timestep
    timestep: 1.0,
    timestep_start: 0.0,
    timestep_growth: 0.0,
    max_timesteps: 100,
    max_time: 0.0,              // when to start again (if not zero)
    pace: 0.0,                  // number of timesteps to show per second (if not zero, see Trinity.advance_film)
    watch: null,                // how the camera turns to follow what happens: a list of [time, x, y, z], where the last three are how far the point which it looks at has moved by then

    // Optional expansion of the domain, by the factor (1 + time/growth_time)^growth_power. The camera follows this
    growth_time: 0.0,
    growth_power: 0.5,

    // Explosions can also start off in a smaller domain (by this factor), which quickly grows to full size over about the given time
    early_scale: 1.0,
    early_time: 0.0,

    // Explosions: solve the compressible gas dynamics, including the shock wave, for this long (see js/blast.js)
    blast_duration: 0.0,
    blast_scale: 0,             // how much coarser the grid for that is than the one for the rest of the simulation: 1, 2 or 4 (if zero, this depends on its resolution)

    // In SI units: the undisturbed atmosphere, at the ground (see shaders/atmosphere.glsl)
    air_pressure: 101325.0,
    air_temperature: 288.0,
    lapse_rate: 0.0065,         // rate at which it cools with height
    gravity: 9.81,

    // Physics
    vorticity_scale: 0.2,
    drag: 0.0,                  // rate at which the gas slows down (per unit time), for scenes which would otherwise end up in a gale
    turbulence: 0.0,            // strength of the vortices synthesized below the scale of the grid
    billows: 0.0,               // depth of the billows added to the surface of the smoke, relative to their size (needs detail > 1, see shaders/billows.glsl)
    billow_size: 7.0,           // size of the largest of these, in voxels
    billow_contrast: 0.0,       // how much cooler the parts which stick out are, as a fraction
    expansion: 0.0,
    heat_smoothing: 0.0,        // how much of the heat in detail below the scale of the grid is evened out in each step (as by radiation)
    pressure_cycles: 2,
    reflection: 0.9,            // 0: first order accurate in time, 1: second order (but can ring)
    si_units: false,            // T.r is the temperature relative to the undisturbed air (and vorticity_scale is dimensionless)
    start_paused: false,        // wait for the user to start the simulation

    // Which sides of the domain are solid walls (otherwise they are open)
    solid_floor: false,
    solid_ceiling: false,
    solid_x: false,
    solid_z: false,

    // Optional buildings, as a description of a city (see City.fromDescription)
    structure: null,
    fire_speed: 1.0,            // speeds up the spread of fire
    wind_load: 1.0,             // for objects defined by the scene: pressure of the wind on them, relative to rho v^2/2 (several times more if it can get inside)
    piece_size: 3.0,            // the same: typical size of the pieces which they break into, in meters
    scatter: 1.2,               // the same: how fast these move apart to begin with, in m/s
    reach: 1.0,                 // the same: how far things can stick out without support, relative to what is usual for each material

    fragments: null,            // burning fragments which fly out of an explosion, if any (see Fragments.defaults)

    explosion: '',              // name of the historical explosion which this reproduces, if any (see js/presets/nuclear.js)

    use_medium: true,           // advect the absorption and scattering fields (otherwise, use only the temperature)
    channels: ['temperature', null, null, null], // what the scene uses each channel of the temperature field for
    ambient_inflow: false       // gas entering through open sides is in the initial state (otherwise, extrapolate)
};

///////////////////////////////////////////////////////////////
// User uniforms
///////////////////////////////////////////////////////////////

Solver.prototype.syncFloatToShader = function(name, value) { this.uniforms_user[name] = value; }
Solver.prototype.syncColorToShader = function(name, color) { this.uniforms_user[name] = color; }
Solver.prototype.getUserUniforms = function() { return this.uniforms_user; }

///////////////////////////////////////////////////////////////
// Compilation
///////////////////////////////////////////////////////////////

/** Does the given GLSL code define the given function? */
Solver.defines = function(glsl, type, name)
{
    let code = glsl.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    return new RegExp('\\b' + type + '\\s+' + name + '\\s*\\(').test(code);
}

/** Code shared by all the kernels */
Solver.prototype.commonShader = function()
{
    return Shaders['sim-common'] + Shaders['grid'] + Shaders['atmosphere'] + Shaders['ground'];
}

/** Start to compile everything which depends on the scene, and has changed. Call finishShaders afterwards (see GLU.Program) */
Solver.prototype.compileShaders = function()
{
    this.compiled_successfully = false;
    this.uniforms_user = {};
    trinity.getGUI().refresh();

    let S = this.settings;
    let options = '';
    if (this.isStretched()) options += '#define STRETCHED\n';
    if (S.use_medium)     options += '#define HAS_MEDIUM\n';
    if (S.si_units)       options += '#define SI_UNITS\n';
    if (S.ambient_inflow) options += '#define AMBIENT_INFLOW\n';
    if (this.usesBlast()) options += '#define HAS_BLAST\n';
    if (S.structure)      options += '#define HAS_STRUCTURE\n' + Structure.programOptions();
    let influence_code = trinity.getGlsl('influence');
    if (Solver.defines(influence_code, 'float', 'fluidDensity'))  options += '#define HAS_DENSITY\n';
    if (Solver.defines(influence_code, 'float', 'expansionRate')) options += '#define HAS_EXPANSION\n';

    let common    = this.commonShader();
    let initial   = common + trinity.getProgramGlsl(['common', 'initial']);
    let openness  = this.usesOpenness() ? 'uniform sampler3D openness_sampler;\n' +
                                          'float openness(in vec3 wsP) { return textureLod(openness_sampler, wsP/uL, 0.0).x; }\n' : '';
    let structure = S.structure ? Shaders['structure-common'] : '';
    let inject    = common + openness + structure + trinity.getProgramGlsl(['common', 'collide', 'inject']);
    let influence = common + structure + trinity.getProgramGlsl(['common', 'collide', 'influence']);
    let scalars   = S.use_medium ? 3 : 1;
    let heating   = S.si_units ? 1 : 0;
    let entering  = S.ambient_inflow ? initial : common;
    let turbulent = S.turbulence > 0.0 ? '#define HAS_TURBULENCE\n' + Shaders['sim-turbulence'] : '';
    let init      = 'init();';

    // For each kernel: the code it depends on, the name of its source, and how to run it
    let programs = {
        'initial-velocity': [initial,   'sim-initial-velocity', { slab: 4, preamble: init }],
        'initial-scalars':  [initial,   'sim-initial-scalars',  { slab: 4, preamble: init, fields: scalars }],
        'trace':            [common,    'sim-trace',            { slab: 4, fields: 2 }],
        'advect-velocity':  [entering,  'sim-advect-velocity',  { slab: 8, preamble: S.ambient_inflow ? init : '' }],
        'advect-scalars':   [entering,  'sim-advect-scalars',   { slab: 8, preamble: S.ambient_inflow ? init : '', fields: scalars }],
        'correct-scalars':  [inject,    'sim-correct-scalars',  { slab: 4, preamble: init, fields: scalars + heating }],
        'vorticity':        [common,    'sim-vorticity',        { slab: 8 }],
        'correct-velocity': [influence, 'sim-correct-velocity', { slab: 4, preamble: init, fields: 2 }],
        'inject-velocity':  [inject,    'sim-inject-velocity',  { slab: 8, preamble: init }],
        'coefficients':     [influence, 'sim-coefficients',     { slab: 4, preamble: init, fields: 2 }],
        'divergence':       [influence, 'sim-divergence',       { slab: 8, preamble: init, precise: 1 }],
        'project':          [common,    'sim-project',          { slab: 4, fields: 2 }],
        'noise':            ['',        'sim-noise',            { slab: 8 }],
        'billows':          ['',        'sim-billows',          { slab: 8 }],
        'surface':          [common,    'sim-surface',          { slab: 4, fields: 2 }],
        'coordinates':      [common,    'sim-coordinates',      { slab: 4, fields: 2 }]
    };
    if (S.si_units) programs['budget'] = [common, 'sim-budget', { image: true, precise: 4 }];
    if (this.usesBricks() || this.usesOpenness())
    {
        let render = common + trinity.getProgramGlsl(['common', 'collide', 'render']) + Renderer.programOptions() + Shaders['render-medium'];
        programs['activity'] = [render, 'sim-activity', { slab: 8, preamble: init }];
        programs['openness'] = [common, 'sim-openness', { slab: 8 }];
    }
    if (this.usesBricks())
    {
        let bricks = Shaders['bricks'];
        Object.assign(programs, {
            'importance':      [common,            'sim-importance',      { image: true }],
            'advect-bricks':   ['#define BRICKS\n' + entering + bricks + turbulent, 'sim-advect-scalars',  { bricks: true, preamble: S.ambient_inflow ? init : '' }],
            'correct-bricks':  ['#define BRICKS\n' + inject + bricks + turbulent,   'sim-correct-scalars', { bricks: true, interior: true, preamble: init }],
            'restrict-bricks': [common + bricks,   'sim-restrict-bricks', { slab: 8 }],
            'aprons':          [common + bricks,   'sim-aprons',          { bricks: true }]
        });
        if (S.fragments) programs['fragments'] = [common + bricks, 'sim-fragments', { bricks: true, interior: true, largest: true }];
    }
    if (this.usesFlow())
    {
        let bricks = Shaders['bricks'], flow = Shaders['flow-common'], tile = bricks + flow + Shaders['flow-tile'], smoke = bricks + flow + Shaders['flow-smoke'] + turbulent;
        Object.assign(programs, {
            'flow-trace':      ['#define REFINED\n' + common + bricks + flow,     'sim-trace',     { bricks: true, fields: 2 }],
            'flow-advect':     [common + tile,                                    'flow-advect',   { bricks: true }],
            'flow-correct':    [influence + tile + Shaders['flow-gas'],           'flow-correct',  { bricks: true, preamble: init }],
            'flow-restrict':   [common + flow,                                    'flow-restrict', { slab: 8 }],
            'flow-detail':     [influence + tile + Shaders['flow-gas'],           'flow-detail',   { bricks: true, preamble: init }],
            'flow-divergence': ['#define FIRST_SWEEP\n' + common + tile,          'flow-pressure', { bricks: true, interior: true }],
            'flow-relax':      [common + tile,                                    'flow-pressure', { bricks: true, interior: true }],
            'flow-project':    [common + tile,                                    'flow-project',  { bricks: true }],
            'advect-refined':  ['#undef HAS_BLAST\n#define BRICKS\n' + entering + smoke, 'sim-advect-scalars',  { bricks: true, preamble: S.ambient_inflow ? init : '' }],
            'correct-refined': ['#undef HAS_BLAST\n#define BRICKS\n' + inject + smoke,   'sim-correct-scalars', { bricks: true, interior: true, preamble: init }]
        });
    }

    if (this.usesBlast())
    {
        let blast = common + Shaders['blast-common'];
        Object.assign(programs, {
            'blast-initial': [initial + Shaders['blast-common'], 'blast-initial', { slab: 4, fields: 2, preamble: init, precise: 4 }],
            'blast-sources': [inject + Shaders['blast-common'], 'blast-sources', { slab: 4, fields: 2, preamble: init, precise: 4 }],
            'blast-fields':  [blast,       'blast-fields',  { slab: 4, fields: 2 }],
            'blast-upsample': [common,     'blast-upsample', { slab: 4, fields: 2 }],
            'blast-speed':   [blast,       'blast-speed',   { image: true, precise: 4 }]
        });
        ['x', 'y', 'z'].forEach((axis, n) => {
            programs['blast-sweep-' + axis] = [`#define AXIS ${n}\n` + entering + Shaders['blast-common'], 'blast-sweep', { slab: 4, fields: 2, preamble: S.ambient_inflow ? init : '', precise: 4 }];
        });
    }

    if (S.structure) Object.assign(programs, Structure.kernels(common));

    Multigrid.compile();
    Solver.discard(this.new_kernels);
    for (const name in programs)
    {
        let [prefix, shader, kernelOptions] = programs[name];
        let source = options + prefix + Shaders[shader];

        // Only recompile what changed
        if (this.kernels[name] && this.kernels[name].source == source) continue;
        let kernel;
        if (kernelOptions.image)       kernel = new GLU.ImageKernel(name, source, kernelOptions);
        else if (kernelOptions.bricks) kernel = new GLU.BrickKernel(name, source, kernelOptions);
        else                           kernel = new GLU.Kernel(name, source, kernelOptions);
        kernel.source = source;
        this.new_kernels[name] = kernel;
    }
}

/** Would finishShaders return at once? */
Solver.prototype.shadersReady = function()
{
    return [Multigrid.kernels, this.new_kernels].every(table => Object.values(table).every(kernel => kernel.isReady()));
}

/** Wait until everything has been compiled, and start to use it if there were no errors */
Solver.prototype.finishShaders = function()
{
    for (const table of [Multigrid.kernels, this.new_kernels])
        for (const name in table)
            if (!table[name].finish()) { Solver.discard(this.new_kernels); return; }
    Solver.replace(this.kernels, this.new_kernels);
    this.compiled_successfully = true;
}

/** Get rid of some newly compiled programs, or use them instead of the old ones */
Solver.discard = function(table)
{
    for (const name in table) { table[name].dispose(); delete table[name]; }
}

Solver.replace = function(table, updated)
{
    for (const name in updated)
    {
        if (table[name]) table[name].dispose();
        table[name] = updated[name];
        delete updated[name];
    }
}

///////////////////////////////////////////////////////////////
// Domain
///////////////////////////////////////////////////////////////

/** Do the voxels get larger towards the sides of the domain? */
Solver.prototype.isStretched = function() { return this.settings.stretch.some(x => x > 1.0); }

/** How quickly this happens, as needed by shaders/grid.glsl */
Solver.prototype.gridUniforms = function()
{
    let { stretch, core } = this.settings;
    return { uCore: core, uGrowth: stretch.map((x, a) => (x - 1.0)/Math.pow(1.0 - core[a], 2)) };
}

/** Where the sides of the voxels are along each axis, in units of the smallest (the same as trueScale in shaders/grid.glsl, for a grid of the given resolution) */
Solver.prototype.voxelEdges = function(N)
{
    let { uCore: core, uGrowth: growth } = this.gridUniforms();
    return N.map((n, a) => {
        let center = (a == 1) ? 0.0 : 0.5*n, reach = n - center;
        return Array.from({length: n + 1}, (_, i) => {
            let s = (i - center)/reach;
            let t = Math.max(0.0, Math.abs(s) - core[a]);
            return reach*(s + Math.sign(s)*growth[a]*t*t);
        });
    });
}

/** Is the smoke stored at higher resolution than the flow? (This is only supported without the separate medium fields) */
Solver.prototype.usesBricks = function()
{
    return this.settings.detail >= 2 && !this.settings.use_medium;
}

/** Is the flow refined near the surface of the smoke? */
Solver.prototype.usesFlow = function()
{
    return this.settings.refine && this.flow_share > 0.0 && this.usesBricks();
}

/** Does the user's "inject" program call openness(), to find out how much of the heat radiated at each point escapes? */
Solver.prototype.usesOpenness = function()
{
    return /\bopenness\s*\(/.test(trinity.getGlsl('inject').replace(/\/\/.*$/gm, ''));
}

/** How much coarser should the grid for the blast be than the one for the rest of the simulation? (see js/blast.js) */
Solver.prototype.blastScale = function(N) { return this.settings.blast_scale || ((Math.max(N[0], N[2]) >= 112) ? 2 : 1); }

/** Does the simulation start with a blast? */
Solver.prototype.usesBlast = function()
{
    return this.settings.blast_duration > 0.0 && this.settings.si_units && !this.settings.use_medium &&
           Solver.defines(trinity.getGlsl('initial'), 'void', 'initial_blast');
}

/** Factor by which the camera should have retreated at the given time */
Solver.prototype.cameraScale = function(time)
{
    let S = this.settings;
    return (S.growth_time > 0.0) ? Math.pow(1.0 + time/S.growth_time, S.growth_power) : 1.0;
}

/** Factor by which the domain has expanded at the given time */
Solver.prototype.domainScale = function(time)
{
    let S = this.settings;
    let early = (S.early_time > 0.0) ? 1.0 - (1.0 - S.early_scale)*Math.exp(-time/S.early_time) : 1.0;
    return early*this.cameraScale(time);
}

Solver.prototype.timestepAt = function(time)
{
    let S = this.settings;
    let dt = S.timestep;
    if (S.timestep_start > 0.0)
    {
        // (shorter at high resolution, so that the gas does not cross too many voxels in one step)
        let finer = Math.sqrt(Math.max(1.0, this.quality));
        dt = Math.min(dt/finer, S.timestep_start + S.timestep_growth/finer*time);
    }
    if (this.output_interval > 0.0)
    {
        let remaining = (Math.floor(time/this.output_interval + 1.0e-3) + 1)*this.output_interval - time;
        if (dt > 0.999*remaining) dt = remaining;
        else if (dt > 0.5*remaining) dt = 0.5*remaining;
    }
    return dt;
}

/** Has the simulation reached its end? (The next step will start it again) */
Solver.prototype.isOver = function()
{
    let S = this.settings;
    return this.frame >= S.max_timesteps || (S.max_time > 0.0 && this.time >= 0.9999*S.max_time);
}

/** Describe the geometry of the grid at the given time */
Solver.prototype.domainAt = function(time)
{
    // The domain grows about the center of its floor. Its lower corner is at the world space origin when the scale is 1
    let N = this.N;
    let anchor = [0.5, 0.0, 0.5];
    let scale = this.domainScale(time);
    let dL = this.dL0*scale;
    let L = N.map((n, a) => n*dL*this.settings.stretch[a]);
    let boundsMin = L.map((x, a) => anchor[a]*x*(1.0 - scale)/scale);
    let boundsMax = boundsMin.map((x, a) => x + L[a]);
    let { uCore: core, uGrowth: growth } = this.gridUniforms();
    return {
        N: N,
        dL: dL,                                 // size of the (smallest) voxels
        L: L,
        /** Coordinate along one of the axes, given a position in voxels (the same as worldPosition in shaders/grid.glsl, but in the coordinates of the scene) */
        position: (x, a) => {
            let reach = (1.0 - anchor[a])*N[a];
            let s = (x - anchor[a]*N[a])/reach;
            let t = Math.max(0.0, Math.abs(s) - core[a]);
            return boundsMin[a] + anchor[a]*L[a] + dL*reach*(s + Math.sign(s)*growth[a]*t*t);
        },
        /** The opposite of that */
        voxels: (x, a) => {
            let reach = (1.0 - anchor[a])*N[a];
            let s = (x - boundsMin[a] - anchor[a]*L[a])/(dL*reach);
            let t = Math.max(0.0, Math.abs(s) - core[a]);
            return anchor[a]*N[a] + reach*Math.sign(s)*(Math.min(Math.abs(s), core[a]) + 2.0*t/(1.0 + Math.sqrt(1.0 + 4.0*growth[a]*t)));
        },
        scale: scale,
        cameraScale: this.cameraScale(time),
        anchor: anchor,
        boundsMin: boundsMin,
        boundsMax: boundsMax,
        boundsCenter: boundsMin.map((x, a) => 0.5*(x + boundsMax[a]))
    };
}

/** The current geometry of the grid */
Solver.prototype.getDomain = function() { return this.domain; }

/**
* Choose which moment to draw: up to one timestep before that of the current state. The gas is then drawn part of the way along the path which it took
* during the step. So the picture can move smoothly, however few steps there are.
*/
Solver.prototype.show = function(time)
{
    let dt = this.time - this.previous_time;
    this.behind = (this.traced_last && dt > 0.0) ? Math.min(1.0, Math.max(0.0, (this.time - time)/dt)) : 0.0;
    this.shown_time = this.time - this.behind*dt;
    this.shown_domain = (this.behind > 0.0) ? this.domainAt(this.shown_time) : this.domain;
}

/** The geometry of the grid at that moment */
Solver.prototype.getShownDomain = function() { return this.shown_domain || this.domain; }

/** Set the resolution of the scene, and (re)allocate everything */
Solver.prototype.resize = function(Nx, Ny, Nz)
{
    this.settings.Nx = Nx;
    this.settings.Ny = Ny;
    this.settings.Nz = Nz;
    this.allocate();
}

Solver.prototype.setQuality = function(quality)
{
    this.quality = quality;
    this.allocate();
}

/** Resolution of the flow for a given quality setting */
Solver.prototype.resolutionAt = function(quality)
{
    // The multigrid solver works best if the resolution can be halved exactly a few times
    let S = this.settings;
    let limit = GLU.max3D;
    return [S.Nx, S.Ny, S.Nz].map(n => {
        let r = Math.max(1, Math.round(n*quality));
        if (n < 16) return Math.max(Math.min(n, 2), r);
        return Math.min(limit, Math.max(8, 8*Math.round(r/8)));
    });
}

/** Approximate GPU memory needed to simulate the flow at the given resolution, in bytes */
Solver.prototype.memoryNeeded = function(N)
{
    let perVoxel = 8*(3 + 2 + 3 + 3 + 1 + 4) + 12 + (this.settings.use_medium ? 48 : 0) // see allocate()
                 + 20*(this.isStretched() ? 1.45 : 8/7)                        // multigrid
                 + (this.usesBlast() ? Blast.BYTES/Math.pow(this.blastScale(N), 3) : 0)
                 + 40*Math.pow(Math.min(1.0, 112.0/Math.max(...N)), 3);        // lighting (see Renderer.allocateLighting)
    return perVoxel*N[0]*N[1]*N[2];
}

Solver.prototype.allocate = function()
{
    let S = this.settings;
    let quality = this.quality;
    while (true)
    {
        let N = this.resolutionAt(quality);
        if (this.tryAllocate(N, quality)) break;

        // Not enough memory, so try again at a lower resolution
        if (GLU.isLost && GLU.isLost()) throw new Error('[Trinity] the graphics card gave up while allocating memory'); // (see Trinity.context_lost)
        this.dispose();
        quality *= 0.8;
        if (quality < 0.1*this.quality) GLU.fail('Could not allocate enough GPU memory for the simulation.');
        trinity.notify(`Not enough GPU memory for a grid of ${N.join('×')}, so trying a lower resolution`, true);
    }
    this.dL0 = S.voxel_size/quality;
    this.domain = this.domainAt(this.time);
    this.settle();
    if (trinity.getRenderer()) trinity.render_dirty();
}

Solver.prototype.tryAllocate = function(N, quality)
{
    let S = this.settings;

    // Thin directions are treated as if between two sheets of glass, i.e. the flow is effectively two-dimensional
    let thin = [S.Nx, S.Ny, S.Nz].map(n => n < 16);
    let openLo = [!(S.solid_x || thin[0]), !(S.solid_floor   || thin[1]), !(S.solid_z || thin[2])].map(Number);
    let openHi = [!(S.solid_x || thin[0]), !(S.solid_ceiling || thin[1]), !(S.solid_z || thin[2])].map(Number);

    let detail = this.usesBricks() ? [8, 4, 2].find(n => S.detail*this.detail_boost >= n) : 1;
    let key = JSON.stringify([N, detail, openLo, openHi, S.use_medium, S.si_units, this.usesBlast() ? this.blastScale(N) : 0, this.memory_budget, this.usesFlow() ? this.flow_share : 0.0, S.structure, S.fragments && Object.assign({}, S.fragments, { points: null })]);
    if (key == this.allocation) return true;
    this.dispose();

    let volumes = (count, format) => Array.from({length: count}, () => new GLU.Texture3D(N, format, {linear: true}));
    let ok = GLU.tryAllocate(() => {
        this.V            = volumes(3, 'rgba16f');     // velocity
        this.advected     = volumes(1, 'rgba16f')[0];  // the velocity field to advect (see sim-project.glsl)
        this.impulse      = volumes(1, 'rgba16f')[0];  // forces applied at the end of the step
        this.T            = volumes(3, 'rgba16f');     // temperature (or any four scalar fields)
        this.absorption   = S.use_medium ? volumes(3, 'rgba16f') : [];
        this.scattering   = S.use_medium ? volumes(3, 'rgba16f') : [];
        this.displacement = volumes(2, 'rgba16f');     // backward and forward displacements over a timestep
        this.motion       = volumes(1, 'rgba16f')[0];  // the backward displacement over the last complete timestep (see show)
        this.vorticity    = volumes(1, 'rgba16f')[0];
        this.aperture     = volumes(1, 'rgba8')[0];
        this.offsets      = [volumes(2, 'rgba16f'), volumes(2, 'rgba16f')]; // (see sim-coordinates.glsl)
        this.activity     = new GLU.Texture3D(N, 'rg16f', {linear: true, mips: true}); // optical depth of each voxel
        this.openness     = new GLU.Texture3D(N.map(n => Math.ceil(n/2)), 'r16f', {linear: true});
        let half = N.map(n => Math.ceil(n/2));
        this.surface      = [0, 1].map(() => ['rgba16f', 'r16f'].map(format => new GLU.Texture3D(half, format, {linear: true}))); // (see sim-surface.glsl)
        this.heating      = S.si_units ? volumes(1, 'r16f') : []; // rate of expansion due to this (see sim-correct-scalars.glsl)
        this.multigrid    = new Multigrid(N, openLo, openHi, this.voxelEdges(N));
        this.textures = [].concat(this.V, [this.advected, this.impulse], this.T, this.absorption, this.scattering,
                                  this.displacement, ...this.offsets, ...this.surface, [this.motion, this.vorticity, this.aperture, this.activity, this.openness], this.heating);
        return this.textures.concat(...this.multigrid.levels.map(level => [level.P[0], level.P[1], level.R, level.C]));
    });
    if (!ok)
    {
        this.textures = null;
        return false;
    }
    if (this.budget) this.budget.dispose();
    this.budget = S.si_units ? new GLU.RenderTarget([new GLU.Texture([N[0], N[1]], 'rgba32f')]) : null;

    this.blast = null;
    if (this.usesBlast())
    {
        this.blast = new Blast(N, this.blastScale(N));
        if (!this.blast.allocate()) { this.blast = null; return false; }
    }

    this.structure = null;
    if (S.structure)
    {
        this.structure = City.fromDescription(S.structure, quality, 0.4*this.memory_budget);
        if (!this.structure.allocate()) { this.structure = null; return false; }
    }

    // Use whatever is left of the memory budget for the sparse grid
    this.bricks = null;
    this.flow = null;
    this.fragments = null;
    if (detail > 1)
    {
        let bytes = Math.max(0.1e9, this.memory_budget - this.memoryNeeded(N) - (this.structure ? this.structure.bytes() : 0));
        let renderer = trinity.getRenderer();
        let share = this.usesFlow() ? this.flow_share : 0.0;
        while (bytes > 1.0e7)
        {
            let bricks = new BrickGrid(N, detail, (1.0 - share)*bytes, { looks: !!(renderer && renderer.tabulateLook) });
            if (bricks.allocate()) { this.bricks = bricks; break; }
            bytes *= 0.6;
        }
        if (this.bricks && share > 0.0)
        {
            let flow = new FineFlow(N, this.bricks, share*bytes, openLo, openHi);
            if (flow.allocate()) this.flow = flow;
        }
        if (this.bricks && S.fragments) this.fragments = new Fragments(S.fragments);
    }

    this.allocation = key;
    this.N = N;
    this.openLo = openLo;
    this.openHi = openHi;
    this.frame = 0;
    this.time = 0.0;
    return true;
}

Solver.prototype.dispose = function()
{
    if (this.bricks) this.bricks.dispose();
    this.bricks = null;
    if (this.flow) this.flow.dispose();
    this.flow = null;
    if (this.fragments) this.fragments.dispose();
    this.fragments = null;
    if (this.blast) this.blast.dispose();
    this.blast = null;
    if (this.structure) this.structure.dispose();
    this.structure = null;
    if (this.textures)
    {
        this.textures.forEach(t => t.dispose());
        this.multigrid.dispose();
    }
    this.textures = null;
    this.allocation = null;
}

/** Total size of the simulation state on the GPU, in bytes */
Solver.prototype.bytes = function()
{
    if (!this.textures) return 0;
    return this.textures.reduce((sum, t) => sum + t.bytes(), this.multigrid.bytes()) + (this.bricks ? this.bricks.bytes() : 0) + (this.flow ? this.flow.bytes() : 0) + (this.blast ? this.blast.bytes() : 0) + (this.structure ? this.structure.bytes() : 0);
}

/** Resolution of the smoke (which may be stored sparsely) */
Solver.prototype.getFineResolution = function()
{
    return this.N.map(n => n*(this.bricks ? this.bricks.scale : 1));
}

///////////////////////////////////////////////////////////////
// Access to the simulated fields
///////////////////////////////////////////////////////////////

Solver.prototype.getVelocity    = function() { return this.V[0]; }
Solver.prototype.getTemperature = function() { return this.T[0]; }
Solver.prototype.getAbsorption  = function() { return this.absorption[0]; }
Solver.prototype.getScattering  = function() { return this.scattering[0]; }
Solver.prototype.getPressure    = function() { return this.multigrid.getSolution(); }
Solver.prototype.getBricks      = function() { return this.bricks; }
Solver.prototype.getStructure   = function() { return this.structure; }

///////////////////////////////////////////////////////////////
// Simulation
///////////////////////////////////////////////////////////////

Solver.prototype.pauseToggle = function() { this.paused = !this.paused; }

Solver.prototype.restart = function()
{
    this.frame = 0;
    this.time = 0.0;
    this.budget_request = null;
    if (this.blast) { this.blast.requested = false; this.blast.front = null; }
    if (this.N) { this.domain = this.domainAt(0.0); this.settle(); }
}

/** Show the current state, since there is no step leading up to it */
Solver.prototype.settle = function()
{
    this.traced_last = false;
    this.previous_time = this.time;
    this.show(this.time);
}

/** Run one of the kernels (this, like most of what follows, is a generator: see GLU.Pacer) */
Solver.prototype.run = function*(name, outputs, uniforms)
{
    yield* this.kernels[name].jobs(outputs, Object.assign({}, this.uniforms_user, this.uniforms_grid, uniforms));
}

/** The same for the tiles of a sparse grid */
Solver.prototype.runTiles = function*(name, tiles, pools, uniforms)
{
    yield* this.kernels[name].jobs(tiles, pools, Object.assign({}, this.uniforms_user, this.uniforms_grid, uniforms));
}

/** Declare that the contents of some textures are no longer needed. The CPU version then reuses their memory until they are next
*   written to (see cpu/glu.js), which halves the amount it needs. On the GPU this does nothing. */
Solver.prototype.release = function(...textures)
{
    if (GLU.release) textures.forEach(t => GLU.release(t));
}

/** Work out how visible the gas is, and how well each part of it is insulated by the rest, given the index of the scalar fields to use */
Solver.prototype.updateActivity = function*(index)
{
    if (!this.kernels['activity'] || !(this.bricks || this.usesOpenness())) return;
    yield* this.run('activity', [this.activity], Object.assign(trinity.getRenderer().mediumUniforms(), this.scalarUniforms(index)));
    if (this.usesOpenness() || this.usesBillows()) this.activity.generateMips();
    let rest = (GLU.handheld && this.frame > 10 && this.frame % 2 == 1); // (this changes slowly, so tablets only do it every other step. In between, they update the light instead)
    if (this.usesOpenness() && !rest) yield* this.run('openness', [this.openness], { activity_sampler: this.activity, uOpennessN: this.openness.size });
    if (this.usesBillows())  yield* this.run('surface', this.surface[1], { activity_sampler: this.activity, uSurfaceN: this.surface[1][0].size });
    this.new_surface = true;
}

/** Start to use the surface which this found, along with the rest of the new state */
Solver.prototype.commitSurface = function()
{
    if (this.new_surface) this.surface.reverse();
    this.new_surface = false;
}

/** Is detail added to the surface of the smoke when drawing it? */
Solver.prototype.usesBillows = function()
{
    return this.settings.billows > 0.0 && this.usesBricks();
}

/** What is needed to evaluate the smoke with this added detail: the GLSL code, and uniforms for it */
Solver.prototype.billowsShader = function() { return this.usesBillows() ? Shaders['billows'] : ''; }

Solver.prototype.billowUniforms = function(time=this.time, next=false)
{
    if (!this.usesBillows() || !this.billow_pattern) return {};
    let S = this.settings;
    let weight = x => Math.min(1.0, 3.0*Math.abs(Math.sin(Math.PI*x)));
    let grown = (S.blast_duration > 0.0) ? Math.min(1.0, time/(1.5*S.blast_duration)) : 1.0; // (a new fireball is smooth)

    // (either of the current state, or during a step, of the next)
    let phase = this.pattern_phase, offsets = this.offsets[0], surface = this.surface[0];
    if (next && this.pattern_phase_next !== null) [phase, offsets] = [this.pattern_phase_next, this.offsets[1]];
    if (next && this.new_surface) surface = this.surface[1];
    return { billows_sampler: this.billow_pattern, surface_sampler: surface[0], height_sampler: surface[1], offsets0_sampler: offsets[0], offsets1_sampler: offsets[1],
             uBillowWeights: [weight(phase), weight(phase + 0.5)], uBillowShift0: Solver.patternShift(Math.floor(phase)), uBillowShift1: Solver.patternShift(0.5 + Math.floor(phase + 0.5)),
             uBillowSize: S.billow_size, uBillowDepth: S.billows*grown, uBillowContrast: S.billow_contrast*grown };
}

/** Where to start reading a tiling pattern, for each time that it is reset */
Solver.patternShift = function(n)
{
    return [0.819, 0.671, 0.550].map(x => { let y = 7.3 + 2.0*n*x; return y - Math.floor(y); });
}

/** The scalar fields with a given index, as a list of textures to write to */
Solver.prototype.scalars = function(index)
{
    return this.settings.use_medium ? [this.T[index], this.absorption[index], this.scattering[index]] : [this.T[index]];
}

/** The scalar fields with a given index, as uniforms to read from. They are named according to the stage of the advection (0 or 1). */
Solver.prototype.scalarUniforms = function(index, stage=0)
{
    let suffix = (stage ? '1' : '') + '_sampler';
    let uniforms = {};
    uniforms['T' + suffix] = this.T[index];
    if (this.settings.use_medium)
    {
        uniforms['absorption' + suffix] = this.absorption[index];
        uniforms['scattering' + suffix] = this.scattering[index];
    }
    return uniforms;
}

Solver.prototype.setGridUniforms = function(domain, time, dt)
{
    this.uniforms_grid = {
        uN: this.N,
        uL: domain.L,
        uDL: domain.dL,
        uOpenLo: this.openLo,
        uOpenHi: this.openHi,
        uTime: time,
        uDt: dt,
        openness_sampler: this.openness
    };
    Object.assign(this.uniforms_grid, this.gridUniforms(), this.atmosphereUniforms(), this.groundUniforms(time));
}

/** Uniforms which describe the ground, and anything standing on it */
Solver.prototype.groundUniforms = function(time)
{
    // Explosions on the ground dig a crater, in scenes which have parameters for its final size
    let { crater_radius, crater_depth } = this.uniforms_user;
    let formed = (crater_radius > 0.0) ? 1.0 - Math.exp(-time/(1.5e-3*crater_radius)) : 0.0;
    return Object.assign({ uCrater: [formed*(crater_radius || 0.0), formed*(crater_depth || 0.0)] }, this.structure ? this.structure.getUniforms() : {});
}

/** Uniforms which describe the undisturbed atmosphere, in scenes which use SI units */
Solver.prototype.atmosphereUniforms = function()
{
    let S = this.settings;
    return { uAirPressure: S.air_pressure, uAirTemperature: S.air_temperature, uLapseRate: S.lapse_rate, uGravity: S.gravity };
}

/** Temperature of the undisturbed air at a given height (the same as in shaders/atmosphere.glsl) */
Solver.prototype.airTemperature = function(height)
{
    let S = this.settings;
    return Math.max(S.air_temperature - S.lapse_rate*height, Math.min(S.air_temperature, 216.65));
}

/** Fill all the fields according to the user's "initial" program */
Solver.prototype.initialize = function*()
{
    if (this.initial_state)
    {
        yield* this.restoreJobs(this.initial_state);
        return;
    }
    this.domain = this.domainAt(0.0);
    this.setGridUniforms(this.domain, 0.0, 0.0);
    this.heat = null;
    this.excess_heat = 0.0;
    if (this.bricks) this.bricks.clear();
    if (this.flow) this.flow.clear();
    yield* this.preparePatterns();
    this.resetPatterns();
    yield* this.run('initial-velocity', [this.V[1]], {});
    yield* this.run('initial-scalars', this.scalars(0), {});
    if (this.structure) yield* this.structure.initialize(this);
    yield* this.updateActivity(0);
    this.commitSurface();
    yield* this.project(this.V[1], this.V[0], 0, 4, 0.0, 0.0);
    this.blasting = !!this.blast;
    if (this.blasting)
    {
        yield* this.blast.update(this, 'blast-initial', {});
        yield* this.blast.toFields(this, this.V[0], this.T[0], false);
    }
}

/** Show the calm before the explosion, until the simulation is started */
Solver.prototype.prepareJobs = function*()
{
    if (!this.compiled_successfully || !this.textures) return;
    this.domain = this.domainAt(0.0);
    this.blasting = false;
    this.setGridUniforms(this.domain, 0.0, 0.0);
    if (this.bricks) this.bricks.clear();
    if (this.flow) this.flow.clear();
    yield* this.preparePatterns();
    this.resetPatterns();
    yield* this.run('initial-velocity', [this.V[0]], {});
    yield* this.run('initial-scalars', this.scalars(0), {});
    yield* this.updateActivity(0);
    this.commitSurface();
    if (this.structure) yield* this.structure.initialize(this);
    this.settle();
}

/**
* Replace the current state with one supplied by the CPU, such as the contents of a file.
* @param {object} state - containing time, frame, and the following functions of world space position:
*   covers(x, y, z):          is there any data here? (Elsewhere, the fields are as specified by the "initial" program)
*   scalars(x, y, z, out):    stores the four scalar fields in out, in the same form as in the textures (see packFields in atmosphere.glsl)
*   velocity(x, y, z, axis):  returns one component of the velocity (this function is optional)
*   patterns, pattern_phase:  the coordinates used to look up the patterns, see stepPatterns (each a VDB.Sampler; these are optional)
* and optionally coarse (like scalars, for the clear air outside the sparse grid), absorption and scattering (each a VDB.Sampler), and
* structure (a list of them, see Structure.restore)
*/
Solver.prototype.restoreJobs = function*(state)
{
    this.time = state.time;
    this.frame = Math.max(1, state.frame);
    let domain = this.domain = this.domainAt(this.time);
    this.blasting = false;
    this.budget_request = null;
    this.pressure_unit = 0.0;
    this.heat = null;
    this.excess_heat = 0.0;
    this.setGridUniforms(domain, this.time, 0.0);
    if (this.bricks) this.bricks.clear();
    if (this.flow) this.flow.clear();
    yield* this.preparePatterns();
    this.resetPatterns();
    yield* this.run('initial-velocity', [this.V[1]], {});
    yield* this.run('initial-scalars', this.scalars(0), {});

    if (this.structure) yield* this.structure.initialize(this);
    if (this.structure && state.structure) yield* this.structure.restore(this, ...state.structure);

    let [nx, ny, nz] = this.N;
    let [x0, y0, z0] = domain.boundsMin;
    let h = domain.dL;
    let layer = new Float32Array(4*nx*ny);
    if (state.velocity)
        for (let k=0; k<nz; ++k)
        {
            for (let j=0, n=0; j<ny; ++j)
                for (let i=0; i<nx; ++i, n+=4)
                {
                    layer[n + 0] = state.velocity(x0 + i*h, y0 + (j + 0.5)*h, z0 + (k + 0.5)*h, 0);
                    layer[n + 1] = state.velocity(x0 + (i + 0.5)*h, y0 + j*h, z0 + (k + 0.5)*h, 1);
                    layer[n + 2] = state.velocity(x0 + (i + 0.5)*h, y0 + (j + 0.5)*h, z0 + k*h, 2);
                }
            this.V[1].upload(layer, k, 1);
            yield nx*ny;
        }

    if (state.patterns)
    {
        this.pattern_phase = state.pattern_phase;
        for (let n=0; n<2; ++n)
        {
            // (these are in voxels, whose size could have changed)
            let sampler = state.patterns[n];
            let ratio = 1.0/(sampler.inverse[0][0]*h);
            for (let k=0; k<nz; ++k)
            {
                for (let j=0, m=0; j<ny; ++j)
                    for (let i=0; i<nx; ++i, m+=4)
                        for (let c=0; c<3; ++c) layer[m + c] = ratio*sampler.sample(x0 + (i + 0.5)*h, y0 + (j + 0.5)*h, z0 + (k + 0.5)*h, c);
                this.offsets[0][n].upload(layer, k, 1);
                yield nx*ny;
            }
        }
    }

    // Replace the values of a texture wherever there is any data
    let fill = function*(texture, sample, covers) {
        let value = [0, 0, 0, 0];
        for (let k=0; k<nz; ++k)
        {
            texture.readLayer(k, layer);
            for (let j=0, n=0; j<ny; ++j)
                for (let i=0; i<nx; ++i, n+=4)
                {
                    let x = x0 + (i + 0.5)*h, y = y0 + (j + 0.5)*h, z = z0 + (k + 0.5)*h;
                    if (!covers(x, y, z)) continue;
                    sample(x, y, z, value);
                    for (let c=0; c<4; ++c) layer[n + c] = value[c];
                }
            texture.upload(layer, k, 1);
            yield nx*ny;
        }
    };

    if (this.bricks)
    {
        if (state.coarse) yield* fill(this.T[0], state.coarse, () => true);

        // Store the bricks which contain any data
        let bricks = this.bricks;
        const TILE = BrickGrid.TILE;
        let size = BrickGrid.BRICK*h/bricks.scale;
        let codes = new Uint8Array(bricks.count);
        let [bx, by, bz] = bricks.size;
        for (let n=0; n<bricks.count; ++n)
        {
            let [i, j, k] = [n % bx, Math.floor(n/bx) % by, Math.floor(n/(bx*by))];
            for (let m=0; m<64 && !codes[n]; ++m)
                if (state.covers(x0 + (i + ((m & 3) + 0.5)/4)*size, y0 + (j + (((m >> 2) & 3) + 0.5)/4)*size, z0 + (k + ((m >> 4) + 0.5)/4)*size))
                    codes[n] = 128;
            if (n % 256 == 0) yield 1;
        }
        bricks.assign(codes);

        let texels = new Float32Array(4*TILE*TILE*TILE);
        let value = [0, 0, 0, 0];
        for (const {tile, brick, level} of bricks.listTiles(bricks.next).flat())
        {
            let coordinate = (a, n) => domain.boundsMin[a] + (brick[a] + (n - 0.5)/BrickGrid.BRICK)*size*(1 << level);
            let interior = n => Math.min(Math.max(n, 1), BrickGrid.BRICK);
            for (let k=0, t=0; k<TILE; ++k)
                for (let j=0; j<TILE; ++j)
                    for (let i=0; i<TILE; ++i, t+=4)
                    {
                        let x = coordinate(0, i), y = coordinate(1, j), z = coordinate(2, k);
                        let edge = (i == 0 || j == 0 || k == 0 || i == TILE-1 || j == TILE-1 || k == TILE-1);
                        if (edge && !state.covers(x, y, z))
                            x = coordinate(0, interior(i)), y = coordinate(1, interior(j)), z = coordinate(2, interior(k));
                        state.scalars(x, y, z, value);
                        for (let c=0; c<4; ++c) texels[t + c] = value[c];
                    }
            bricks.pools[1].uploadBlock(tile.map(x => x*TILE), [TILE, TILE, TILE], texels);
            yield TILE*TILE*TILE;
        }
        bricks.commit();
        yield* this.run('restrict-bricks', [this.T[1]], {
            uScale: bricks.scale, T_sampler: this.T[0], pool_sampler: bricks.pools[0], table_sampler: bricks.tables[0] });
        [this.T[0], this.T[1]] = [this.T[1], this.T[0]];
    }
    else
    {
        let vector = sampler => (x, y, z, out) => { for (let c=0; c<3; ++c) out[c] = sampler.sample(x, y, z, c); };
        yield* fill(this.T[0], state.scalars, state.covers);
        if (this.settings.use_medium && state.absorption) yield* fill(this.absorption[0], vector(state.absorption), state.covers);
        if (this.settings.use_medium && state.scattering) yield* fill(this.scattering[0], vector(state.scattering), state.covers);
    }
    yield* this.updateActivity(0);
    this.commitSurface();
    yield* this.project(this.V[1], this.V[0], 0, 6, 0.0, 0.0);
    this.settle();
}

/** Ask how much heat there is in the gas (see shaders/sim-budget.glsl) */
Solver.prototype.requestBudget = function*(scalars, dt, domain)
{
    if (!this.budget) return;
    yield* this.kernels['budget'].request(this.budget, Object.assign({}, this.uniforms_grid, { T_sampler: this.T[scalars], V_sampler: this.V[0], heating_sampler: this.heating[0] }));
    this.budget_request = { dt: dt, volume: Math.pow(domain.dL, 3) };
}

/** At the start of the next step, when that has arrived, work out how much was gained or lost by mistake. The step then corrects for it */
Solver.prototype.updateBudget = function*()
{
    if (!this.budget_request) return;
    let {dt, volume} = this.budget_request;
    this.budget_request = null;
    let size = this.budget.size;
    let data = yield* this.budget.receive(new Float32Array(4*size[0]*size[1]));
    let [heat, rate, mixing] = [0, 1, 2].map(c => { let sum = 0.0; for (let i=c; i<data.length; i+=4) sum += data[i]; return sum*volume; });
    this.heat = (this.heat === null) ? heat : this.heat + dt*rate;
    this.excess_heat = Math.min(0.05, Math.max(-0.01, 0.5*(heat - this.heat)/Math.max(mixing, volume)));
}

/** Advance the simulation by one timestep during the blast phase */
Solver.prototype.stepBlast = function*(time, dt, domain)
{
    let S = this.settings;
    yield* this.blast.step(this, time, dt);
    yield* this.blast.update(this, 'blast-sources', {});
    this.release(...this.blast.spare());
    this.refined = false;

    // Once it is over, hand over to the main solver. The flow left behind has no more sound waves, so can be made incompressible.
    let finished = (time + dt >= S.blast_duration || !!this.rehearsing); // (see Trinity.pictureJobs)
    if (!finished) yield* this.blast.requestSpeed(this);
    yield* this.blast.toFields(this, this.V[1], this.T[2], finished);
    yield* this.updateActivity(2);
    let updated = 2;
    if (this.bricks)
    {
        let [back, forward] = this.displacement;
        yield* this.requestBricks();
        yield* this.run('trace', [back, forward], { V_sampler: this.V[0], uDLold: this.domain.dL });
        this.traced = true;
        yield* this.run('advect-scalars', this.scalars(1), Object.assign({ back_sampler: back }, this.scalarUniforms(0)));
        yield* this.run('vorticity', [this.vorticity], { V_sampler: this.V[1] });
        yield* this.stepBricks(back, forward, time, dt, 1);
        this.release(back, forward, this.vorticity, this.T[0], this.T[2]);
        updated = 1;
    }
    this.release(this.V[0]);
    if (finished)
    {
        // The air is still moving outwards behind the shock wave, which has left by now. This is part of the sound, so remove it
        // too, by not letting anything through the sides of the domain.
        let closed = [0, 0, 0];
        this.multigrid.setOpen(closed, closed);
        Object.assign(this.uniforms_grid, { uOpenLo: closed, uOpenHi: closed });
        yield* this.project(this.V[1], this.V[0], updated, 6, 0.0, 0.0);
        this.multigrid.setOpen(this.openLo, this.openHi);
        this.pressure_unit = 0.0;
        this.blasting = false;
        this.release(this.V[1], ...this.blast.textures);
    }
    else [this.V[0], this.V[1]] = [this.V[1], this.V[0]];
    return updated;
}

/**
* Compute the pressure which gives the velocity field the required divergence, and apply it.
* @param {Texture3D} Vin    - input velocity
* @param {Texture3D} Vout   - output velocity
* @param {number} scalars   - index of the current scalar fields, which the density depends on
* @param {number} cycles    - number of multigrid cycles
* @param {number} guess     - scale factor for using the previous pressure as an initial guess (or 0 to start from scratch)
* @param {number} reflect   - see sim-project.glsl
* @param {boolean} heated   - allow for the expansion of gas which was just heated
*/
Solver.prototype.project = function*(Vin, Vout, scalars, cycles, guess, reflect, heated=false)
{
    let fields = this.scalarUniforms(scalars);
    let mg = this.multigrid;
    yield* this.run('coefficients', [mg.getCoefficients(), this.aperture], fields);
    yield* this.run('divergence', [mg.getRightHandSide()], Object.assign({
        V_sampler: Vin, aperture_sampler: this.aperture, uExpansion: 0.01*this.settings.expansion,
        heating_sampler: this.heating[0], uHeating: (heated && this.heating.length) ? 1.0 : 0.0 }, fields));
    yield* mg.coarsenCoefficients();
    yield* mg.solve(cycles, guess);
    yield* this.run('project', [Vout, this.advected], {
        V_sampler: Vin, P_sampler: mg.getSolution(), coefficient_sampler: mg.getCoefficients(), aperture_sampler: this.aperture,
        impulse_sampler: this.impulse, uReflect: reflect });
    this.release(...mg.scratch());
}

/** Make the patterns from which detail below the scale of the grid is made, if this has not been done yet */
Solver.prototype.preparePatterns = function*()
{
    let make = function*(size, format, kernel, mips=false) {
        let texture = new GLU.Texture3D([size, size, size], format, {linear: true, repeat: true, mips: mips});
        yield* kernel.jobs([texture], {});
        return texture;
    };
    if (!this.noise && this.settings.turbulence > 0.0) this.noise = yield* make(64, 'rgba16f', this.kernels['noise']);
    if (!this.billow_pattern && this.usesBillows())
    {
        this.billow_pattern = yield* make(128, 'rgba8', this.kernels['billows'], true);
        this.billow_pattern.generateMips();
    }
}

/** Forget how far the gas has moved */
Solver.prototype.resetPatterns = function()
{
    this.pattern_phase = 0.0;
    this.pattern_phase_next = null;
    this.offsets[0].forEach(texture => texture.clear());
}

/** Move the coordinates used to look up these patterns along with the gas. Returns the uniforms which describe the unresolved turbulence */
Solver.prototype.stepPatterns = function*(back, time, dt)
{
    // There are two sets of coordinates. Each is reset when its weight is zero, often enough that the flow never stretches it far out of shape
    let before = this.pattern_phase;
    let phase = before + Math.min(0.2, Math.max(0.025, dt/(0.3*(time + dt))));
    let keep = [0.0, 0.5].map(x => (Math.floor(phase + x) > Math.floor(before + x)) ? 0 : 1);
    this.pattern_phase_next = phase;
    let [current, next] = this.offsets;
    yield* this.run('coordinates', next, { back_sampler: back, offsets0_sampler: current[0], offsets1_sampler: current[1], uKeep: keep });
    this.release(...current);
    if (this.settings.turbulence == 0.0) return {};

    return { noise_sampler: this.noise, vorticity_sampler: this.vorticity, offsets0_sampler: next[0], offsets1_sampler: next[1],
             uNoiseWeights: [Math.abs(Math.sin(Math.PI*phase)), Math.abs(Math.cos(Math.PI*phase))],
             uNoiseShift0: Solver.patternShift(Math.floor(phase)), uNoiseShift1: Solver.patternShift(0.5 + Math.floor(phase + 0.5)),
             uNoisePhase: 0.06*this.frame,
             uTurbulence: this.settings.turbulence };
}

/** Ask which bricks are needed to store what is visible in the new coarse fields. It takes a while for the answer to arrive, so do this early */
Solver.prototype.requestBricks = function*()
{
    let bricks = this.bricks;
    yield* this.kernels['importance'].request(bricks.importance, Object.assign({}, this.uniforms_grid, {
        uScale: bricks.scale, uBricks: bricks.size, uColumns: bricks.columns, uThreshold: 1.0e-2, uMargin: this.usesBillows() ? 2 : 1, activity_sampler: this.activity }));
}

/** Advect the scalars on the sparse fine grid, and use the result to improve the coarse version.
*   The new coarse fields are read from index 2, and written to index 1. The velocity at the end of the step is V[velocity]. */
Solver.prototype.stepBricks = function*(back, forward, time, dt, velocity)
{
    let bricks = this.bricks;
    yield* bricks.importance.receive(bricks.readback);
    let camera = trinity.getCamera && trinity.getCamera();
    let domain = this.domainAt(time + dt);
    let burning = this.fragments && this.fragments.follow(time, dt, this.uniforms_user);
    bricks.update(camera && camera.position.toArray().map((x, a) => this.domain.voxels(x, a)*bricks.scale/BrickGrid.BRICK), burning ? this.fragments.bricks(domain, bricks) : []);

    // Advect, in the same two stages as on the coarse grid
    let turbulence = (this.settings.turbulence > 0.0 || this.usesBillows()) ? yield* this.stepPatterns(back, time, dt) : {};
    let uniforms = Object.assign(bricks.getUniforms(), turbulence, {
        V_sampler: this.V[velocity], V0_sampler: this.V[1 - velocity], uDLold: this.domain.dL, uStarting: this.blasting && this.frame == 0,
        back_sampler: back, forward_sampler: forward, T_sampler: this.T[0], T1_sampler: this.T[1],
        T2_sampler: this.T[2], uBlast: this.blasting, uExcessHeat: this.excess_heat, uHeatSmoothing: this.settings.heat_smoothing });
    let variants = [{ first: this.kernels['advect-bricks'], second: this.kernels['correct-bricks'] }];
    if (this.flow && !this.blasting)
    {
        variants[0].accepts = entry => !this.flow.covers(entry);
        variants.push({ first: this.kernels['advect-refined'], second: this.kernels['correct-refined'], uniforms: this.flow.getUniforms(), accepts: entry => this.flow.covers(entry) });
    }
    yield* bricks.advect(variants, Object.assign({}, this.uniforms_user, this.uniforms_grid, uniforms));
    if (burning) yield* this.fragments.burn(this);

    yield* this.run('restrict-bricks', [this.T[1]], Object.assign({ T_sampler: this.T[2] }, bricks.unfinished()));
    yield* bricks.finish(this.kernels['aprons'], Object.assign({ T_sampler: this.T[1], uExtend: false }, this.uniforms_grid));
    let renderer = trinity.getRenderer();
    if (bricks.looks) yield* renderer.tabulateLook(this, time + dt, back);
}

/** Advance the simulation by one timestep. (The current state remains available for rendering until this completes) */
Solver.prototype.stepJobs = function*()
{
    if (!this.compiled_successfully || !this.textures)
        return;
    if (this.isOver())
    {
        while (this.hold && !GLU.blocking && this.hold()) yield GLU.HOLD;
        this.restart();
    }
    if (this.frame == 0)
        yield* this.initialize();

    let S = this.settings;
    let time = this.time;
    let dt = this.timestepAt(time);
    this.haste = 1.0;
    this.traced = false; // (do the textures in this.displacement describe the motion during this step?)
    if (this.blasting)
    {
        // Draw the blast more often if the steps would take a long time, so that it is smooth
        this.blast.fastest = yield* this.blast.measureSpeed(this);
        let longest = this.most_substeps*Blast.CFL*this.domain.dL/Math.max(1.0e-6, this.blast.fastest);
        this.haste = Math.max(0.2, Math.min(1.0, longest/dt));
        dt *= this.haste;
    }

    // The fields at index 0 are the current state, on the current grid. Everything from here on is on the grid at the end of the step
    let domain = this.domainAt(time + dt);
    this.setGridUniforms(domain, time, dt);

    let updated = yield* (this.blasting ? this.stepBlast(time, dt, domain) : this.stepFlow(time, dt, domain));
    if (this.structure) yield* this.structure.step(this, time, dt, this.V[0], this.T[updated]);

    // The last step might still be on its way to the screen
    if (this.hold && !GLU.blocking)
    {
        this.ready_at = performance.now();
        while (this.hold()) yield GLU.HOLD;
    }

    // Commit the new state
    for (const field of [this.T, this.absorption, this.scattering])
        if (field.length) [field[0], field[updated]] = [field[updated], field[0]];
    if (this.bricks) this.bricks.commit(this.kernels['aprons'], this.uniforms_grid);
    if (this.flow && this.refined) this.flow.commit();
    if (this.pattern_phase_next !== null)
    {
        this.offsets.reverse();
        this.pattern_phase = this.pattern_phase_next;
        this.pattern_phase_next = null;
    }
    if (this.traced) [this.motion, this.displacement[0]] = [this.displacement[0], this.motion];
    this.traced_last = this.traced;
    this.commitSurface();
    this.domain = domain;
    this.previous_time = time;
    this.time = time + dt;
    this.frame++;
    this.show(this.time);
}

/** Advance the simulation by one timestep with the main (low speed) solver. Returns the index of the updated scalar fields. */
Solver.prototype.stepFlow = function*(time, dt, domain)
{
    let S = this.settings;
    yield* this.updateBudget();
    let [back, forward] = this.displacement;
    yield* this.run('trace', [back, forward], { V_sampler: this.V[0], uDLold: this.domain.dL });
    this.traced = true;
    this.refined = !!this.flow;
    if (this.refined) yield* this.flow.begin(this);
    this.release(this.V[0]);

    // First stage of advection (0 -> 1)
    yield* this.run('advect-velocity', [this.V[1]], { V_sampler: this.advected, back_sampler: back });
    yield* this.run('advect-scalars', this.scalars(1), Object.assign({ back_sampler: back }, this.scalarUniforms(0)));

    // Second stage of advection of the scalars, then user sources (0, 1 -> 2)
    yield* this.run('correct-scalars', this.scalars(2).concat(this.heating), Object.assign({
        V_sampler: this.V[1], back_sampler: back, forward_sampler: forward, uExcessHeat: this.excess_heat }, this.scalarUniforms(0), this.scalarUniforms(1, 1)));
    yield* this.run('vorticity', [this.vorticity], { V_sampler: this.V[1] });
    yield* this.updateActivity(2);
    if (this.bricks) yield* this.requestBricks();
    else this.release(this.T[0], this.T[1]);

    // The same for the velocity
    let explicit = 0.5*S.reflection; // fraction of the forces applied at the start of each step
    yield* this.run('correct-velocity', [this.V[2], this.impulse], Object.assign({
        V_sampler: this.advected, V1_sampler: this.V[1], back_sampler: back, forward_sampler: forward,
        W_sampler: this.vorticity, P_sampler: this.multigrid.getSolution(), uVorticityScale: S.vorticity_scale,
        uImplicit: 1.0 - explicit, uMomentumKept: Math.exp(-S.drag*dt) }, this.scalarUniforms(2)));
    this.release(this.V[1]);
    yield* this.run('inject-velocity', [this.V[1]], { V_sampler: this.V[2], T_sampler: this.T[2] });
    if (this.refined) yield* this.flow.step(this, 2, Math.exp(-S.drag*dt));
    else this.release(this.V[2]);
    this.release(this.advected);

    // Pressure (1 -> 0). The solver works with p dt/h, so correct the initial guess for any change in this.
    let unit = dt/domain.dL;
    let guess = (this.frame > 0 && this.pressure_unit > 0.0) ? unit/this.pressure_unit : 0.0;
    this.pressure_unit = unit;
    let reflect = explicit/(1.0 - explicit) * this.timestepAt(time + dt)/dt;
    yield* this.project(this.V[this.refined ? 2 : 1], this.V[0], 2, Math.max(1, Math.round(S.pressure_cycles)), guess, reflect, true);
    this.release(this.impulse, this.V[1], this.V[2]);

    // Finally, the scalars at high resolution
    let updated = 2;
    if (this.bricks)
    {
        yield* this.stepBricks(back, forward, time, dt, 0);
        this.release(this.T[0], this.T[2]);
        updated = 1;
    }
    this.release(this.V[1], back, forward, this.vorticity);
    yield* this.requestBudget(updated, dt, domain);
    return updated;
}

/** Advance the simulation by one timestep, all in one go */
Solver.prototype.step = function()
{
    if (!this.paused) GLU.complete(this.stepJobs());
}
