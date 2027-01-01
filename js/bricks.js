
/**
* A sparse grid, which stores a field at a multiple of the resolution of the flow, but only where there is something to see.
*
* The cloud from an explosion typically fills less than a tenth of the box around it, so this makes resolutions possible which
* could never fit in GPU memory otherwise. For example, with the flow solved on a grid of 256^3, and the smoke
* stored at 4 times that, the effective resolution is 1024^3, i.e. over a billion voxels.
*
* As in OpenVDB, the fine grid is divided into bricks (here of 16^3 voxels). Those in use are stored as tiles within a 3D "pool"
* texture, and a small table texture records which tile holds each brick. Before each step, the GPU works out how visible the gas
* in each brick is, then the CPU assigns tiles to the most important ones, for as long as the pool lasts. So running out of
* space reduces the amount of detail in the least important places, rather than failing. In particular a fireball is opaque,
* so the memory goes to its outer layers first, and then to whatever is hidden inside.
*
* See shaders/bricks.glsl for how this is accessed.
*
* @constructor
* @param {number[]} N  - resolution of the coarse grid
* @param {number} scale - resolution of the fine grid relative to it (2, 4 or 8)
* @param {number} bytes - amount of memory available for the pools
*/
var BrickGrid = function(N, scale, bytes)
{
    this.N = N;
    this.scale = scale;
    this.size = N.map(n => Math.ceil(n*scale/BrickGrid.BRICK)); // in bricks
    this.count = this.size[0]*this.size[1]*this.size[2];

    // Choose the dimensions of the pools, in tiles
    const fields = 3;
    let tileBytes = Math.pow(BrickGrid.TILE, 3)*8;
    let capacity = Math.max(8, Math.min(this.count, Math.floor(bytes/(fields*tileBytes)), Math.floor(GLU.maxTextureBytes/tileBytes)));
    let limit = Math.min(255, Math.floor(GLU.max3D/BrickGrid.TILE));
    let a = Math.min(limit, Math.ceil(Math.cbrt(capacity)));
    let b = Math.min(limit, Math.ceil(Math.sqrt(capacity/a)));
    let c = Math.min(limit, Math.max(1, Math.floor(capacity/(a*b))));
    this.tiles = [a, b, c];
    this.capacity = a*b*c;
    this.pools = [];
    this.tables = [];
    this.columns = Math.ceil(Math.sqrt(this.size[2]));
}

BrickGrid.BRICK = 16;
BrickGrid.TILE = 18;

/** Returns whether there was enough memory */
BrickGrid.prototype.allocate = function()
{
    let texels = this.tiles.map(n => n*BrickGrid.TILE);
    let ok = GLU.tryAllocate(() => {
        this.pools = [0, 1, 2].map(() => new GLU.Texture3D(texels, 'rgba16f', {linear: true, tiled: true}));
        return this.pools;
    });
    if (!ok)
    {
        this.pools = [];
        return false;
    }
    this.tables = [0, 1].map(() => new GLU.Texture3D(this.size, 'rgba8ui'));
    this.current = new Uint8Array(4*this.count);    // copies of the contents of the two tables
    this.next = new Uint8Array(4*this.count);
    let rows = Math.ceil(this.size[2]/this.columns);
    this.importance = new GLU.RenderTarget([new GLU.Texture([this.size[0]*this.columns, this.size[1]*rows], 'rgba8')]);
    this.readback = new Uint8Array(4*this.size[0]*this.columns*this.size[1]*rows);

    this.selected = new GLU.TileList(); // the tiles to update when running a kernel
    this.clear();
    return true;
}

BrickGrid.prototype.dispose = function()
{
    this.pools.concat(this.tables).forEach(t => t.dispose());
    if (this.importance) this.importance.dispose();
    if (this.selected) this.selected.dispose();
    this.pools = [];
    this.tables = [];
}

BrickGrid.prototype.bytes = function()
{
    return this.pools.concat(this.tables).reduce((sum, t) => sum + t.bytes(), 0);
}

/** Empty the grid */
BrickGrid.prototype.clear = function()
{
    this.tileOf = new Int32Array(this.count).fill(-1);  // tile holding each brick
    this.free = [];                                     // unused tiles, such that the next one to use is last
    for (let n=this.capacity-1; n>=0; --n) this.free.push(n);
    this.stored = 0;                                    // number of bricks stored
    this.wanted = 0;                                    // number which should be
    this.current.fill(0);
    this.next.fill(0);
    this.tables.forEach(t => t.upload(this.next));
}

/** Uniforms giving access to the current state of the grid */
BrickGrid.prototype.getUniforms = function()
{
    return { uScale: this.scale, pool_sampler: this.pools[0], table_sampler: this.tables[0] };
}

