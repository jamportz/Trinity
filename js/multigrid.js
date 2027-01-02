
/**
* Geometric multigrid solver for the variable coefficient Poisson equation satisfied by the pressure.
*
* Making the flow incompressible is a global problem: pushing on the fluid in one place moves it everywhere at once.
* Plain Jacobi iteration only passes information between neighboring voxels, so on an N^3 grid it needs on the order of
* N^2 iterations before large scale motions come out right. Multigrid relaxes the error on a hierarchy of successively
* coarser grids instead, so that each "V-cycle" reduces the error at all scales by a similar factor (roughly 5-10x),
* for about the cost of 8 Jacobi iterations.
*
* Each level usually has half the resolution of the one before. But relaxation is only effective if the voxels have about the same size along each axis, which is not
* the case near the sides of a grid whose spacing varies (see shaders/grid.glsl). So voxels which are already larger than the others are left alone, until the
* rest have caught up.
*
* @constructor
* @param {number[]} N      - resolution of the finest level
* @param {number[]} openLo - per axis: 1 if the lower side of the domain is open (p = 0), 0 if it is a solid wall
* @param {number[]} openHi - same for the upper sides
* @param {number[][]} [edges] - per axis: where the sides of the voxels are (N + 1 positions in increasing order), in units of the smallest voxels
*/
var Multigrid = function(N, openLo, openHi, edges=N.map(n => Array.from({length: n + 1}, (_, i) => i)))
{
    this.levels = [];
    let n = N.slice();
    let size = 1.0; // of the smallest voxels
    while (true)
    {
        let level = { N: n, current: 0 };
        level.P = [new GLU.Texture3D(n, 'r32f'), new GLU.Texture3D(n, 'r32f')]; // solution
        level.R = new GLU.Texture3D(n, 'r32f');                                 // right hand side
        level.C = new GLU.Texture3D(n, 'rgba16f');                              // face coefficients
        this.levels.push(level);
        if (n.every((x, a) => x - openLo[a] - openHi[a] <= 2) || this.levels.length > 16) break;

        size *= 2.0;
        let axes = edges.map((e, a) => Multigrid.combine(e, 1.5*size, openLo[a], openHi[a], a != 1));
        let coarse = axes.map(axis => axis.edges.length - 1);
        let width = Math.max(...n);
        let map = new Float32Array(4*6*width);
        axes.forEach((axis, a) => { map.set(axis.down, 4*width*a); map.set(axis.up, 4*width*(a + 3)); });
        level.map = new GLU.Texture([width, 6], 'rgba16f', { data: map });
        edges = axes.map(axis => axis.edges);
        n = coarse;
    }

    this.setOpen(openLo, openHi);
    this.sweeps = 0;
    this.setSweeps(2);
}

/**
* Decide which voxels to combine along one axis.
* @param {number[]} edges     - where their sides are
* @param {number} limit       - combine pairs which are no longer than this together
* @param {number} lo          - is this side open? Then the voxel there represents the outside, and is kept separate on all levels
* @param {number} hi          - the same for the other side
* @param {boolean} symmetric  - start from the middle, rather than from the lower side
* @returns the edges of the new voxels, and two tables with 4 numbers for each entry. For each new voxel, "down" contains the index of the first of the old
*   voxels in it and how many there are, then how far its center is from that of the first of them, and from that of the last, as a fraction of the distance between those two.
*   For each old voxel, "up" contains the index of the new voxel whose center is the last one before its own center, and how far it is on the way from there to the next.
*/
Multigrid.combine = function(edges, limit, lo, hi, symmetric)
{
    let n = edges.length - 1;
    let middle = (start, end) => 0.5*(edges[start] + edges[end]);
    let groups = [];
    let add = (from, to, step) => { // (in either direction)
        for (let i=from; i!=to; )
        {
            let pair = (i + step != to) && Math.abs(edges[i + (step > 0 ? 2 : 1)] - edges[i - (step > 0 ? 0 : 1)]) <= limit;
            groups.push(pair ? [Math.min(i, i + step), 2] : [i, 1]);
            i += pair ? 2*step : step;
        }
    };
    let first = lo, end = n - hi;
    if (symmetric && end - first > 1)
    {
        let center = Math.floor((first + end)/2);
        if ((end - first) % 2) { groups.push([center, 1]); add(center + 1, end, 1); }
        else add(center, end, 1);
        add(center - 1, first - 1, -1);
    }
    else add(first, end, 1);
    if (lo) groups.push([0, 1]);
    if (hi) groups.push([n - 1, 1]);
    groups.sort((a, b) => a[0] - b[0]);

    let centers = groups.map(([i, count]) => middle(i, i + count));
    let down = groups.flatMap(([i, count], m) => {
        let fraction = (count > 1) ? (centers[m] - middle(i, i + 1))/(middle(i + 1, i + 2) - middle(i, i + 1)) : 0.0;
        return [i, count, fraction, (count > 1) ? 1.0 - fraction : 0.0];
    });
    let up = [];
    for (let i=0, m=0; i<n; ++i)
    {
        let x = middle(i, i + 1);
        while (m + 2 < centers.length && centers[m + 1] <= x) m++;
        let t = (centers.length > 1) ? (x - centers[m])/(centers[m + 1] - centers[m]) : 0.0;
        up.push(m, Math.min(1.0, Math.max(0.0, t)), 0.0, 0.0);
    }
    return { edges: groups.map(([i]) => edges[i]).concat([edges[n]]), down: down, up: up };
}

