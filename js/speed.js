
/**
* Finds out what takes the time on the machine which this is running on, for the benefit of whoever has to make it faster. Tests like this usually rely on timers
* which are built into graphics cards, but not every browser gives access to those. So this runs one piece of work at a time, and waits for it to finish.
*/
var SpeedTest = {};

/** Measure everything, starting from whatever the scene is doing now. Returns the results as text
*   @param {function} progress - called with a description of what is happening */
SpeedTest.run = async function(progress)
{
    let solver = trinity.solver, renderer = trinity.renderer;
    let lines = [];

    progress('Watching it play…');
    let automatic = trinity.automatic_quality;
    trinity.automatic_quality = false;
    solver.paused = false;
    while (solver.frame < 3) await SpeedTest.wait(50);
    lines.push(await SpeedTest.watch(5.0));
    let costs = `a picture takes ${trinity.pacer.costOf('picture').toFixed(1)} ms (estimated), workload ${renderer.workload.toFixed(2)}, and a step ${(1000.0*(trinity.step_time || 0.0)).toFixed(0)} ms`;

    progress('Measuring each part…');
    while (trinity.io.busy) await SpeedTest.wait(50);
    trinity.cancel_job();
    trinity.terminated = true;
    await SpeedTest.wait(300);
    try
    {
        let empty = [];
        for (let n=0; n<15; ++n) { let start = performance.now(); await SpeedTest.sync(); empty.push(performance.now() - start); }
        let overhead = empty.sort((a, b) => a - b)[7];

        // (the first time round is only to get the graphics chip up to speed)
        const STEPS = 2;
        let step = {}, picture = {}, began = solver.time;
        for (let n=-1; n<STEPS; ++n)
        {
            await SpeedTest.time(solver.stepJobs(), 'rest', overhead, n < 0 ? {} : step);
            await SpeedTest.time(renderer.lightJobs(solver), 'rest', overhead, n < 0 ? {} : step);
            trinity.follow_domain();
            renderer.resetImage();
            await SpeedTest.time(renderer.renderJobs(solver), 'finish', overhead, n < 0 ? {} : picture);
        }

        // The same without waiting in between
        let whole = [Infinity, Infinity, Infinity];
        for (let n=0; n<3; ++n)
        {
            let parts = [() => GLU.complete(solver.stepJobs()), () => GLU.complete(renderer.lightJobs(solver)), () => { for (let m=0; m<4; ++m) { renderer.resetImage(); renderer.render(solver); } }];
            for (let m=0; m<3; ++m)
            {
                let start = performance.now();
                parts[m]();
                await SpeedTest.sync();
                whole[m] = Math.min(whole[m], performance.now() - start);
                if (m == 1) trinity.follow_domain();
            }
        }
        let describe = (table, most) => {
            let rows = Object.entries(table).sort((a, b) => b[1].time - a[1].time);
            let sum = key => rows.reduce((total, row) => total + row[1][key], 0)/STEPS;
            return { total: sum('time'), script: sum('script'), draws: sum('draws'), list: rows.slice(0, most).map(([name, entry]) => `${name} ${(entry.time/STEPS).toFixed(1)}`) };
        };
        let s = describe(step, 30), p = describe(picture, 6);
        lines.push(`One picture: ${p.total.toFixed(0)} ms (${p.list.join(', ')}). While playing, ${costs}`);
        lines.push(`All at once: step ${whole[0].toFixed(0)} ms, lighting ${whole[1].toFixed(0)} ms, picture ${(whole[2]/4).toFixed(1)} ms`);
        lines.push(`One step: ${s.total.toFixed(0)} ms, of which script ${s.script.toFixed(0)}, in ${s.draws.toFixed(0)} draws`);
        for (let n=0; n<s.list.length; n+=5) lines.push('   ' + s.list.slice(n, n + 5).join(',  '));

        progress('Measuring the graphics chip…');
        lines.push(await SpeedTest.chip());
        lines.push(`Waiting ${overhead.toFixed(2)} ms, error ${gl.getError()}, lost ${trinity.times_lost || 0}, t = ${began.toPrecision(3)}`);
    }
    finally
    {
        trinity.terminated = false;
        trinity.automatic_quality = automatic;
        trinity.render_dirty();
    }

    let bricks = solver.getBricks(), level = GUI.resolutions[trinity.quality_level];
    let size = n => n.join('×');
    return [`${trinity.preset_selection}, ${level ? level.name : 'custom'}: air ${size(solver.N)}, smoke ${size(solver.getFineResolution())}` + (bricks ? `, bricks ${bricks.stored} of ${bricks.capacity} (${bricks.wanted} wanted)` : ''),
            `${GLU.card}, window ${window.innerWidth}×${window.innerHeight} at ${window.devicePixelRatio}, picture ${size(renderer.image_size)} → ${size(renderer.output_size)}, ` +
            `${Math.round(GLU.allocatedBytes/1.0e6)} MB, floats ${GLU.fullFloat ? 'yes' : 'no'}, timers ${trinity.pacer.timer ? 'yes' : 'no'}`].concat(lines).join('\n');
}