/** Decide which bricks to store from now on, given the image written by shaders/sim-importance.glsl */
BrickGrid.prototype.update = function()
{
    let w = this.importance.size[0];
    this.importance.read(this.readback);
    let [nx, ny, nz] = this.size;
    let codes = new Uint8Array(this.count);
    let depth = new Float32Array(this.count);
    for (let k=0, n=0; k<nz; ++k)
        for (let j=0; j<ny; ++j)
            for (let i=0; i<nx; ++i, ++n)
            {
                let p = 4*((Math.floor(k/this.columns)*ny + j)*w + (k % this.columns)*nx + i);
                codes[n] = this.readback[p];
                depth[n] = -4.0*Math.log(1.0 - Math.min(this.readback[p + 1], 254.5)/255.0);
            }

    // How much gas covers each brick, as seen from outside? This is the least optical depth along any path to it, which
    // sweeping back and forth through the grid finds to a good approximation. (Nothing can be seen through the floor)
    let cover = new Float32Array(this.count).fill(1.0e6);
    let visit = (n, i, j, k, s) => {
        let x = (s > 0) ? (i > 0) : (i < nx-1), y = (s > 0) ? (j > 0) : (j < ny-1), z = (s > 0) ? (k > 0) : (k < nz-1);
        let a = x ? cover[n - s] + depth[n - s] : 0.0;
        let b = y ? cover[n - s*nx] + depth[n - s*nx] : ((s > 0) ? 1.0e6 : 0.0);
        let c = z ? cover[n - s*nx*ny] + depth[n - s*nx*ny] : 0.0;
        cover[n] = Math.min(cover[n], a, b, c);
    };
    for (let pass=0; pass<2; ++pass)
    {
        for (let k=0, n=0; k<nz; ++k) for (let j=0; j<ny; ++j) for (let i=0; i<nx; ++i, ++n) visit(n, i, j, k, 1);
        for (let k=nz-1, n=this.count-1; k>=0; --k) for (let j=ny-1; j>=0; --j) for (let i=nx-1; i>=0; --i, --n) visit(n, i, j, k, -1);
    }

    // The importance falls by half (i.e. by 8, see sim-importance.glsl) for each 0.69 of optical depth in the way.
    // Those already stored are preferred slightly, to avoid throwing away their detail and storing them again soon after.
    for (let n=0; n<this.count; ++n)
        if (codes[n] > 1) codes[n] = Math.min(255, Math.max(2, codes[n] + (this.tileOf[n] >= 0 ? 8 : 0) - 11.5*cover[n]));
    this.assign(codes);
}

/** Choose which bricks to store, given the importance of each: 0 to drop it, 1 to keep it only if already stored, or anything from 2 to
*   255 to store it. This updates tables[1], while tables[0] still describes the previous state. */
BrickGrid.prototype.assign = function(codes)
{
    let [nx, ny, nz] = this.size;
    let tileOf = this.tileOf;

    // Find the lowest importance for which there is room
    let histogram = new Uint32Array(256);
    for (let n=0; n<this.count; ++n)
    {
        if (codes[n] == 1 && tileOf[n] < 0) codes[n] = 0;
        histogram[codes[n]]++;
    }
    this.wanted = this.count - histogram[0];
    let cutoff = 255;
    let room = this.capacity;
    while (cutoff > 0 && histogram[cutoff] <= room) room -= histogram[cutoff--];
    cutoff++; // store those with at least this importance, and as many as possible of the next below
    let partial = room;

    // Release the tiles of the others
    let next = cutoff - 1;
    let keep = new Uint8Array(this.count);
    for (let n=0; n<this.count; ++n)
    {
        if (codes[n] >= cutoff) keep[n] = 1;
        else if (next > 0 && codes[n] == next && tileOf[n] >= 0 && partial > 0) { keep[n] = 1; partial--; }
    }
    if (next > 0)
        for (let n=0; n<this.count && partial > 0; ++n)
            if (!keep[n] && codes[n] == next) { keep[n] = 1; partial--; }
    for (let n=0; n<this.count; ++n)
        if (!keep[n] && tileOf[n] >= 0) { this.free.push(tileOf[n]); tileOf[n] = -1; }

    // Assign tiles to the new ones
    let [ax, ay] = this.tiles;
    this.stored = 0;
    for (let n=0; n<this.count; ++n)
    {
        if (!keep[n]) { this.next[4*n + 3] = 0; continue; }
        if (tileOf[n] < 0) tileOf[n] = this.free.pop();
        let t = tileOf[n];
        this.next[4*n + 0] = t % ax;
        this.next[4*n + 1] = Math.floor(t/ax) % ay;
        this.next[4*n + 2] = Math.floor(t/(ax*ay));
        this.next[4*n + 3] = 1;
        this.stored++;
    }
    this.tables[1].upload(this.next);
    this.selected.set(this.listTiles(this.next));
}

/** Advect the contents, by running the two stages of this in turn (a generator, see GLU.Pacer). This reads the current state (the first
*   pool and table), and writes the next one to pools[2] in the tiles given by tables[1]. */
BrickGrid.prototype.advect = function*(first, second, uniforms)
{
    yield* first.jobs(this.selected, this.pools[1], uniforms);
    yield* second.jobs(this.selected, this.pools[2], Object.assign({ pool1_sampler: this.pools[1], table1_sampler: this.tables[1] }, uniforms));
}

/** The tiles in each horizontal row of the pool, and which brick each of them holds, given the contents of a table */
BrickGrid.prototype.listTiles = function(table)
{
    let [nx, ny, nz] = this.size;
    let rows = Array.from({length: this.tiles[2]}, () => []);
    for (let n=0; n<this.count; ++n)
        if (table[4*n + 3])
            rows[table[4*n + 2]].push({ tile: [table[4*n], table[4*n + 1], table[4*n + 2]], brick: [n % nx, Math.floor(n/nx) % ny, Math.floor(n/(nx*ny))] });
    return rows;
}

/** Make the updated state (pools[2] and tables[1]) the current one */
BrickGrid.prototype.swap = function()
{
    this.pools.reverse();
    this.tables.reverse();
    [this.current, this.next] = [this.next, this.current];
}
