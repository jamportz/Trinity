/**
* Saves the state of the simulation as an OpenVDB file, like VolumeIO.createVDB in js/io.js. But the slow part, which is compressing the voxels,
* is done on all cores.
*/

const fs = require('fs');

module.exports = function(GLU, options)
{
    const io = new VolumeIO();
    const native = GLU.native;

    function complete(job)
    {
        let step;
        while (!(step = job.next()).done) {}
        return step.value;
    }

    /** Add some blocks of 8^3 texels to a grid (see VolumeIO.listBlocks) */
    function encode(grid, texture, channel, blocks)
    {
        let count = blocks.length;
        if (!count) return;
        let corners = new Int32Array(3*count), rows = new Int32Array(count);
        blocks.forEach((block, n) => { corners.set(block.texel, 3*n); rows[n] = block.origin[1]; });
        let air = grid.air ? new Float32Array([grid.air.start, grid.air.slope, grid.air.least]) : null;
        let masks = new Uint8Array(64*count), sizes = new Int32Array(count), active = new Int32Array(count), total = new Float64Array(1);
        let handle = native.encodeLeaves(texture.pointer, channel, grid.components, grid.threshold, air, grid.half ? 1 : 0, grid.compress ? 1 : 0,
                                         corners, rows, count, masks, sizes, active, total);
        let data = new Uint8Array(Math.max(1, total[0]));
        native.takeLeaves(handle, data);
        for (let n=0, p=0; n<count; ++n)
        {
            if (!active[n]) continue;
            let size = Math.abs(sizes[n]);
            grid.addPacked(blocks[n].origin, masks.subarray(64*n, 64*n + 64), data.subarray(p, p + size), sizes[n] > 0, active[n]);
            p += size;
        }
    }

    return {
        /** Write the current state to a file, and return its size in bytes */
        save: function(solver, filename)
        {
            let even = VolumeIO.evenBlocks(solver);
            let grids = VolumeIO.describeGrids(solver, options, even);
            let textures = VolumeIO.stateTextures(solver);
            let bricks = solver.getBricks();
            let density = grids.find(g => g.source == 'medium');
            for (const {source, channel, grid} of grids)
            {
                if (source.startsWith('even'))
                {
                    for (const { texture, layers } of io.evaluateEven(solver, even, source == 'even-velocity', 4096))
                    {
                        encode(grid, texture, channel, layers.flat());
                        native.clearTiles(texture.pointer, bricks.selected.data, bricks.selected.count);
                    }
                    continue;
                }
                if (source == 'medium' && bricks)
                {
                    // Evaluate a part at a time, to save memory
                    let tiles = bricks.listTiles(bricks.current).flat();
                    for (let n=0; n<tiles.length; n+=4096)
                    {
                        let batch = tiles.slice(n, n + 4096);
                        let texture = complete(io.evaluateDensity(solver, [batch]));
                        encode(grid, texture, channel, VolumeIO.listBlocks(solver, source, texture.size, [batch]).flat());
                        native.clearTiles(texture.pointer, bricks.selected.data, bricks.selected.count);
                    }
                    continue;
                }
                let texture = (source == 'medium') ? complete(io.evaluateDensity(solver)) :
                              (source == 'velocity') ? complete(io.evaluateVelocity(solver)) : textures[source];
                let wanted = (source == 'velocity' && density && !options.resume) ? VolumeIO.nearSmoke(solver, density.grid) : () => true;
                encode(grid, texture, channel, VolumeIO.listBlocks(solver, source, texture.size).flat().filter(block => wanted(block.origin)));
                if (source == 'medium' || source == 'velocity') GLU.release(texture);
            }

            let file = fs.openSync(filename + '.part', 'w');
            let bytes = 0;
            for (const chunk of VDB.write(grids.map(g => g.grid), VolumeIO.describeFile(solver, options)))
                for (let p=0; p<chunk.length; ) { let n = fs.writeSync(file, chunk, p); p += n; bytes += n; }
            fs.closeSync(file);
            fs.renameSync(filename + '.part', filename);
            return bytes;
        }
    };
}
