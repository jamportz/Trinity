/**
* Measures how fast a scene runs, from the console of the browser:
*
*     await import('./tests/profile.js'); await Profile.rate(3); await Profile.passes(); await Profile.until(5.0);
*/
window.Profile = {};

/** The current state, in short */
Profile.state = function()
{
    let solver = trinity.solver, renderer = trinity.renderer;
    return JSON.stringify({
        level: trinity.quality_level, flow: solver.N.join('x'), smoke: solver.getFineResolution().join('x'), step: solver.frame, time: +solver.time.toFixed(3), blasting: !!solver.blasting,
        substeps: solver.blast && solver.blast.substeps, seconds_per_step: +(trinity.step_time || 0).toFixed(3), film_speed: +(trinity.film_speed || 0).toFixed(3),
        ms_per_image: +(trinity.image_interval || 0).toFixed(1), workload: +renderer.workload.toFixed(2), image_cost: trinity.stopwatch && +(trinity.stopwatch.milliseconds || 0).toFixed(1), samples: renderer.image_size.join('x'), image: renderer.output_size.join('x'),
        bricks: solver.bricks && [solver.bricks.stored, solver.bricks.wanted, solver.bricks.capacity].join('/'), MB: Math.round((solver.bytes() + renderer.bytes())/1.0e6),
        lost: trinity.times_lost || 0, errors: trinity.errors.length, benchmark: trinity.benchmark && +trinity.benchmark.toFixed(3)
    });
}

/** Wait until the simulation gets to a certain time (or give up after some seconds) */
Profile.until = async function(time, seconds=40.0)
{
    trinity.automatic_quality = false;
    let start = performance.now();
    while (trinity.solver.time < time && performance.now() - start < 1000.0*seconds) await new Promise(resolve => setTimeout(resolve, 20));
    return Profile.state();
}

/** Watch it for some seconds, without interfering */
Profile.rate = async function(seconds=3.0)
{
    let step = trinity.solver.frame, image = trinity.renderer.sample_index, shown = trinity.solver.shown_time, start = performance.now();
    let frames = 0, worst = 0.0, last = start;
    let loop = () => {
        let now = performance.now();
        worst = Math.max(worst, now - last);
        last = now;
        frames++;
        if (now - start < 1000.0*seconds) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    await new Promise(resolve => setTimeout(resolve, 1000.0*seconds));
    let elapsed = (performance.now() - start)/1000.0;
    return `${((trinity.solver.frame - step)/elapsed).toFixed(1)} steps, ${((trinity.renderer.sample_index - image)/elapsed).toFixed(1)} images and ${(frames/elapsed).toFixed(0)} frames per second (longest ${worst.toFixed(0)} ms), ` +
           `${((trinity.solver.shown_time - shown)/elapsed).toFixed(3)} x real speed. ${Profile.state()}`;
}

/** Time taken by each program on the GPU and its number of draw calls, per timestep (needs timer queries, which Chrome has) */
Profile.passes = async function(steps=2, images=2)
{
    let timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    if (!timer) return 'This browser has no timer queries';
    trinity.cancel_job();
    trinity.terminated = true;
    await new Promise(resolve => setTimeout(resolve, 200));

    let queries = [], current = null;
    let original = { bind: GLU.Program.prototype.bind, drawArrays: gl.drawArrays, drawArraysInstanced: gl.drawArraysInstanced };
    let end = () => { if (current) gl.endQuery(timer.TIME_ELAPSED_EXT); current = null; };
    GLU.Program.prototype.bind = function()
    {
        if (!current || current.name != this.name)
        {
            end();
            current = { name: this.name, query: gl.createQuery(), draws: 0 };
            gl.beginQuery(timer.TIME_ELAPSED_EXT, current.query);
            queries.push(current);
        }
        return original.bind.call(this);
    };
    for (const name of ['drawArrays', 'drawArraysInstanced'])
        gl[name] = function(...args) { if (current) current.draws++; return original[name].apply(gl, args); };

    for (let n=0; n<steps; ++n)
    {
        GLU.complete(trinity.solver.stepJobs());
        trinity.follow_domain();
        trinity.render_dirty();
        for (let i=0; i<images; ++i) { trinity.renderer.resetImage(); trinity.renderer.render(trinity.solver); }
    }
    end();
    GLU.Program.prototype.bind = original.bind;
    delete gl.drawArrays;
    delete gl.drawArraysInstanced;

    let table = {};
    for (const {name, query, draws} of queries)
    {
        while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) await new Promise(resolve => setTimeout(resolve, 2));
        table[name] = table[name] || [0.0, 0];
        table[name][0] += gl.getQueryParameter(query, gl.QUERY_RESULT)/1.0e6/steps;
        table[name][1] += draws/steps;
        gl.deleteQuery(query);
    }
    trinity.terminated = false;
    let rows = Object.entries(table).sort((a, b) => b[1][0] - a[1][0]);
    let total = n => rows.reduce((sum, row) => sum + row[1][n], 0);
    return `${total(0).toFixed(1)} ms and ${total(1).toFixed(0)} draw calls per step, with ${images} images: ` +
           rows.slice(0, 32).map(([name, [ms, draws]]) => `${name} ${ms.toFixed(2)}/${draws.toFixed(0)}`).join(', ') + '. ' + Profile.state();
}

