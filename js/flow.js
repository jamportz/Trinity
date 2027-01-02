
/**
* Refines the flow near the surface of the smoke.
*
* That is where its billows are made, as light gas rises past heavy gas. Everywhere else, the coarse grid is good enough. So the flow is also solved for at twice the
* resolution, in blocks of 8^3 voxels of the coarse grid, as many of the most important ones as there is memory for. They are stored in the same way as the
* bricks of the smoke (see js/bricks.js), and chosen according to how important the smoke in them is.
*
* During each timestep:
*
*   - the velocity in these blocks is advected with itself, and the buoyancy of each of the fine voxels is added (shaders/flow-advect.glsl and flow-correct.glsl)
*   - its average replaces the velocity on the coarse grid (flow-restrict.glsl), so that the two grids never drift apart
*   - the pressure on the coarse grid then takes care of the divergence of the flow at the scale of its voxels. That leaves some between neighboring
*     fine voxels, which is removed by a few iterations in the blocks alone (flow-detail.glsl, flow-pressure.glsl and flow-project.glsl)
*   - the smoke in the blocks moves with the refined flow
*
* This is a simple form of adaptive mesh refinement, with two levels. It is related to:
*   "Simulating Water and Smoke with an Octree Data Structure", Losasso, Gibou & Fedkiw (2004)
*   "A Novel Algorithm for Incompressible Flow Using Only a Coarse Grid Projection", Lentine, Zheng & Fedkiw (2010)
*
* @constructor
* @param {number[]} N      - resolution of the coarse grid
* @param {BrickGrid} smoke - the sparse grid of the smoke, whose spare pools are also used here
* @param {number} bytes    - amount of memory available
* @param {number[]} openLo - which sides of the domain are open (see Multigrid). The flow is not refined next to them, where gas comes and goes
* @param {number[]} openHi
*/
var FineFlow = function(N, smoke, bytes, openLo, openHi)
{
    this.smoke = smoke;
    this.grid = new BrickGrid(N, 2, bytes, { pools: 4, within: smoke.tiles });

    // Which block is each of the bricks in?
    let size = this.grid.size, ratio = smoke.scale/2;
    this.block = Uint32Array.from({length: smoke.count}, (_, n) => {
        let [i, j, k] = smoke.position(n).map(x => Math.floor(x/ratio));
        return i + size[0]*(j + size[1]*k);
    });
    this.allowed = Uint8Array.from({length: this.grid.count}, (_, n) => this.grid.position(n).every((x, a) => x >= openLo[a] && x < size[a] - openHi[a]) ? 1 : 0);
}

FineFlow.prototype.allocate = function() { return this.grid.allocate(); }
FineFlow.prototype.dispose = function() { this.grid.dispose(); }
FineFlow.prototype.bytes = function() { return this.grid.bytes(); }

/** Forget everything */
FineFlow.prototype.clear = function() { this.grid.clear(); this.smoke.codes = null; }

/** Choose the blocks to refine during the next step */
FineFlow.prototype.choose = function()
{
    let { grid, smoke, block } = this;
    let codes = new Uint8Array(grid.count);
    if (smoke.codes)
        for (let n=0; n<smoke.count; ++n)
            if (smoke.codes[n] > codes[block[n]]) codes[block[n]] = smoke.codes[n];
    for (let n=0; n<grid.count; ++n)
        codes[n] = (codes[n] < FineFlow.LEAST || !this.allowed[n]) ? 0 : Math.min(255, codes[n] + (grid.has[n] ? 8 : 0));
    grid.assign(codes);
}

FineFlow.WEIGHTS = Multigrid.chebyshev(8, 0.08, 2.0); // for each sweep
FineFlow.LEAST = 20; // ignore anything less important than this (see shaders/sim-importance.glsl)