/** Change which sides of the domain are open (see above) */
Multigrid.prototype.setOpen = function(openLo, openHi)
{
    let sealed = !openLo.concat(openHi).includes(1);
    for (const level of this.levels)
        level.uniforms = { uN: level.N, uOutsideLo: openLo, uOutsideHi: openHi, uLeak: sealed ? 1.0e-4 : 0.0 };
}

/** Start to compile the kernels (which contain no user code, so this is only done once). See GLU.Program */
Multigrid.compile = function()
{
    if (Multigrid.kernels) return;
    Multigrid.kernels = {};
    for (const name of ['coarsen', 'smooth', 'restrict', 'prolong'])
    {
        let source = (name=='coarsen') ? Shaders['mg-coarsen'] : Shaders['mg-common'] + Shaders['mg-' + name];
        Multigrid.kernels[name] = new GLU.Kernel('mg-' + name, source, (name=='coarsen') ? {} : { precise: 1 });
    }
}

Multigrid.prototype.dispose = function()
{
    for (const level of this.levels)
        [level.P[0], level.P[1], level.R, level.C].concat(level.map || []).forEach(t => t.dispose());
}

Multigrid.prototype.bytes = function()
{
    let total = 0;
    for (const level of this.levels)
        [level.P[0], level.P[1], level.R, level.C].forEach(t => { total += t.bytes(); });
    return total;
}

/**
* Relaxation weights such that n Jacobi sweeps damp all errors with eigenvalues in [a, b] as much as possible.
* (The eigenvalues of the Jacobi-preconditioned operator lie in [0, 2], and those of the errors
* which the next coarser level can't represent lie in [1/3, 2], or a bit more if the voxels are not cubes).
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
    this.weights = Multigrid.chebyshev(sweeps, 0.25, 2.0);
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
        yield* Multigrid.kernels.coarsen.jobs([coarse.C], { C_sampler: fine.C, map_sampler: fine.map });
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
                P_sampler: fine.P[fine.current], C_sampler: fine.C, R_sampler: fine.R, map_sampler: fine.map }, fine.uniforms));
        }

        // On the coarsest level (only a few voxels across) this is close to an exact solution
        yield* this.smooth(this.levels[L-1], this.bottomWeights, (L==1) ? guess : 0.0);

        // Up: add the correction from the coarser level, then relax again
        for (let l=L-2; l>=0; --l)
        {
            let fine = this.levels[l];
            let coarse = this.levels[l+1];
            let next = 1 - fine.current;
            yield* Multigrid.kernels.prolong.jobs([fine.P[next]], Object.assign({
                P_sampler: fine.P[fine.current], C_sampler: fine.C, coarse_sampler: coarse.P[coarse.current],
                uCoarseN: coarse.N, map_sampler: fine.map }, fine.uniforms));
            fine.current = next;
            yield* this.smooth(fine, this.weights, 1.0);
        }
        guess = 1.0;
    }
}