SpeedTest.wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

/** Wait until the graphics chip has done everything which it was asked to. (Reading something back is not enough: some browsers only wait for the work which that depends on) */
SpeedTest.sync = async function()
{
    let fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    while (gl.clientWaitSync(fence, 0, 0) == gl.TIMEOUT_EXPIRED) await VolumeIO.pause();
    gl.deleteSync(fence);
}

/** How smoothly does it play, when left alone? */
SpeedTest.watch = async function(seconds)
{
    let solver = trinity.solver;
    let step = solver.frame, picture = trinity.renderer.sample_index, start = performance.now();
    let frames = 0, worst = 0.0, last = start;
    await new Promise(resolve => {
        let loop = () => {
            let now = performance.now();
            worst = Math.max(worst, now - last);
            last = now;
            frames++;
            if (now - start < 1000.0*seconds) requestAnimationFrame(loop);
            else resolve();
        };
        requestAnimationFrame(loop);
    });
    let elapsed = (performance.now() - start)/1000.0;
    return `Playing: ${((trinity.renderer.sample_index - picture)/elapsed).toFixed(1)} pictures, ${((solver.frame - step)/elapsed).toFixed(1)} steps and ${(frames/elapsed).toFixed(0)} frames per second (longest gap ${worst.toFixed(0)} ms)`;
}

/** Run a job (see GLU.Pacer), and add the time taken by each of the programs to a table, in milliseconds */
SpeedTest.time = async function(job, rest, overhead, table)
{
    let blocking = GLU.blocking;
    let draw = { drawArrays: gl.drawArrays, drawArraysInstanced: gl.drawArraysInstanced };
    let draws = 0;
    for (const name in draw) gl[name] = function(...args) { draws++; return draw[name].apply(gl, args); };
    try
    {
        for (let done=false; !done; )
        {
            GLU.working = null;
            GLU.blocking = true;
            draws = 0;
            let start = performance.now();
            let next = job.next();
            let submitted = performance.now();
            await SpeedTest.sync();
            let finished = performance.now();
            done = next.done;
            let name = GLU.working || rest;
            let entry = table[name] = table[name] || { time: 0.0, script: 0.0, draws: 0 };
            entry.time += Math.max(0.0, finished - start - overhead);
            entry.script += submitted - start;
            entry.draws += draws;
        }
    }
    finally
    {
        GLU.blocking = blocking;
        for (const name in draw) delete gl[name];
    }
}

/** Some properties of the graphics chip: how fast it samples volumes, and how long it takes to switch between targets, and to write to memory */
SpeedTest.chip = async function()
{
    let speed = GLU.benchmark();
    let measure = async (size, source) => {
        let textures = [0, 1].map(() => new GLU.Texture3D(size, 'rgba16f', {linear: true}));
        let kernel = new GLU.Kernel('speed', `uniform sampler3D source_sampler;\nvoid kernel(in ivec3 X, out vec4 result) { result = ${source}; }`);
        let best = Infinity, passes = size[2]/kernel.slab;
        for (let n=0; n<8; ++n)
        {
            let start = performance.now();
            for (let m=0; m<4; ++m) { kernel.run([textures[1]], { source_sampler: textures[0] }); textures.reverse(); }
            await SpeedTest.sync();
            if (n > 1) best = Math.min(best, (performance.now() - start)/4);
        }
        textures.forEach(t => t.dispose());
        kernel.dispose();
        await SpeedTest.wait(0);
        return [best, passes];
    };
    let [small, passes] = await measure([16, 16, 256], 'texelFetch(source_sampler, X, 0)');
    let plain = await measure([160, 160, 160], 'vec4(X, 1.0)'), fetch = await measure([160, 160, 160], 'texelFetch(source_sampler, X, 0)');
    return `Chip: ${speed.toFixed(2)} ms per million voxels with 8 samples, ${(1000.0*small/passes).toFixed(0)} µs per target, 4M voxels written in ${plain[0].toFixed(1)} ms, copied in ${fetch[0].toFixed(1)}`;
}
