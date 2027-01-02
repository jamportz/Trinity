/**
* Burning fragments, which fly out of an explosion and leave trails of fire and smoke behind.
*
* There are few enough of them to follow here. Each is thrown out at the start, falls, is slowed down by the air, and bounces when it hits the ground, where it
* goes on burning for a while. During each timestep, all of the voxels which they passed through are filled with burning gas (see shaders/sim-fragments.glsl). From then on
* that is part of the simulation like any other. So the trails drift, burn, curl up and cast shadows, without any further work.
*
* That is only done at the resolution of the bricks of the sparse grid (see js/bricks.js), since anything else would be too coarse. So this also makes sure that there
* are bricks along the way.
*
* @constructor
* @param {object} settings - what is different from Fragments.defaults
*/
var Fragments = function(settings)
{
    let S = this.settings = Object.assign({}, Fragments.defaults, settings);

    // A random number generator (mulberry32), so that they are the same each time
    let seed = S.seed;
    let random = () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0)/4294967296;
    };
    let between = ([a, b]) => a + (b - a)*random();
    this.thrown = Array.from({length: S.count}, () => {
        let up = S.up + (1.0 - S.up)*random();
        let azimuth = 2.0*Math.PI*random();
        let out = Math.sqrt(1.0 - up*up);
        let size = Math.pow(0.35 + 0.65*random(), 1.5); // (most are small: these burn out sooner, and the air slows them down more)
        let speed = between(S.speed);
        return { start: between(S.start), life: S.lasts*(0.4 + 0.9*size), size: size, drag: S.drag/size, position: S.from.map((x, a) => x + (a == 1 ? 0.3 : 1.0)*S.within*(2.0*random() - 1.0)),
                 velocity: [speed*out*Math.cos(azimuth), speed*up, speed*out*Math.sin(azimuth)] };
    });
    this.restart();
    this.tiles = new GLU.TileList();
}

Fragments.defaults = {
    count: 24,
    seed: 1,
    from: [0.0, 1.0, 0.0],              // where they come from, in meters relative to the center of the floor,
    within: 0.5,                        // and how far from there they can start
    start: [0.0, 0.05],                 // when they set off, in seconds (between these limits),
    after: null,                        // counting from the time given by this parameter of the scene, if any
    speed: [10.0, 30.0],                // how fast, in m/s
    up: 0.2,                            // the least vertical component of their direction
    drag: 0.01,                         // rate at which the air slows down the largest, per meter
    lasts: 2.5,                         // how long the largest burn for, in seconds
    width: 0.15,                        // radius of the trails at the start, in meters
    gives: [1300.0, 0.25, 1.0, 0.0]     // what they leave behind, for each of the advected fields
};

Fragments.STEP = 1.0/120.0; // for working out their paths, in seconds

Fragments.prototype.restart = function()
{
    this.time = 0.0;
    this.pieces = this.thrown.map(({ position, velocity }) => ({ position: position.slice(), velocity: velocity.slice() }));
}

Fragments.prototype.dispose = function()
{
    this.tiles.dispose();
    if (this.paths) this.paths.dispose();
    this.paths = null;
}

/** Where each of them is at a given time, and how strongly it is burning: [x, y, z, strength] */
Fragments.prototype.at = function(time)
{
    if (time < this.time - 1.0e-9) this.restart();
    const GRAVITY = 9.81;
    while (this.time < time - 1.0e-9)
    {
        let dt = Math.min(Fragments.STEP, time - this.time);
        this.time += dt;
        this.pieces.forEach(({ position: p, velocity: v }, n) => {
            let { start, drag } = this.thrown[n];
            if (this.time < start) return;
            let slower = 1.0/(1.0 + dt*drag*Math.hypot(...v));
            for (let a=0; a<3; ++a) v[a] *= slower;
            v[1] -= dt*GRAVITY;
            for (let a=0; a<3; ++a) p[a] += dt*v[a];
            if (p[1] < 0.0)
            {
                // Bounce, unless it is too slow for that
                p[1] = 0.0;
                v[1] = (v[1] < -2.0) ? -0.35*v[1] : 0.0;
                v[0] *= 0.55;
                v[2] *= 0.55;
            }
        });
    }
    return this.pieces.map(({ position }, n) => {
        let { start, life } = this.thrown[n];
        let age = (time - start)/life;
        return position.concat((age >= 0.0 && age < 1.0) ? 1.0 - age*age : 0.0);
    });
}

