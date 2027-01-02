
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
* needed per frame. So this can use a coarser grid than the main solver, over the same domain. Halving its resolution makes this stage 16 times quicker.
*
* @constructor
* @param {number[]} N   - resolution of the main solver
* @param {number} scale - by how much its voxels are smaller than those used here
*/
var Blast = function(N, scale=1)
{
    this.scale = scale;
    this.N = N.map(n => n/scale);
    this.textures = [];
    this.fields = [];
    this.current = 0;
}

Blast.CFL = 0.75; // the furthest that a sound wave is allowed to travel in one substep, in voxels

/** Returns whether there was enough memory */
Blast.prototype.allocate = function()
{
    let N = this.N;
    let ok = GLU.tryAllocate(() => {
        this.textures = [0, 1, 2, 3].map(() => new GLU.Texture3D(N, 'rgba32f'));
        this.fields = [0, 1].map(() => new GLU.Texture3D(N, 'rgba16f', {linear: true}));
        return this.textures.concat(this.fields);
    });
    if (!ok) { this.textures = []; this.fields = []; return false; }
    this.requested = false;
    this.front = null;
    this.speed = new GLU.RenderTarget([new GLU.Texture([N[0], N[1]], 'rgba32f')]);
    return true;
}

Blast.prototype.dispose = function()
{
    this.textures.concat(this.fields).forEach(t => t.dispose());
    if (this.speed) this.speed.dispose();
    this.textures = [];
    this.fields = [];
}

Blast.prototype.bytes = function()
{
    return this.textures.concat(this.fields).reduce((sum, t) => sum + t.bytes(), 0);
}

Blast.BYTES = 80; // the same, per voxel

/** The uniforms which describe the grid, where they are different from those of the main solver */
Blast.prototype.gridUniforms = function(solver) { return { uN: this.N, uDL: this.scale*solver.uniforms_grid.uDL }; }

/** The textures holding the current state */
Blast.prototype.getState = function()    { return this.textures.slice(2*this.current, 2*this.current + 2); }
Blast.prototype.getUniforms = function() { let s = this.getState(); return { U0_sampler: s[0], U1_sampler: s[1], uBlastN: this.N }; }

/** The textures which the next state will be written to */
Blast.prototype.spare = function()       { return this.textures.slice(2 - 2*this.current, 4 - 2*this.current); }

/** Run a kernel which updates the state (a generator, see GLU.Pacer) */
Blast.prototype.update = function*(solver, name, uniforms)
{
    yield* solver.run(name, this.spare(), Object.assign(this.getUniforms(), this.gridUniforms(solver), uniforms));
    this.current = 1 - this.current;
}

/** Work out the velocity and the scalar fields which the main solver needs, given the textures to put them in */
Blast.prototype.toFields = function*(solver, V, T, removeSound)
{
    yield* solver.run('blast-fields', this.fields, Object.assign(this.getUniforms(), this.gridUniforms(solver), { uRemoveSound: removeSound }));
    yield* solver.run('blast-upsample', [V, T], { blast_velocity_sampler: this.fields[0], blast_scalars_sampler: this.fields[1] });
    solver.release(...this.fields);
}

/** Ask for the highest speed at which anything can travel, which the next step needs. Doing this early means that it does not have to wait for it */
Blast.prototype.requestSpeed = function*(solver)
{
    yield* solver.kernels['blast-speed'].request(this.speed, Object.assign({}, solver.uniforms_grid, this.getUniforms(), this.gridUniforms(solver)));
    this.requested = true;
}

/** Find that speed. This also finds the shock front along the ground: its distance from the center, and the pressure there */
Blast.prototype.measureSpeed = function*(solver)
{
    if (!this.requested) yield* this.requestSpeed(solver);
    this.requested = false;
    let width = this.speed.size[0];
    let data = yield* this.speed.receive(new Float32Array(4*width*this.speed.size[1]));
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
    let domain = solver.domain;
    this.front = { radius: domain.position(this.scale*(width/2 + front), 0) - domain.position(this.scale*width/2, 0), pressure: peak, left: front > 0.94*width/2 };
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
    let speed = this.fastest;
    let size = t => this.scale*solver.domainAt(t).dL; // (of the voxels)
    let h = size(time);
    let substeps = Math.max(1, Math.ceil(0.9999*dt*speed/(Blast.CFL*h)));
    if (!(substeps < 2000)) { console.warn('[Trinity] the blast solution became unstable'); substeps = 1; }
    this.substeps = substeps;
    let sub = dt/substeps;
    let overpressure = this.front ? this.front.pressure/solver.settings.air_pressure : 100.0;
    let strong = Math.min(1.0, Math.max(0.0, (overpressure - 8.0)/16.0));
    for (let n=0; n<substeps; ++n)
    {
        let h0 = size(time + n*sub), h1 = size(time + (n + 1)*sub);
        // One sweep along each axis, in alternating order so that the splitting error cancels
        for (const axis of ((solver.frame + n) % 2) ? ['z', 'y', 'x'] : ['x', 'y', 'z'])
            yield* this.update(solver, 'blast-sweep-' + axis, { uDt: sub, uH: h0, uHnew: h1, uStrong: strong, aperture_sampler: solver.aperture });
    }
}
