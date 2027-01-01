
/**
* Geometric multigrid solver for the variable coefficient Poisson equation satisfied by the pressure.
*
* Making the flow incompressible is a global problem: pushing on the fluid in one place moves it everywhere at once.
* Plain Jacobi iteration only passes information between neighboring voxels, so on an N^3 grid it needs on the order of
* N^2 iterations before large scale motions come out right. Multigrid relaxes the error on a hierarchy of successively
* coarser grids instead, so that each "V-cycle" reduces the error at all scales by a similar factor (roughly 5-10x),
* for about the cost of 8 Jacobi iterations.
*
* @constructor
* @param {number[]} N      - resolution of the finest level
* @param {number[]} openLo - per axis: 1 if the lower side of the domain is open (p = 0), 0 if it is a solid wall
* @param {number[]} openHi - same for the upper sides
*/
var Multigrid = function(N, openLo, openHi)
{
    this.levels = [];
    let n = N.slice();
    let m = [1, 1, 1]; // size of the voxels of this level, in units of the finest voxels
    while (true)
    {
        let level = { N: n.slice(), m: m.slice(), current: 0 };
        level.P = [new GLU.Texture3D(n, 'r32f'), new GLU.Texture3D(n, 'r32f')]; // solution
        level.R = new GLU.Texture3D(n, 'r32f');                                 // right hand side
        level.C = new GLU.Texture3D(n, 'rgba16f');                              // face coefficients
        this.levels.push(level);
        if (Math.max(n[0], n[1], n[2]) <= 4) break;
        level.ratio = n.map(x => (x > 1) ? 2 : 1);
        m = m.map((x, a) => x*level.ratio[a]);
        n = n.map(x => Math.ceil(x/2));
    }

    this.setOpen(openLo, openHi);
    this.sweeps = 0;
    this.setSweeps(2);
}

/** Change which sides of the domain are open (see above) */
Multigrid.prototype.setOpen = function(openLo, openHi)
{
    this.openLo = openLo;
    this.openHi = openHi;
    this.sealed = !openLo.concat(openHi).includes(1);
    for (const level of this.levels) level.uniforms = this.geometryUniforms(level);
}

/** Compile the kernels (which contain no user code, so this is only done once) */
Multigrid.compile = function()
{
    if (Multigrid.kernels) return true;
    let kernels = {};
    for (const name of ['coarsen', 'smooth', 'restrict', 'prolong'])
    {
        let source = (name=='coarsen') ? Shaders['mg-coarsen'] : Shaders['mg-common'] + Shaders['mg-' + name];
        kernels[name] = new GLU.Kernel('mg-' + name, source, (name=='coarsen') ? {} : { precise: 1 });
        if (!kernels[name].ok) return false;
    }
    Multigrid.kernels = kernels;
    return true;
}

Multigrid.prototype.dispose = function()
{
    for (const level of this.levels)
        [level.P[0], level.P[1], level.R, level.C].forEach(t => t.dispose());
}

Multigrid.prototype.bytes = function()
{
    let total = 0;
    for (const level of this.levels)
        [level.P[0], level.P[1], level.R, level.C].forEach(t => { total += t.bytes(); });
    return total;
}

Multigrid.prototype.geometryUniforms = function(level)
{
    // On open sides the pressure is fixed to zero at the center of the outermost layer of the finest voxels. Seen from a
    // coarser level, this plane is only (m-1)/2 away from the center of the outermost voxel (of size m).
    let m = level.m;
    let side = (open) => open.map((o, a) => (o && m[a]>1) ? 2.0/(m[a]*(m[a]-1)) : 0.0);
    let mirror = (open) => open.map((o, a) => !o ? 1.0 : ((m[a]>1) ? -(m[a]+1)/(m[a]-1) : 0.0));
    return {
        uN:         level.N,
        uWeight:    m.map(x => 1.0/(x*x)),
        uWeightLo:  side(this.openLo),
        uWeightHi:  side(this.openHi),
        uOutsideLo: this.openLo.map((o, a) => (o && m[a]==1) ? 1 : 0),
        uOutsideHi: this.openHi.map((o, a) => (o && m[a]==1) ? 1 : 0),
        uLeak:      this.sealed ? 1.0e-4/(Math.max(m[0], m[1], m[2])**2) : 0.0,
        mirrorLo:   mirror(this.openLo),
        mirrorHi:   mirror(this.openHi)
    };
}

