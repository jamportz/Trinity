
/**
* Solves the compressible gas dynamics of an explosion, i.e. its shock wave.
*
* The main solver assumes that the gas moves much more slowly than sound, in which case its pressure adjusts instantly everywhere.
* That is a good description of a rising cloud, but not of the first moments of an explosion, where a shock wave races
* ahead of the hot gas. So this solves the full Euler equations for that stage, conserving mass, momentum and energy,
* until the pressure has evened out enough for the main solver to take over. The shock, its reflection from the ground (forming
* a Mach stem) and from any solid obstacles in the scene, and the rarefaction which follows it, all emerge from the solution.
*
* The cost is that a sound wave can not be allowed to cross a voxel in less than one substep, so many substeps are
* needed per frame. But each is cheap, since everything is local.
*
* @constructor
* @param {number[]} N - resolution of the grid
*/
var Blast = function(N)
{
    this.N = N;
    this.textures = [];
    this.current = 0;
}

/** Returns whether there was enough memory */
Blast.prototype.allocate = function()
{
    let N = this.N;
    let ok = GLU.tryAllocate(() => {
        this.textures = [0, 1, 2, 3].map(() => new GLU.Texture3D(N, 'rgba32f'));
        return this.textures;
    });
    if (!ok) { this.textures = []; return false; }
    this.speed = new GLU.RenderTarget([new GLU.Texture([N[0], N[1]], 'rgba32f')]);
    return true;
}

Blast.prototype.dispose = function()
{
    this.textures.forEach(t => t.dispose());
    if (this.speed) this.speed.dispose();
    this.textures = [];
}

Blast.prototype.bytes = function()
{
    return this.textures.reduce((sum, t) => sum + t.bytes(), 0);
}

/** The textures holding the current state */
Blast.prototype.getState = function()    { return this.textures.slice(2*this.current, 2*this.current + 2); }
Blast.prototype.getUniforms = function() { let s = this.getState(); return { U0_sampler: s[0], U1_sampler: s[1] }; }

/** The textures which the next state will be written to */
Blast.prototype.spare = function()       { return this.textures.slice(2 - 2*this.current, 4 - 2*this.current); }

/** Run a kernel which updates the state (a generator, see GLU.Pacer) */
Blast.prototype.update = function*(solver, name, uniforms)
{
    yield* solver.run(name, this.spare(), Object.assign(this.getUniforms(), uniforms));
    this.current = 1 - this.current;
}

/** Read back the highest wave speed. This also finds the shock front along the ground: its distance from the center, and the pressure there */
Blast.prototype.measureSpeed = function*(solver)
{
    yield* solver.run('blast-speed', this.speed, this.getUniforms());
    let width = this.speed.size[0];
    let data = this.speed.read(new Float32Array(4*width*this.speed.size[1]));
    let speed = 0.0;
    for (let i=0; i<data.length; i+=4) speed = Math.max(speed, data[i]);

    let pressure = i => data[4*i + 1]; // (in the lowest layer)
    let highest = 0.0, front = 0, peak = 0.0;
    for (let i=0; i<width; ++i) highest = Math.max(highest, pressure(i));
    for (let i=0; i<width/2; ++i)
    {
        let p = Math.max(pressure(i), pressure(width - 1 - i));
        if (!front && p > 0.4*highest) front = width/2 - i;
        if (front && width/2 - i > front - 5) peak = Math.max(peak, p);
    }
    this.front = { radius: front*solver.domain.dL, pressure: peak, left: front > 0.94*width/2 };
    return speed;
}

/**
* Advance the gas by a timestep, in as many substeps as necessary.
* @param {Solver} solver
* @param {number} time - at the start of the step
* @param {number} dt
*/
Blast.prototype.step = function*(solver, time, dt)
{
    let speed = yield* this.measureSpeed(solver);
    let h = solver.domainAt(time).dL;
    let substeps = Math.max(1, Math.ceil(dt*speed/(0.75*h)));
    if (!(substeps < 2000)) { console.warn('[Trinity] the blast solution became unstable'); substeps = 1; }
    this.substeps = substeps;
    let sub = dt/substeps;
    for (let n=0; n<substeps; ++n)
    {
        let h0 = solver.domainAt(time + n*sub).dL;
        let h1 = solver.domainAt(time + (n + 1)*sub).dL;
        // One sweep along each axis, in alternating order so that the splitting error cancels
        for (const axis of ((solver.frame + n) % 2) ? ['z', 'y', 'x'] : ['x', 'y', 'z'])
            yield* this.update(solver, 'blast-sweep-' + axis, { uDt: sub, uH: h0, uHnew: h1, uAnchor: solver.domain.anchor, aperture_sampler: solver.aperture });
    }
}
