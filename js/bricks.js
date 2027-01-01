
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
* The whole grid is written again in each step, so the tiles are also assigned from scratch: in an order which keeps bricks which are next to each
* other close together in memory, because anything else makes looking up their neighbors many times slower.
*
* See shaders/bricks.glsl for how this is accessed.
*
* @constructor
* @param {number[]} N  - resolution of the coarse grid
* @param {number} scale - resolution of the fine grid relative to it (2, 4 or 8)
* @param {number} bytes - amount of memory available for the pools
* @param {boolean} [looks] - also make room for what the gas looks like (see Renderer.tabulateLook)
*/
var BrickGrid = function(N, scale, bytes, looks=false)
{
    this.N = N;
    this.scale = scale;
    this.looks = looks;
    this.size = N.map(n => Math.ceil(n*scale/BrickGrid.BRICK)); // in bricks
    this.count = this.size[0]*this.size[1]*this.size[2];

    // Choose the dimensions of the pools, in tiles
    const fields = looks ? 4 : 3;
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
    let make = () => new GLU.Texture3D(texels, 'rgba16f', {linear: true, tiled: true});
    let ok = GLU.tryAllocate(() => {
        this.pools = [0, 1, 2].map(make);               // the current state, then two for use during the next step. It ends up in the first of them
        this.look = this.looks ? make() : null;         // what the current state looks like
        return this.pools.concat(this.look || []);
    });
    if (!ok)
    {
        this.pools = [];
        this.look = null;
        return false;
    }
    this.tables = [0, 1].map(() => new GLU.Texture3D(this.size, 'rgba8ui'));
    this.current = new Uint8Array(4*this.count);    // copies of the contents of the two tables
    this.next = new Uint8Array(4*this.count);
    this.order = BrickGrid.curve(this.size);        // in which to assign tiles to bricks,
    this.slots = BrickGrid.layers(this.tiles);      // and in which to use the tiles

    // The image which comes back from the GPU, and where to find each brick in it (see sim-importance.glsl)
    let [nx, ny, nz] = this.size;
    let width = nx*this.columns, height = ny*Math.ceil(nz/this.columns);
    this.importance = new GLU.RenderTarget([new GLU.Texture([width, height], 'rgba8')]);
    this.readback = new Uint8Array(4*width*height);
    this.places = new Uint32Array(this.count);
    for (let k=0, n=0; k<nz; ++k)
        for (let j=0; j<ny; ++j)
            for (let i=0; i<nx; ++i, ++n)
                this.places[n] = 4*((Math.floor(k/this.columns)*ny + j)*width + (k % this.columns)*nx + i);

    this.selected = new GLU.TileList(); // the tiles to update when running a kernel
    this.clear();
    return true;
}

/** The cells of a box, as a list of their indices, in an order which follows a curve winding through it. So cells which are close to each other
*   are mostly also close to each other in the list (this is known as a Z-order, or Morton curve) */
BrickGrid.curve = function([nx, ny, nz])
{
    let spread = n => { // (each bit of the number moves to three times its position)
        n = (n | (n << 16)) & 0x030000FF;
        n = (n | (n << 8))  & 0x0300F00F;
        n = (n | (n << 4))  & 0x030C30C3;
        return (n | (n << 2)) & 0x09249249;
    };
    const SHIFT = 4194304.0;
    let codes = new Float64Array(nx*ny*nz);
    for (let k=0, n=0; k<nz; ++k)
        for (let j=0; j<ny; ++j)
            for (let i=0; i<nx; ++i, ++n) codes[n] = (spread(i) + 2*spread(j) + 4*spread(k))*SHIFT + n;
    return Uint32Array.from(codes.sort(), code => code % SHIFT);
}

/** The same, but one horizontal layer after another */
BrickGrid.layers = function([nx, ny, nz])
{
    let layer = BrickGrid.curve([nx, ny, 1]);
    let list = new Uint32Array(nx*ny*nz);
    for (let k=0; k<nz; ++k) list.set(layer.map(n => n + k*nx*ny), k*nx*ny);
    return list;
}

BrickGrid.prototype.dispose = function()
{
    this.pools.concat(this.tables, this.look || []).forEach(t => t.dispose());
    if (this.importance) this.importance.dispose();
    if (this.selected) this.selected.dispose();
    this.pools = [];
    this.tables = [];
    this.look = null;
}

