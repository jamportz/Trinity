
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
* There is an intermediate level of detail too: a block of 2^3 bricks can share one tile, at half the resolution. So each block is either refined into
* bricks or not, like the nodes of an octree.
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
* @param {object} [options] - {looks: also make room for what the gas looks like (see Renderer.tabulateLook), pools: how many others are needed (default 3),
*                              within: make them no larger than this, in tiles}
*/
var BrickGrid = function(N, scale, bytes, options={})
{
    this.N = N;
    this.scale = scale;
    this.looks = !!options.looks;
    this.poolCount = options.pools || 3;
    this.size = N.map(n => Math.ceil(n*scale/BrickGrid.BRICK)); // in bricks
    this.count = this.size[0]*this.size[1]*this.size[2];

    // Choose the dimensions of the pools, in tiles
    const fields = this.poolCount + (this.looks ? 1 : 0);
    let tileBytes = Math.pow(BrickGrid.TILE, 3)*8;
    let capacity = Math.max(8, Math.min(this.count, Math.floor(bytes/(fields*tileBytes)), Math.floor(GLU.maxTextureBytes/tileBytes)));
    let limit = Math.min(255, Math.floor(GLU.max3D/BrickGrid.TILE));
    let a = Math.min(limit, Math.ceil(Math.cbrt(capacity)));
    let b = Math.min(limit, Math.ceil(Math.sqrt(capacity/a)));
    let c = Math.min(limit, Math.max(1, Math.floor(capacity/(a*b))));
    this.tiles = [a, b, c].map((x, n) => options.within ? Math.min(x, options.within[n]) : x);
    this.capacity = this.tiles.reduce((x, y) => x*y);
    this.pools = [];
    this.tables = [];
    this.columns = Math.ceil(Math.sqrt(this.size[2]));

    // Which block does each brick belong to? (If the fine grid only has twice the resolution of the coarse one, there is nothing in between, so these are the bricks themselves)
    this.levels = (scale > 2) ? 2 : 1;
    let blocks = this.size.map(n => Math.ceil(n/this.levels));
    let [nx, ny, nz] = this.size;
    this.blocks = blocks[0]*blocks[1]*blocks[2];
    this.block = new Uint32Array(this.count);
    for (let k=0, n=0; k<nz; ++k)
        for (let j=0; j<ny; ++j)
            for (let i=0; i<nx; ++i, ++n)
                this.block[n] = Math.floor(i/this.levels) + blocks[0]*(Math.floor(j/this.levels) + blocks[1]*Math.floor(k/this.levels));
}

BrickGrid.BRICK = 16;
BrickGrid.TILE = 18;

