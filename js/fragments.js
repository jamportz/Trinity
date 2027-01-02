/**
* Burning fragments, which fly through the air and leave trails of fire, light and smoke behind. They are thrown out by explosions, or are the stars of a firework display.
*
* There are few enough of them to follow here. Each sets off at some time, falls, is slowed down by the air, and bounces when it hits the ground, where it goes on burning for a
* while. During each timestep, all of the voxels which they passed through are filled with burning gas (see shaders/sim-fragments.glsl). From then on that is part of the simulation
* like any other. So the trails drift, burn, curl up and cast shadows, without any further work.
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
    let random = Fragments.randomNumbers(S.seed);
    this.pieces = S.display ? Fragments.display(S.display, random) : Fragments.explosion(S, random);
    this.pieces.sort((a, b) => a.start - b.start);
    this.restart();
    this.tiles = new GLU.TileList();
}

Fragments.defaults = {
    seed: 1,
    after: null,                        // times are counted from the one given by this parameter of the scene, if any
    bounces: true,                      // otherwise, they go out when they reach the ground
    width: 0.15,                        // radius of the trails at the start, in meters
    gives: [1300.0, 0.25, 1.0, 0.0],    // what they leave behind, for each of the advected fields

    // Those thrown out by an explosion
    count: 24,
    from: [0.0, 1.0, 0.0],              // where they come from, in meters relative to the center of the floor,
    within: 0.5,                        // and how far from there they can start (or a list with the distance in each direction)
    start: [0.0, 0.05],                 // when they set off, in seconds (between these limits)
    speed: [10.0, 30.0],                // how fast, in m/s
    up: 0.2,                            // the least vertical component of their direction
    drag: 0.01,                         // rate at which the air slows down the largest, per meter
    lasts: 2.5,                         // how long the largest burn for, in seconds

    points: null,                       // how to draw them, and the sparks which they shed, as points of light (see Sparks.defaults). None of this affects the simulation
    display: null                       // or a firework display instead (see Fragments.display)
};

Fragments.STEP = 1.0/120.0; // for working out their paths, in seconds
Fragments.MOST = 24;        // the largest number which can affect the same tile during a timestep (the same as in shaders/sim-fragments.glsl)

/** A random number generator (mulberry32), so that they are the same each time */
Fragments.randomNumbers = function(seed)
{
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0)/4294967296;
    };
}

/**
* Those thrown out by an explosion. Each piece is described by:
*   start, life:         when it sets off, and how long it burns for, in seconds
*   position, velocity:  at the start, in meters relative to the center of the floor
*   drag:                rate at which the air slows it down, per meter
*   width, gives:        its trail (see Fragments.defaults)
*/
Fragments.explosion = function(S, random)
{
    let between = ([a, b]) => a + (b - a)*random();
    return Array.from({length: S.count}, () => {
        let up = S.up + (1.0 - S.up)*random();
        let azimuth = 2.0*Math.PI*random();
        let out = Math.sqrt(1.0 - up*up);
        let size = Math.pow(0.35 + 0.65*random(), 1.5); // (most are small: these burn out sooner, and the air slows them down more)
        let speed = between(S.speed);
        return { start: between(S.start), life: S.lasts*(0.4 + 0.9*size), drag: S.drag/size, width: S.width*(0.5 + 0.5*size), gives: S.gives,
                 position: S.from.map((x, a) => x + (S.within.length ? S.within[a] : (a == 1 ? 0.3 : 1.0)*S.within)*(2.0*random() - 1.0)),
                 velocity: [speed*out*Math.cos(azimuth), speed*up, speed*out*Math.sin(azimuth)] };
    });
}