BrickGrid.prototype.bytes = function()
{
    return this.pools.concat(this.tables, this.look || []).reduce((sum, t) => sum + t.bytes(), 0);
}

/** Empty the grid */
BrickGrid.prototype.clear = function()
{
    this.has = new Uint8Array(this.count);              // is each brick stored?
    this.stored = 0;                                    // number of bricks stored
    this.wanted = 0;                                    // number which should be
    this.looks_ready = false;                           // is this.look up to date?
    this.looks_next = false;                            // has the next one been worked out?
    this.current.fill(0);
    this.next.fill(0);
    this.tables.forEach(t => t.upload(this.next));
}

/** Uniforms giving access to the current state of the grid */
BrickGrid.prototype.getUniforms = function()
{
    return { uScale: this.scale, pool_sampler: this.pools[0], table_sampler: this.tables[0] };
}

/** ...and to the next one, during a step */
BrickGrid.prototype.getNextUniforms = function()
{
    return { uScale: this.scale, pool_sampler: this.pools[1], table_sampler: this.tables[1] };
}

/** Decide which bricks to store from now on, given the image written by shaders/sim-importance.glsl (in this.readback) */
BrickGrid.prototype.update = function()
{
    let [nx, ny, nz] = this.size;
    let {count, readback, places, has} = this;
    let codes = new Uint8Array(count);

    // How much gas covers each brick, as seen from outside? This is the least optical depth along any path to it, which
    // sweeping back and forth through the grid finds to a good approximation. (Nothing can be seen through the floor).
    // Here, this includes the brick itself, and there is an extra layer of bricks all round
    let sy = nx + 2, sz = sy*(ny + 2);
    let covered = new Float32Array(sz*(nz + 2));
    let thickness = new Float32Array(covered.length);
    for (let k=0, n=0; k<nz; ++k)
    {
        for (let i=0; i<nx+2; ++i) covered[(k + 1)*sz + i] = thickness[(k + 1)*sz + i] = 1.0e6;
        for (let j=0; j<ny; ++j)
            for (let i=0, m=(k + 1)*sz + (j + 1)*sy + 1; i<nx; ++i, ++n, ++m)
            {
                let p = places[n];
                codes[n] = readback[p];
                thickness[m] = -4.0*Math.log(1.0 - Math.min(readback[p + 1], 254.5)/255.0);
                covered[m] = 1.0e6;
            }
    }

    // The surface is full of holes, so only count what is at least one brick below it
    let depth = new Float32Array(covered.length);
    for (let k=0; k<nz; ++k)
        for (let j=0; j<ny; ++j)
            for (let i=0, m=(k + 1)*sz + (j + 1)*sy + 1; i<nx; ++i, ++m)
                if (thickness[m] > 0.0)
                    depth[m] = Math.min(thickness[m], thickness[m - 1], thickness[m + 1], thickness[m - sy], thickness[m + sy], thickness[m - sz], thickness[m + sz]);
    for (let pass=0; pass<2; ++pass)
    {
        for (let k=0; k<nz; ++k)
            for (let j=0; j<ny; ++j)
                for (let i=0, m=(k + 1)*sz + (j + 1)*sy + 1; i<nx; ++i, ++m)
                {
                    let least = Math.min(covered[m - 1], covered[m - sy], covered[m - sz]) + depth[m];
                    if (least < covered[m]) covered[m] = least;
                }
        for (let k=nz-1; k>=0; --k)
            for (let j=ny-1; j>=0; --j)
                for (let i=nx-1, m=(k + 1)*sz + (j + 1)*sy + nx; i>=0; --i, --m)
                {
                    let least = Math.min(covered[m + 1], covered[m + sy], covered[m + sz]) + depth[m];
                    if (least < covered[m]) covered[m] = least;
                }
    }

    // The importance falls by half (i.e. by 8, see sim-importance.glsl) for each 0.69 of optical depth in the way. Once that hides a brick completely there is
    // no point in storing it. Those already stored are preferred slightly, to avoid throwing away their detail and storing them again soon after.
    for (let k=0, n=0; k<nz; ++k)
        for (let j=0; j<ny; ++j)
            for (let i=0, m=(k + 1)*sz + (j + 1)*sy + 1; i<nx; ++i, ++n, ++m)
            {
                if (codes[n] <= 1) continue;
                let cover = covered[m] - depth[m];
                if (cover > BrickGrid.HIDDEN + 2.0*has[n]) codes[n] = 0;
                else codes[n] = Math.min(255, Math.max(2, codes[n] + 8*has[n] - 11.5*cover));
            }
    this.assign(codes);
}