/**
* Find out where they go during a timestep.
* @param {object} parameters - those of the scene
* @returns whether any of them are still burning
*/
Fragments.prototype.follow = function(time, dt, parameters={})
{
    time -= parameters[this.settings.after] || 0.0;
    if (time + dt <= 0.0) return false;
    let from = this.at(Math.max(0.0, time)), to = this.at(time + dt);
    this.moves = [];
    from.forEach((a, n) => {
        let b = to[n];
        if (a[3] <= 0.0 && b[3] <= 0.0) return;
        this.moves.push({ from: a, to: b, width: this.settings.width*(0.5 + 0.5*this.thrown[n].size) });
    });
    if (!this.moves.length) return false;
    let count = this.settings.count;
    let data = new Float32Array(4*3*count);
    this.moves.forEach(({ from, to, width }, n) => { data.set(from, 4*n); data.set(to, 4*(count + n)); data[4*(2*count + n)] = width; });
    if (this.paths) this.paths.dispose();
    this.paths = new GLU.Texture([count, 3], 'rgba32f', { data: data });
    return true;
}

/** The range of each coordinate (in voxels of the coarse grid) which one of these moves could affect, in the domain at the end of the step */
Fragments.prototype.range = function({ from, to, width }, domain, margin)
{
    return [0, 1, 2].map(a => {
        let center = (a == 1) ? domain.boundsMin[1] : 0.5*(domain.boundsMin[a] + domain.boundsMax[a]);
        let lo = Math.min(from[a], to[a]) - 1.5*width, hi = Math.max(from[a], to[a]) + 1.5*width;
        return [domain.voxels(center + lo, a) - margin, domain.voxels(center + hi, a) + margin];
    });
}

/** The indices of all the bricks which they pass through */
Fragments.prototype.bricks = function(domain, grid)
{
    let size = BrickGrid.BRICK/grid.scale; // (in voxels of the coarse grid)
    let found = new Set();
    for (const move of this.moves)
    {
        let [x, y, z] = this.range(move, domain, 0.5).map(([lo, hi], a) => [Math.max(0, Math.floor(lo/size)), Math.min(grid.size[a] - 1, Math.floor(hi/size))]);
        for (let k=z[0]; k<=z[1]; ++k)
            for (let j=y[0]; j<=y[1]; ++j)
                for (let i=x[0]; i<=x[1]; ++i) found.add(i + grid.size[0]*(j + grid.size[1]*k));
    }
    return found;
}

/** Leave the trails, in the next state of the sparse grid (see BrickGrid.advect). This is a generator, like the rest of the solver */
Fragments.prototype.burn = function*(solver, domain)
{
    let grid = solver.bricks;
    let ranges = this.moves.map(move => this.range(move, domain, 1.0));
    let rows = grid.listTiles(grid.next).map(row => row.filter(({ brick, level }) => {
        let size = (BrickGrid.BRICK << level)/grid.scale;
        return ranges.some(range => range.every(([lo, hi], a) => hi >= brick[a]*size && lo <= (brick[a] + 1)*size));
    }));
    if (!rows.some(row => row.length)) return;
    this.tiles.set(rows);
    yield* solver.runTiles('fragments', this.tiles, grid.pools[2], { uScale: grid.scale, paths_sampler: this.paths, uFragments: this.moves.length, uGives: this.settings.gives });
}