/**
* A firework display. Shells rise from a few places on the ground, one after another, and each bursts into stars.
* @param {object} show - { places: list of [x, z] in meters, until: when the last one bursts, in seconds, every: average time between them (less towards the end),
*                          heights: [lowest, highest], width: radius of the trail of a star, smoke: how much of it they leave, colors: [r, g, b] for evenly spaced hues from 0 to 1 }
*/
Fragments.display = function({ places, until, every, heights, width, smoke, colors }, random)
{
    let between = (a, b) => a + (b - a)*random();
    let pick = list => list[Math.floor(random()*list.length)];
    const GOLD = 0.0, HUES = [0.2, 0.2, 0.4, 0.6, 0.6, 0.8, 0.8, 1.0];
    let color = hue => colors[Math.round(hue*(colors.length - 1))];
    let pieces = [];
    let star = (time, center, direction, { speed, drag, life, hue, wide=1.0, bright=1.0, sheds=0 }) => {
        // (it takes a moment to catch fire)
        const DARK = 7.0;
        pieces.push({ start: time + DARK/speed, life: life*between(0.85, 1.1), drag: drag, width: wide*width, gives: [0.0, smoke, bright, bright*hue],
                      position: center.map((x, a) => x + DARK*direction[a]), velocity: direction.map(x => x*speed*between(0.96, 1.04)),
                      color: color(hue).map(x => bright*x), sheds: sheds });
    };

    // Evenly spaced directions, all around
    let sphere = (count, each) => {
        let turn = 2.0*Math.PI*random();
        for (let n=0; n<count; ++n)
        {
            let y = 1.0 - 2.0*(n + 0.5)/count, r = Math.sqrt(1.0 - y*y), a = turn + 2.39996*n;
            each([r*Math.cos(a), y, r*Math.sin(a)]);
        }
    };
    const KINDS = {
        plain: (time, center) => {
            let hue = pick(HUES);
            sphere(76, d => star(time, center, d, { speed: 130.0, drag: 0.016, life: 1.9, hue: hue }));
        },
        double: (time, center) => {
            let hue = pick(HUES), other = pick(HUES);
            sphere(64, d => star(time, center, d, { speed: 135.0, drag: 0.016, life: 1.9, hue: hue }));
            sphere(28, d => star(time, center, d, { speed: 56.0, drag: 0.016, life: 1.8, hue: other }));
        },
        ring: (time, center) => {
            let hue = pick(HUES), tilt = between(0.2, 1.3), turn = 2.0*Math.PI*random();
            for (let n=0; n<34; ++n)
            {
                let a = 2.0*Math.PI*n/34, x = Math.cos(a), y = Math.sin(a)*Math.sin(tilt), z = Math.sin(a)*Math.cos(tilt);
                star(time, center, [x*Math.cos(turn) - z*Math.sin(turn), y, x*Math.sin(turn) + z*Math.cos(turn)], { speed: 120.0, drag: 0.016, life: 1.9, hue: hue });
            }
            sphere(16, d => star(time, center, d, { speed: 45.0, drag: 0.016, life: 1.6, hue: GOLD }));
        },
        willow: (time, center) => sphere(50, d => star(time, center, d, { speed: 95.0, drag: 0.020, life: 4.4, hue: GOLD, bright: 0.8, sheds: 40 })),
        palm: (time, center) => sphere(15, ([x, y, z]) => star(time, center, [x, Math.abs(y)*0.9 + 0.1, z], { speed: 84.0, drag: 0.012, life: 3.0, hue: GOLD, wide: 1.6, sheds: 60 }))
    };
    const ORDER = ['plain', 'double', 'willow', 'plain', 'ring', 'double', 'palm', 'plain', 'willow', 'double'];
    for (let time=1.0, n=0; time<until; ++n)
    {
        let [x, z] = places[n % places.length];
        let center = [x + between(-25.0, 25.0), between(...heights), z + between(-25.0, 25.0)];
        KINDS[(n < 3) ? ['willow', 'double', 'plain'][n] : pick(ORDER)](time, center);

        // The shell, on its way there
        const RISE = 2.6, SPEED = 26.0; // (in seconds, and in m/s at the end)
        let before = Math.min(RISE, time + 1.0);
        pieces.push({ start: time - before, life: 1.02*before, drag: 0.0, width: 0.7*width, gives: [0.0, 0.5*smoke, 0.25, 0.0], color: color(GOLD).map(x => 0.6*x), sheds: 40,
                      position: [x + (center[0] - x)*(1.0 - before/7.0), center[1] - before*(SPEED + 0.5*9.81*before), z + (center[2] - z)*(1.0 - before/7.0)],
                      velocity: [(center[0] - x)/7.0, SPEED + 9.81*before, (center[2] - z)/7.0] });
        let finale = time > until - 11.0;
        time += every*between(0.5, 1.5)*(finale ? 0.3 : 1.0);
    }
    return pieces;
}

Fragments.prototype.restart = function()
{
    this.time = Math.min(0.0, this.pieces.length ? this.pieces[0].start : 0.0);
    this.next = 0;      // the first piece which has not set off yet
    this.flying = [];   // those which have not gone out yet
}

Fragments.prototype.dispose = function()
{
    this.tiles.dispose();
    [this.paths, this.lists].forEach(texture => texture && texture.dispose());
    this.paths = this.lists = null;
}

/** One of the pieces at the moment when it sets off: its position, velocity, and how strongly it is burning */
Fragments.launch = function(piece) { return { piece: piece, p: piece.position.slice(), v: piece.velocity.slice(), strength: 1.0, from: null }; }

/** Move it a little further, given its age at the end of that. It falls, is slowed down by the air, and may bounce when it reaches the ground */
Fragments.move = function(body, dt, age, bounces)
{
    const GRAVITY = 9.81;
    let { piece, p, v } = body;
    let slower = 1.0/(1.0 + dt*piece.drag*Math.hypot(v[0], v[1], v[2]));
    v[0] *= slower;
    v[1] = v[1]*slower - dt*GRAVITY;
    v[2] *= slower;
    for (let a=0; a<3; ++a) p[a] += dt*v[a];
    let t = age/piece.life;
    body.strength = (t < 1.0) ? 1.0 - t*t : 0.0;
    if (p[1] >= 0.0) return;
    p[1] = 0.0;
    v[1] = (v[1] < -2.0) ? -0.35*v[1] : 0.0; // (unless it is too slow for that)
    v[0] *= 0.55;
    v[2] *= 0.55;
    if (!bounces) body.strength = 0.0;
}