/** Is the flow refined in the block which contains a tile of the smoke, given in the form in which they are listed? (see BrickGrid.listTiles) */
FineFlow.prototype.covers = function({ brick, level })
{
    let [nx, ny] = this.smoke.size;
    let [i, j, k] = brick.map(x => x << level);
    return !!this.grid.next[4*this.block[i + nx*(j + ny*k)] + 3];
}

/** At the start of a step: choose the blocks, find out how the gas in them moves, and begin to advect it (a generator, see GLU.Pacer) */
FineFlow.prototype.begin = function*(solver)
{
    this.choose();
    let { grid } = this;
    let [detail, back, forward] = grid.pools;
    yield* solver.runTiles('flow-trace', grid.selected, [back, forward], {
        V_sampler: solver.V[0], uDLold: solver.domain.dL, flow_sampler: detail, flow_table_sampler: grid.tables[0] });
    yield* solver.runTiles('flow-advect', grid.selected, this.smoke.pools[1], { flow_sampler: detail, flow_table_sampler: grid.tables[0], back_sampler: back });
}

/** Once the forces on the coarse grid are known, finish the step, and replace the velocity of the coarse grid by the average of the result: this is given in V[1], and ends up
*   in V[2]. Neither includes the pressure yet.
*   @param {number} scalars  - index of the updated scalar fields on the coarse grid
*   @param {number} kept     - fraction of the momentum which is left after drag */
FineFlow.prototype.step = function*(solver, scalars, kept)
{
    let { grid, smoke } = this;
    let [detail, back, forward] = grid.pools;
    let [, first, second] = smoke.pools; // (these are free at this point)
    yield* solver.runTiles('flow-correct', grid.selected, second, Object.assign(smoke.getUniforms(), {
        flow_sampler: detail, flow_table_sampler: grid.tables[0], flow1_sampler: first, flow1_table_sampler: grid.tables[1], back_sampler: back, forward_sampler: forward,
        V_sampler: solver.advected, V1_sampler: solver.V[1], V2_sampler: solver.V[2], impulse_sampler: solver.impulse, T_sampler: solver.T[0], T2_sampler: solver.T[scalars],
        uMomentumKept: kept }));
    yield* solver.run('flow-restrict', [solver.V[2]], { V_sampler: solver.V[1], flow_sampler: second, flow_table_sampler: grid.tables[1] });

    // What is left is the new detail, once it has no divergence
    yield* solver.runTiles('flow-detail', grid.selected, first, Object.assign(smoke.getUniforms(), {
        flow_sampler: second, back_sampler: back, V_sampler: solver.V[2], T_sampler: solver.T[0] }));
    let table = { flow_table_sampler: grid.tables[1] };
    let [now, next] = [grid.pools[3], detail]; // (the detail at the start of the step is not needed any more)
    yield* solver.runTiles('flow-divergence', grid.selected, now, Object.assign({ flow_sampler: first, uOmega: FineFlow.WEIGHTS[0] }, table));
    for (const omega of FineFlow.WEIGHTS.slice(1))
    {
        yield* solver.runTiles('flow-relax', grid.selected, next, Object.assign({ flow_sampler: now, uOmega: omega }, table));
        [now, next] = [next, now];
    }
    yield* solver.runTiles('flow-project', grid.selected, next, Object.assign({ flow_sampler: first, pressure_sampler: now }, table));
    if (next != detail) [grid.pools[0], grid.pools[3]] = [grid.pools[3], grid.pools[0]];
    if (GLU.releaseTiles) [first, second].forEach(pool => GLU.releaseTiles(pool, grid.selected));
}

/** What the smoke needs in order to follow the refined flow (see shaders/flow-smoke.glsl) */
FineFlow.prototype.getUniforms = function()
{
    return { flow_table_sampler: this.grid.tables[1], flow_back_sampler: this.grid.pools[1], flow_forward_sampler: this.grid.pools[2] };
}

/** Make the updated state the current one */
FineFlow.prototype.commit = function() { this.grid.swapTables(); }