/**
* Compare versions of one of the kernels of the simulation. This takes one timestep, then runs the kernel again several times with the same arguments for each
* version, given as a function which changes its source. (The simulation has to be started again afterwards)
*/
Profile.variants = async function(name, versions, repeats=4)
{
    let timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    trinity.cancel_job();
    trinity.terminated = true;
    await new Promise(resolve => setTimeout(resolve, 200));
    let kernel = trinity.solver.kernels[name];
    if (!Profile.captured || Profile.captured.name != name)
    {
        kernel.jobs = function*(...args) { Profile.captured = { name: name, args: args }; yield* Object.getPrototypeOf(kernel).jobs.apply(kernel, args); };
        GLU.complete(trinity.solver.stepJobs());
        delete kernel.jobs;
    }
    let args = Profile.captured.args;
    let results = [];
    for (const label in versions)
    {
        let source = versions[label](kernel.source);
        let options = { slab: kernel.slab, fields: kernel.fields, preamble: /void\s+init\s*\(/.test(source) ? 'init();' : '' };
        let variant = new kernel.constructor('variant', source, options);
        if (!variant.finish()) { results.push(`${label}: failed`); continue; }
        GLU.complete(variant.jobs(...args)); // (the driver finishes compiling it)
        let query = gl.createQuery();
        gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
        for (let n=0; n<repeats; ++n) GLU.complete(variant.jobs(...args));
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        gl.flush();
        while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) await new Promise(resolve => setTimeout(resolve, 2));
        results.push(`${label}: ${(gl.getQueryParameter(query, gl.QUERY_RESULT)/1.0e6/repeats).toFixed(2)}`);
        variant.dispose();
    }
    return results.join(' | ') + ` (${trinity.solver.bricks ? trinity.solver.bricks.stored : 0} bricks)`;
}

/** The same for one of the programs which draw the picture, by drawing the current state several times with each version */
Profile.pictures = async function(name, versions, repeats=4)
{
    let timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    trinity.cancel_job();
    trinity.terminated = true;
    await new Promise(resolve => setTimeout(resolve, 200));
    let renderer = trinity.renderer, original = renderer.programs[name], bind = GLU.Program.prototype.bind;
    let results = [];
    for (const label in versions)
    {
        let variant = new GLU.Program('variant', versions[label](original.source));
        if (!variant.finish()) { results.push(`${label}: failed`); continue; }
        renderer.programs[name] = variant;
        let draw = () => { renderer.resetImage(); renderer.render(trinity.solver); };
        draw();
        let queries = [], open = false;
        let end = () => { if (open) gl.endQuery(timer.TIME_ELAPSED_EXT); open = false; };
        GLU.Program.prototype.bind = function()
        {
            end();
            if (this.name == 'variant') { queries.push(gl.createQuery()); gl.beginQuery(timer.TIME_ELAPSED_EXT, queries[queries.length - 1]); open = true; }
            return bind.call(this);
        };
        for (let n=0; n<repeats; ++n) draw();
        end();
        GLU.Program.prototype.bind = bind;
        gl.flush();
        let total = 0.0;
        for (const query of queries)
        {
            while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) await new Promise(resolve => setTimeout(resolve, 2));
            total += gl.getQueryParameter(query, gl.QUERY_RESULT)/1.0e6;
            gl.deleteQuery(query);
        }
        results.push(`${label}: ${(total/repeats).toFixed(2)}`);
        renderer.programs[name] = original;
        variant.dispose();
    }
    return results.join(' | ') + ` (${renderer.image_size.join('x')})`;
}

/** A change for these: write the sizes of the textures into the source, instead of asking for them */
Profile.fixedSizes = function(source)
{
    let bricks = trinity.solver.bricks;
    let vector = v => `ivec3(${v.join()})`;
    return source.replace(/textureSize\(table, 0\)/g, vector(bricks.size)).replace(/textureSize\(pool, 0\)/g, vector(bricks.pools[0].size));
}