/** Work out where they are at a given time, and how strongly each is burning */
Fragments.prototype.advance = function(time)
{
    if (time < this.time - 1.0e-9) this.restart();
    while (this.time < time - 1.0e-9)
    {
        let dt = Math.min(Fragments.STEP, time - this.time);
        this.time += dt;
        while (this.next < this.pieces.length && this.pieces[this.next].start <= this.time)
        {
            this.flying.push(Fragments.launch(this.pieces[this.next++]));
        }
        for (const body of this.flying) Fragments.move(body, dt, this.time - body.piece.start, this.settings.bounces);
    }
}

/**
* Find out where they go during a timestep.
* @param {object} parameters - those of the scene
* @returns whether any of them are burning
*/
Fragments.prototype.follow = function(time, dt, parameters={})
{
    time -= parameters[this.settings.after] || 0.0;
    if (time + dt <= 0.0) return false;
    this.advance(time);
    this.flying = this.flying.filter(body => body.strength > 0.0);
    for (const body of this.flying) body.from = [...body.p, body.strength];
    this.advance(time + dt);
    this.moves = this.flying.map(({ piece, p, strength, from }) => ({ piece: piece, from: from || [...piece.position, 1.0], to: [...p, strength] }));
    if (!this.moves.length) return false;

    let count = this.moves.length;
    let data = new Float32Array(4*4*count);
    this.moves.forEach(({ piece, from, to }, n) => {
        data.set(from, 4*n);
        data.set(to, 4*(count + n));
        data[4*(2*count + n)] = piece.width;
        data.set(piece.gives, 4*(3*count + n));
    });
    if (this.paths) this.paths.dispose();
    this.paths = new GLU.Texture([count, 4], 'rgba16f', { data: data });
    return true;
}

/** Find the bricks which they pass through, and which of them each of these is affected by (as a map from the index of the brick). The domain is the one at the end of the step */
Fragments.prototype.bricks = function(domain, grid)
{
    let size = BrickGrid.BRICK/grid.scale; // (in voxels of the coarse grid)
    let center = [0, 1, 2].map(a => (a == 1) ? domain.boundsMin[1] : 0.5*(domain.boundsMin[a] + domain.boundsMax[a]));
    this.found = new Map();
    this.moves.forEach(({ piece, from, to }, n) => {
        let [x, y, z] = [0, 1, 2].map(a => {
            let lo = Math.min(from[a], to[a]) - 1.5*piece.width, hi = Math.max(from[a], to[a]) + 1.5*piece.width;
            return [Math.max(0, Math.floor((domain.voxels(center[a] + lo, a) - 0.75)/size)), Math.min(grid.size[a] - 1, Math.floor((domain.voxels(center[a] + hi, a) + 0.75)/size))];
        });
        for (let k=z[0]; k<=z[1]; ++k)
            for (let j=y[0]; j<=y[1]; ++j)
                for (let i=x[0]; i<=x[1]; ++i)
                {
                    let brick = i + grid.size[0]*(j + grid.size[1]*k);
                    if (this.found.has(brick)) this.found.get(brick).push(n); else this.found.set(brick, [n]);
                }
    });
    return this.found.keys();
}

/** Leave the trails, in the next state of the sparse grid (see BrickGrid.advect). This is a generator, like the rest of the solver */
Fragments.prototype.burn = function*(solver)
{
    // Each tile comes with the number of a row in a table, which lists the pieces which could affect it
    let grid = solver.bricks;
    let [nx, ny] = grid.size;
    let lists = [];
    let rows = grid.listTiles(grid.next).map(row => row.flatMap(({ tile, brick, level }) => {
        let members = new Set();
        for (let n=0; n<(1 << 3*level); ++n)
        {
            let [i, j, k] = brick.map((x, a) => (x << level) + ((n >> a) & 1));
            for (const piece of this.found.get(i + nx*(j + ny*k)) || []) members.add(piece);
        }
        if (!members.size || lists.length > 8000) return []; // (the number of the row has to fit into 16 bits, along with the level)
        lists.push([...members].slice(0, Fragments.MOST));
        return [{ tile: tile, brick: brick, level: level + 4*(lists.length - 1) }];
    }));
    if (!lists.length) return;
    this.tiles.set(rows);
    let data = new Float32Array(Fragments.MOST*lists.length).fill(-1.0);
    lists.forEach((list, n) => data.set(list, Fragments.MOST*n));
    if (this.lists) this.lists.dispose();
    this.lists = new GLU.Texture([Fragments.MOST/4, lists.length], 'rgba16f', { data: data });
    yield* solver.runTiles('fragments', this.tiles, grid.pools[2], { uScale: grid.scale, paths_sampler: this.paths, lists_sampler: this.lists });
}