/**
* Relaxation weights such that n Jacobi sweeps damp all errors with eigenvalues in [a, b] as much as possible.
* (The eigenvalues of the Jacobi-preconditioned operator lie in [0, 2], and those of the errors
* which the next coarser level can't represent lie in [1/3, 2]).
*/
Multigrid.chebyshev = function(n, a, b)
{
    let weights = [];
    for (let k=0; k<n; ++k)
        weights.push(1.0/(0.5*(a + b) + 0.5*(b - a)*Math.cos(Math.PI*(2*k + 1)/(2*n))));
    return weights;
}

Multigrid.prototype.setSweeps = function(sweeps)
{
    if (sweeps == this.sweeps) return;
    this.sweeps = sweeps;
    this.weights = Multigrid.chebyshev(sweeps, 1.0/3.0, 2.0);
    this.bottomWeights = Multigrid.chebyshev(8, 0.05, 2.0);
}

Multigrid.prototype.getSolution = function()         { return this.levels[0].P[this.levels[0].current]; }
Multigrid.prototype.getRightHandSide = function()    { return this.levels[0].R; }
Multigrid.prototype.getCoefficients = function()     { return this.levels[0].C; }

/** The textures which are not needed any more once the solution has been used. (It is kept, as the initial guess for the next step) */
Multigrid.prototype.scratch = function()
{
    return this.levels.flatMap((level, l) => [level.P[1 - level.current], level.R, level.C].concat(l ? [level.P[level.current]] : []));
}

/** Call after changing the coefficients of the finest level, to update those of the coarser levels.
*   (This and the following are generators, see GLU.Pacer) */
Multigrid.prototype.coarsenCoefficients = function*()
{
    for (let l=0; l+1<this.levels.length; ++l)
    {
        let fine = this.levels[l];
        let coarse = this.levels[l+1];
        yield* Multigrid.kernels.coarsen.jobs([coarse.C], { C_sampler: fine.C, uFineN: fine.N, uRatio: fine.ratio });
    }
}

Multigrid.prototype.smooth = function*(level, weights, guess)
{
    for (const omega of weights)
    {
        let next = 1 - level.current;
        yield* Multigrid.kernels.smooth.jobs([level.P[next]], Object.assign({
            P_sampler: level.P[level.current], C_sampler: level.C, R_sampler: level.R,
            uOmega: omega, uGuess: guess }, level.uniforms));
        level.current = next;
        guess = 1.0;
    }
}

/**
* Run a number of V-cycles.
* @param {number} cycles
* @param {number} [guess] - scale factor applied to the previous solution to form the initial guess (0 to start from scratch)
*/
Multigrid.prototype.solve = function*(cycles, guess=1.0)
{
    let L = this.levels.length;
    for (let c=0; c<cycles; ++c)
    {
        // Down: relax, then hand over the remaining error to the next coarser level
        for (let l=0; l<L-1; ++l)
        {
            let fine = this.levels[l];
            let coarse = this.levels[l+1];
            yield* this.smooth(fine, this.weights, (l==0) ? guess : 0.0);
            yield* Multigrid.kernels.restrict.jobs([coarse.R], Object.assign({
                P_sampler: fine.P[fine.current], C_sampler: fine.C, R_sampler: fine.R, uRatio: fine.ratio }, fine.uniforms));
        }

        // On the coarsest level (at most 4 voxels across) this is close to an exact solution
        yield* this.smooth(this.levels[L-1], this.bottomWeights, (L==1) ? guess : 0.0);

        // Up: add the correction from the coarser level, then relax again
        for (let l=L-2; l>=0; --l)
        {
            let fine = this.levels[l];
            let coarse = this.levels[l+1];
            let next = 1 - fine.current;
            yield* Multigrid.kernels.prolong.jobs([fine.P[next]], Object.assign({
                P_sampler: fine.P[fine.current], C_sampler: fine.C, coarse_sampler: coarse.P[coarse.current],
                uCoarseN: coarse.N, uRatio: fine.ratio,
                uMirrorLo: coarse.uniforms.mirrorLo, uMirrorHi: coarse.uniforms.mirrorHi }, fine.uniforms));
            fine.current = next;
            yield* this.smooth(fine, this.weights, 1.0);
        }
        guess = 1.0;
    }
}