BrickGrid.HIDDEN = 5.0; // bricks covered by this optical depth are not stored

/** Choose which bricks to store, given the importance of each: 0 to drop it, 1 to keep it only if already stored, or anything from 2 to
*   255 to store it. This updates tables[1], while tables[0] still describes the previous state. */
BrickGrid.prototype.assign = function(codes)
{
    // Find the lowest importance for which there is room
    let {count, has, next, order, slots} = this;
    let histogram = new Uint32Array(256);
    for (let n=0; n<count; ++n)
    {
        if (codes[n] == 1 && !has[n]) codes[n] = 0;
        histogram[codes[n]]++;
    }
    this.wanted = count - histogram[0];
    let cutoff = 255;
    let room = this.capacity;
    while (cutoff > 0 && histogram[cutoff] <= room) room -= histogram[cutoff--];
    cutoff++; // store those with at least this importance, and as many as possible of the next below
    let partial = cutoff - 1;
    let keep = new Uint8Array(count);
    for (let n=0; n<count; ++n)
    {
        if (codes[n] >= cutoff) keep[n] = 1;
        else if (partial > 0 && codes[n] == partial && has[n] && room > 0) { keep[n] = 1; room--; }
    }
    if (partial > 0)
        for (let n=0; n<count && room > 0; ++n)
            if (!keep[n] && codes[n] == partial) { keep[n] = 1; room--; }

    // Assign the tiles
    let [ax, ay] = this.tiles;
    next.fill(0);
    let used = 0;
    for (let m=0; m<count; ++m)
    {
        let n = order[m];
        if (!keep[n]) continue;
        let t = slots[used++];
        next[4*n + 0] = t % ax;
        next[4*n + 1] = Math.floor(t/ax) % ay;
        next[4*n + 2] = Math.floor(t/(ax*ay));
        next[4*n + 3] = 1;
    }
    this.stored = used;
    this.has = keep;
    this.tables[1].upload(next);
    this.selected.set(this.listTiles(next));
}

/** Advect the contents, by running the two stages of this in turn (a generator, see GLU.Pacer). This reads the current state (the first
*   pool and table), and writes the next one to pools[2] in the tiles given by tables[1]. The voxels around the edges of the tiles still have to be filled in */
BrickGrid.prototype.advect = function*(first, second, uniforms)
{
    yield* first.jobs(this.selected, this.pools[1], uniforms);
    yield* second.jobs(this.selected, this.pools[2], Object.assign({ pool1_sampler: this.pools[1], table1_sampler: this.tables[1] }, uniforms));
}

/** The next state, before this is done */
BrickGrid.prototype.unfinished = function() { return { uScale: this.scale, pool_sampler: this.pools[2], table_sampler: this.tables[1] }; }

/** Do so, which copies it to pools[1]. (See sim-aprons.glsl for the uniforms) */
BrickGrid.prototype.finish = function*(kernel, uniforms)
{
    yield* kernel.jobs(this.selected, this.pools[1], Object.assign({}, uniforms, this.unfinished()));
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

/** Make the updated state the current one. If pools[2] now contains what it looks like, that is finished here, because this writes over the previous state
*   @param {GLU.BrickKernel} kernel - see sim-aprons.glsl */
BrickGrid.prototype.commit = function(kernel, uniforms)
{
    [this.pools[0], this.pools[1]] = [this.pools[1], this.pools[0]];
    this.tables.reverse();
    [this.current, this.next] = [this.next, this.current];
    this.looks_ready = this.looks_next;
    if (this.looks_next)
    {
        GLU.complete(kernel.jobs(this.selected, this.pools[1], Object.assign({}, uniforms, { uScale: this.scale, pool_sampler: this.pools[2], table_sampler: this.tables[0], uExtend: true })));
        [this.look, this.pools[1]] = [this.pools[1], this.look];
        this.looks_next = false;
    }
}