/** Returns whether there was enough memory */
BrickGrid.prototype.allocate = function()
{
    let texels = this.tiles.map(n => n*BrickGrid.TILE);
    let make = () => new GLU.Texture3D(texels, 'rgba16f', {linear: true, tiled: true});
    let ok = GLU.tryAllocate(() => {
        this.pools = Array.from({length: this.poolCount}, make); // the current state, then two for use during the next step. It ends up in the first of them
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
    this.parts = [];                    // or the same in several parts (see advect)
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
    if (this.parts) this.parts.forEach(list => list.dispose());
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
    this.has = new Uint8Array(this.count);              // how is each brick stored? Zero if it is not, otherwise its level plus one
    this.stored = 0;                                    // number of tiles in use
    this.wanted = 0;                                    // number needed to store everything at the finest level
    this.looks_ready = false;                           // is this.look up to date?
    this.looks_next = false;                            // has the next one been worked out?
    this.codes = null;                                  // the importance of each brick (see update)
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

/** Decide which bricks to store from now on, given the image written by shaders/sim-importance.glsl (in this.readback)
*   @param {number[]} [camera] - where it is seen from, in units of the bricks. Anything which is hidden from there, or far away, can do with less detail
*   @param {Iterable<number>} [extra] - bricks where something is about to appear, so which are needed even if there is nothing to see yet */
BrickGrid.prototype.update = function(camera=null, extra=[])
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

    let hidden = camera && this.findHidden(camera, depth);

    // The importance falls by half (i.e. by 8, see sim-importance.glsl) for each 0.69 of optical depth in the way. Once that hides a brick completely there is
    // no point in storing it. Those already stored are preferred slightly, to avoid throwing away their detail and storing them again soon after.
    const BONUS = [0, 12, 6];
    for (let k=0, n=0; k<nz; ++k)
        for (let j=0; j<ny; ++j)
            for (let i=0, m=(k + 1)*sz + (j + 1)*sy + 1; i<nx; ++i, ++n, ++m)
            {
                if (codes[n] <= 1) continue;
                let cover = covered[m] - depth[m];
                if (cover > BrickGrid.HIDDEN + (has[n] ? 2.0 : 0.0)) codes[n] = 0;
                else codes[n] = Math.min(255, Math.max(2, codes[n] + BONUS[has[n]] - 11.5*cover - (hidden ? hidden[m] : 0.0)));
            }
    for (const n of extra) codes[n] = Math.max(codes[n], BrickGrid.EXPECTED);
    this.assign(codes);
    this.codes = codes;
}

/**
* How much less important is each brick, given where it is seen from? This follows the lines of sight through the grid, outwards from the camera, one brick at a time.
* The result is reduced by a factor of four (i.e. by 16) at most, so that there is still something to see when the camera moves.
* @param {number[]} camera     - in units of the bricks
* @param {Float32Array} depth  - the optical depth of each brick, with an extra layer all round (see above)
*/
BrickGrid.prototype.findHidden = function(camera, depth)
{
    let [nx, ny, nz] = this.size;
    let stride = [1, nx + 2, (nx + 2)*(ny + 2)];
    let covered = new Float32Array(depth.length), result = new Float32Array(depth.length);
    let usual = Math.max(1.0, Math.hypot(...this.size.map((n, a) => (a == 1 ? 0.3 : 0.5)*n - camera[a])));

    // Visit the bricks in an order such that those on the way to each of them come first
    let [xs, ys, zs] = this.size.map((n, a) => Array.from({length: n}, (_, i) => i).sort((i, j) => Math.abs(i + 0.5 - camera[a]) - Math.abs(j + 0.5 - camera[a])));
    for (const k of zs)
    {
        let dz = k + 0.5 - camera[2];
        for (const j of ys)
        {
            let dy = j + 0.5 - camera[1];
            for (const i of xs)
            {
                let dx = i + 0.5 - camera[0];
                let m = (i + 1) + (j + 1)*stride[1] + (k + 1)*stride[2];
                let [wx, wy, wz] = [Math.abs(dx), Math.abs(dy), Math.abs(dz)];
                let cover = 0.0;
                if (wx > 0.5) { let a = m - Math.sign(dx);           cover += wx*(covered[a] + depth[a]); }
                if (wy > 0.5) { let a = m - Math.sign(dy)*stride[1]; cover += wy*(covered[a] + depth[a]); }
                if (wz > 0.5) { let a = m - Math.sign(dz)*stride[2]; cover += wz*(covered[a] + depth[a]); }
                covered[m] = Math.min(20.0, cover/Math.max(1.0e-6, wx + wy + wz));
                let far = 8.0*Math.log2(Math.max(1.0, Math.sqrt(wx*wx + wy*wy + wz*wz))/usual);
                result[m] = Math.min(16.0, 5.0*covered[m]) + Math.max(-8.0, Math.min(8.0, far));
            }
        }
    }
    return result;
}

BrickGrid.HIDDEN = 5.0; // bricks covered by this optical depth are not stored
BrickGrid.EXPECTED = 48; // importance of bricks where something is about to appear

// How much less important can something be before its detail is thrown away completely, compared to where this first starts to happen? (8 is a factor of two)
BrickGrid.RANGE = 24;

/** Choose which bricks to store, given the importance of each: 0 to drop it, 1 to keep it only if already stored, or anything from 2 to
*   255 to store it. This updates tables[1], while tables[0] still describes the previous state. */
BrickGrid.prototype.assign = function(codes)
{
    let {count, has, next, order, slots, block, blocks, capacity, size: [nx, ny]} = this;
    let range = (this.levels > 1) ? BrickGrid.RANGE : 0;
    let importance = new Uint8Array(blocks); // of the most important brick in each block
    this.wanted = 0;
    for (let n=0; n<count; ++n)
    {
        if (codes[n] == 1 && !has[n]) codes[n] = 0;
        if (!codes[n]) continue;
        this.wanted++;
        if (codes[n] > importance[block[n]]) importance[block[n]] = codes[n];
    }

    // Blocks with at least a certain importance are refined, and then store each brick which is not much less important than that. Others use one tile, unless they
    // are much less important. Find the lowest limit for which there is room
    let needed = (limit, members=null) => {
        let least = Math.max(1, limit - range);
        let total = 0;
        for (let n=0; n<count; ++n)
            if (codes[n] >= least && (importance[block[n]] >= limit)) total++;
            else if (members && codes[n] >= least) members[block[n]]++;
        if (range)
            for (let b=0; b<blocks; ++b)
                if (importance[b] >= least && importance[b] < limit) total++;
        return total;
    };
    let low = 1, high = 256 + range;
    while (low < high)
    {
        let middle = (low + high) >> 1;
        if (needed(middle) <= capacity) high = middle;
        else low = middle + 1;
    }
    let limit = high;
    let least = Math.max(1, limit - range);
    let members = new Uint8Array(blocks);                     // number of bricks which would need to be stored if a block was refined, for those which are not yet
    let room = capacity - needed(limit, members);
    let level = new Int8Array(blocks);                        // 1 if it is refined, 2 if it uses one tile, or 0 if it is not stored
    for (let b=0; b<blocks; ++b) level[b] = (importance[b] >= limit) ? 1 : (range && importance[b] >= least) ? 2 : 0;

    // Fill up what is left with those which only just missed this. Start with any which were stored like this before
    let current = new Uint8Array(blocks);
    for (let n=0; n<count; ++n) if (has[n]) current[block[n]] = has[n];
    for (const pass of [0, 1])
        for (let b=0; b<blocks && room > 0; ++b)
        {
            if (range && level[b] == 0 && importance[b] == least - 1 && importance[b] > 0 && (pass || current[b])) { level[b] = 2; room--; }
            if (level[b] == 1 || importance[b] != limit - 1 || !importance[b] || !(pass || current[b] == 1)) continue;
            let extra = (range ? members[b] : 0) - (level[b] ? 1 : 0);
            if (!range) { level[b] = 1; room--; }
            else if (extra <= room) { level[b] = 1; room -= extra; }
        }

    // Assign the tiles
    let [ax, ay] = this.tiles;
    next.fill(0);
    let keep = new Uint8Array(count);
    let shared = new Int32Array(blocks).fill(-1);
    let used = 0;
    for (let m=0; m<count; ++m)
    {
        let n = order[m], b = block[n];
        if (!level[b] || (level[b] == 1 && codes[n] < (range ? least : 1))) continue;
        let t = (level[b] == 1) ? slots[used++] : shared[b];
        if (t < 0) t = shared[b] = slots[used++];
        next[4*n + 0] = t % ax;
        next[4*n + 1] = Math.floor(t/ax) % ay;
        next[4*n + 2] = Math.floor(t/(ax*ay));
        next[4*n + 3] = keep[n] = level[b];
    }
    this.stored = used;
    this.has = keep;
    this.tables[1].upload(next);
    this.selected.set(this.listTiles(next));
}

/**
* Advect the contents, by running the two stages of this in turn (a generator, see GLU.Pacer). This reads the current state (the first
* pool and table), and writes the next one to pools[2] in the tiles given by tables[1]. The voxels around the edges of the tiles still have to be filled in
* @param {object[]} variants - which programs to use, as a list of { first, second, uniforms, accepts }. If there are several, the last is a function which decides whether
*                              to use this one for a given tile (see listTiles)
* @param {object} uniforms   - for all of them
*/
BrickGrid.prototype.advect = function*(variants, uniforms)
{
    let lists = [this.selected];
    if (variants.length > 1)
    {
        let rows = this.listTiles(this.next);
        while (this.parts.length < variants.length) this.parts.push(new GLU.TileList());
        lists = variants.map((variant, n) => { this.parts[n].set(rows.map(row => row.filter(variant.accepts))); return this.parts[n]; });
    }
    for (let n=0; n<variants.length; ++n)
        yield* variants[n].first.jobs(lists[n], this.pools[1], Object.assign({}, uniforms, variants[n].uniforms));
    for (let n=0; n<variants.length; ++n)
        yield* variants[n].second.jobs(lists[n], this.pools[2], Object.assign({ pool1_sampler: this.pools[1], table1_sampler: this.tables[1] }, uniforms, variants[n].uniforms));
}

/** The next state, before this is done */
BrickGrid.prototype.unfinished = function() { return { uScale: this.scale, pool_sampler: this.pools[2], table_sampler: this.tables[1] }; }

/** Do so, which copies it to pools[1]. (See sim-aprons.glsl for the uniforms) */
BrickGrid.prototype.finish = function*(kernel, uniforms)
{
    yield* kernel.jobs(this.selected, this.pools[1], Object.assign({}, uniforms, this.unfinished()));
}

/** The tiles in each horizontal row of the pool, and what each of them holds, given the contents of a table: its level, and the position of that brick, in units
*   of the size which bricks have at that level */
BrickGrid.prototype.listTiles = function(table)
{
    let rows = Array.from({length: this.tiles[2]}, () => []);
    for (let n=0; n<this.count; ++n)
    {
        let level = table[4*n + 3] - 1;
        if (level < 0) continue;
        let brick = this.position(n);
        if (level > 0 && brick.some(x => x & 1)) continue; // (the whole block has the same tile)
        rows[table[4*n + 2]].push({ tile: [table[4*n], table[4*n + 1], table[4*n + 2]], brick: brick.map(x => x >> level), level: level });
    }
    return rows;
}

/** The positions of all the bricks which are stored in any form */
BrickGrid.prototype.listBricks = function(table)
{
    let list = [];
    for (let n=0; n<this.count; ++n) if (table[4*n + 3]) list.push(this.position(n));
    return list;
}

/** The position of a brick, given its index */
BrickGrid.prototype.position = function(n)
{
    let [nx, ny] = this.size;
    return [n % nx, Math.floor(n/nx) % ny, Math.floor(n/(nx*ny))];
}

BrickGrid.prototype.swapTables = function()
{
    this.tables.reverse();
    [this.current, this.next] = [this.next, this.current];
}

/** Make the updated state the current one. If pools[2] now contains what it looks like, that is finished here, because this writes over the previous state
*   @param {GLU.BrickKernel} kernel - see sim-aprons.glsl */
BrickGrid.prototype.commit = function(kernel, uniforms)
{
    [this.pools[0], this.pools[1]] = [this.pools[1], this.pools[0]];
    this.swapTables();
    this.looks_ready = this.looks_next;
    if (this.looks_next)
    {
        GLU.complete(kernel.jobs(this.selected, this.pools[1], Object.assign({}, uniforms, { uScale: this.scale, pool_sampler: this.pools[2], table_sampler: this.tables[0], uExtend: true })));
        [this.look, this.pools[1]] = [this.pools[1], this.look];
        this.looks_next = false;
    }
}
