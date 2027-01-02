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
        ms_per_image: +(trinity.image_interval || 0).toFixed(1), workload: +renderer.workload.toFixed(2), image_cost: +trinity.pacer.costOf('picture').toFixed(1), samples: renderer.image_size.join('x'), image: renderer.output_size.join('x'),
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
    // (browsers take up to a second to notice that a page is visible again)
    for (let n=0, last=performance.now(); n<10; ++n)
    {
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (performance.now() - last > 500.0) n = 0;
        last = performance.now();
    }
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

/** What keeps the page waiting? Watches it for some seconds, and lists the calls to WebGL, and some parts of the program, which took the longest */
Profile.stalls = async function(seconds=3.0)
{
    let table = {}, undo = [];
    let watch = (object, name, label) => {
        let original = object[name], own = Object.prototype.hasOwnProperty.call(object, name);
        object[name] = function(...args)
        {
            let start = performance.now();
            let result = original.apply(this, args);
            let time = performance.now() - start;
            let entry = table[label] = table[label] || [0, 0.0, 0.0];
            entry[0]++; entry[1] += time; entry[2] = Math.max(entry[2], time);
            return result;
        };
        undo.push(() => { if (own) object[name] = original; else delete object[name]; });
    };
    for (let name in gl) if (typeof gl[name] == 'function') watch(gl, name, name);
    for (const [type, name] of [[BrickGrid, 'update'], [BrickGrid, 'assign'], [BrickGrid, 'commit'], [Trinity, 'runFrame'], [Trinity, 'advance'], [Trinity, 'draw_film'], [GUI, 'update']])
        watch(type.prototype, name, (type.name || 'Trinity') + '.' + name);
    let rate = await Profile.rate(seconds);
    undo.forEach(f => f());
    return Object.entries(table).sort((a, b) => b[1][1] - a[1][1]).slice(0, 14).map(([name, [count, total, worst]]) => `${name}: ${count} calls, ${total.toFixed(0)} ms, longest ${worst.toFixed(0)}`).join(' | ') + ' || ' + rate;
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

/** Time several pieces of work, in milliseconds. The speed of the GPU goes up and down with how busy it is, so this takes turns, and keeps the best of each */
Profile.race = async function(work, rounds=6)
{
    let timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    let best = {};
    let measure = async (run, repeats) => {
        let query = gl.createQuery();
        gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
        for (let n=0; n<repeats; ++n) run();
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        gl.flush();
        while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) await new Promise(resolve => setTimeout(resolve, 0));
        let time = gl.getQueryParameter(query, gl.QUERY_RESULT)/1.0e6/repeats;
        gl.deleteQuery(query);
        return time;
    };
    for (const label in work) work[label](); // (the driver finishes compiling it)
    let first = Object.values(work)[0], start = performance.now();
    while (performance.now() - start < 400.0) await measure(first, 1);
    for (let n=0; n<rounds; ++n)
        for (const label in work) best[label] = Math.min(best[label] || 1.0e9, await measure(work[label], 2));
    return Object.entries(best).map(([label, time]) => `${label}: ${time.toFixed(2)}`).join(' | ');
}

/**
* Compare versions of one of the kernels of the simulation. This takes one timestep, then runs the kernel again several times with the same arguments for each
* version, given as a function which changes its source. (The simulation has to be started again afterwards)
*/
Profile.variants = async function(name, versions, rounds=6)
{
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
    let args = Profile.captured.args, work = {}, compiled = [], failed = '';
    for (const label in versions)
    {
        let source = versions[label](kernel.source);
        let variant = new kernel.constructor('variant', source, { slab: kernel.slab, fields: kernel.fields, preamble: /void\s+init\s*\(/.test(source) ? 'init();' : '' });
        if (!variant.finish()) { failed += ` ${label} failed`; continue; }
        compiled.push(variant);
        work[label] = () => GLU.complete(variant.jobs(...args));
    }
    let result = await Profile.race(work, rounds);
    compiled.forEach(variant => variant.dispose());
    return result + failed + ` (${trinity.solver.bricks ? trinity.solver.bricks.stored : 0} bricks)`;
}

/** The same for one of the programs which draw the picture (but this includes everything else which is done for each image) */
Profile.pictures = async function(name, versions, rounds=6)
{
    trinity.cancel_job();
    trinity.terminated = true;
    await new Promise(resolve => setTimeout(resolve, 200));
    let renderer = trinity.renderer, original = renderer.programs[name], work = {}, compiled = [], failed = '';
    let draw = () => { renderer.resetImage(); renderer.render(trinity.solver); };
    for (const label in versions)
    {
        let variant = new GLU.Program('variant', versions[label](original.source));
        if (!variant.finish()) { failed += ` ${label} failed`; continue; }
        compiled.push(variant);
        work[label] = () => { renderer.programs[name] = variant; renderer.sample_index = 101; draw(); renderer.programs[name] = original; }; // (an odd number, to leave out the indirect light)
    }
    let result = await Profile.race(work, rounds);
    compiled.forEach(variant => variant.dispose());
    return result + failed + ` (${renderer.image_size.join('x')})`;
}

/** Show a vertical slice through the sparse grid on top of the page, one pixel for each voxel (or just part of it)
*   @param {string} which - 'look' or 'smoke'
*   @param {number} channel
*   @param {number} z     - which slice, as a fraction of the depth of the domain
*   @param {number[]} [region] - [left, bottom, width, height] in voxels
*   @param {number} [zoom] */
Profile.slice = function(which, channel, z=0.5, region=null, zoom=1)
{
    let bricks = trinity.solver.bricks, scale = bricks.scale, N = trinity.solver.N.map(n => n*scale);
    let [left, bottom, width, height] = region || [0, 0, N[0], N[1]];
    let texture = (which == 'look') ? bricks.look : bricks.pools[0];
    let k = Math.floor(z*N[2]), bz = Math.floor(k/16);
    let values = new Float32Array(width*height).fill(NaN);
    let fbo = gl.createFramebuffer(), texels = new Float32Array(4*256);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    for (let by=Math.floor(bottom/16); by*16<bottom+height; ++by)
        for (let bx=Math.floor(left/16); bx*16<left+width; ++bx)
        {
            let n = 4*(bx + bricks.size[0]*(by + bricks.size[1]*bz));
            if (!bricks.current[n + 3]) continue;
            let level = bricks.current[n + 3] - 1; // (see shaders/bricks.glsl)
            let tile = [bx, by, bz].map((b, a) => bricks.current[n + a]*18 + 1 - (b >> level)*16);
            gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture.glName, 0, tile[2] + (k >> level));
            gl.readPixels(tile[0] + (16*bx >> level), tile[1] + (16*by >> level), 16, 16, gl.RGBA, gl.FLOAT, texels);
            for (let j=0; j<16; ++j)
                for (let i=0; i<16; ++i)
                {
                    let x = 16*bx + i - left, y = 16*by + j - bottom;
                    if (x >= 0 && y >= 0 && x < width && y < height) values[y*width + x] = texels[4*(16*(j >> level) + (i >> level)) + channel];
                }
        }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    let sorted = values.filter(v => !isNaN(v)).sort(), low = sorted[Math.floor(0.01*sorted.length)], high = sorted[Math.floor(0.99*sorted.length)];
    let canvas = document.getElementById('slice') || document.body.appendChild(Object.assign(document.createElement('canvas'), { id: 'slice' }));
    canvas.width = width; canvas.height = height;
    canvas.style = `position: fixed; left: 0; top: 0; z-index: 1000; width: ${width*zoom}px; height: ${height*zoom}px; image-rendering: pixelated; background: #204`;
    let image = new ImageData(width, height);
    values.forEach((v, n) => {
        let p = 4*((height - 1 - Math.floor(n/width))*width + n % width);
        let c = isNaN(v) ? [40, 0, 80] : Array(3).fill(255*Math.pow(Math.min(1.0, Math.max(0.0, (v - low)/(high - low))), 0.6));
        image.data.set([...c, 255], p);
    });
    canvas.getContext('2d').putImageData(image, 0, 0);
    return `from ${low} to ${high}`;
}

/** Show pictures of several moments next to each other, on top of the page. Keeps waiting for each of them, or gives up after some seconds */
Profile.film = async function(times, columns=3, seconds=40.0)
{
    trinity.automatic_quality = false;
    let sheet = document.getElementById('profile-film') || document.body.appendChild(document.createElement('canvas'));
    sheet.id = 'profile-film';
    sheet.width = window.innerWidth;
    sheet.height = window.innerHeight;
    sheet.style = 'position: fixed; left: 0; top: 0; z-index: 10000; background: black;';
    let context = sheet.getContext('2d');
    let source = trinity.render_canvas;
    let w = sheet.width/columns, h = Math.min(w*source.height/source.width, sheet.height/Math.ceil(times.length/columns));
    w = h*source.width/source.height;
    let start = performance.now();
    for (let n=0; n<times.length; ++n)
    {
        while (trinity.solver.shown_time < times[n] && performance.now() - start < 1000.0*seconds) await new Promise(resolve => setTimeout(resolve, 5));
        if (!trinity.picture) trinity.renderer.display(!trinity.solver.paused);
        let [x, y] = [(n % columns)*w, Math.floor(n/columns)*h];
        context.drawImage(source, x, y, w, h);
        context.fillStyle = 'white';
        context.font = '14px sans-serif';
        context.fillText(trinity.solver.shown_time.toFixed(2) + ' s', x + 8, y + 18);
    }
    return Profile.state();
}

/** Start the scene again with some of its parameters changed */
Profile.restart = function(parameters={})
{
    Object.assign(trinity.solver.uniforms_user, parameters);
    trinity.restartSim();
}

/** Wait until the scene is ready, then start it (if it waits for the start button) */
Profile.start = async function(seconds=30.0)
{
    let start = performance.now();
    let busy = () => trinity.compiling || !trinity.solver.textures || (trinity.solver.paused && (trinity.rehearsal_due || trinity.rehearsing));
    while (busy() && performance.now() - start < 1000.0*seconds) await new Promise(resolve => setTimeout(resolve, 50));
    if (trinity.solver.paused) trinity.pauseSimToggle();
    return `ready after ${((performance.now() - start)/1000.0).toFixed(1)} s`;
}

/** Which programs took the longest to compile? (If the address has ?cold) */
Profile.compiling = async function(seconds=40.0, count=14)
{
    let start = performance.now();
    while (!trinity.solver || !trinity.solver.textures && performance.now() - start < 1000.0*seconds) await new Promise(resolve => setTimeout(resolve, 50));
    while (GLU.cold.some(program => !program.took) && performance.now() - start < 1000.0*seconds) await new Promise(resolve => setTimeout(resolve, 50));
    let ready = GLU.cold.filter(program => program.took);
    let last = Math.max(...ready.map(program => program.started + program.took));
    return `${ready.length} of ${GLU.cold.length} programs were ready after ${(last/1000.0).toFixed(1)} s: ` + ready.sort((a, b) => b.took - a.took).slice(0, count)
           .map(program => `${program.name} ${(program.took/1000.0).toFixed(1)}`).join(', ') + '; still waiting for ' + GLU.cold.filter(program => !program.took).map(program => program.name).join(', ');
}

/** Browsers slow down the timers of pages which can't be seen. This replaces them, so that the tests also work then */
Profile.background = function()
{
    let channel = new MessageChannel(), queue = [];
    channel.port1.onmessage = () => {
        let now = performance.now();
        let due = queue.filter(entry => entry.at <= now);
        queue = queue.filter(entry => entry.at > now);
        for (const { call } of due) try { call(now); } catch (e) { console.error(e); }
        if (queue.length) channel.port2.postMessage(0);
    };
    window.setTimeout = (call, delay=0) => { queue.push({ call: call, at: performance.now() + delay }); if (queue.length == 1) channel.port2.postMessage(0); return 0; };
    window.requestAnimationFrame = call => window.setTimeout(call, 15);
}

/** Start a scene and film it, without waiting for it to finish. Then call Profile.filmed, more than once if it takes too long */
Profile.record = function(times, columns=3, seconds=120.0)
{
    Profile.background();
    trinity.gui.toggleHide();
    Profile.result = null;
    (async () => { let ready = await Profile.start(60); Profile.result = ready + ' ' + await Profile.film(times, columns, seconds); })();
}

Profile.filmed = async function(seconds=40.0)
{
    let start = performance.now();
    while (!Profile.result && performance.now() - start < 1000.0*seconds) await new Promise(resolve => setTimeout(resolve, 100));
    return Profile.result || 'still going: ' + Profile.state();
}

/** Run a scene up to some moment, then pause and draw that as well as possible. Then call Profile.filmed, as above */
Profile.still = function(time, seconds=3.0)
{
    Profile.background();
    trinity.gui.toggleHide();
    Profile.result = null;
    (async () => {
        let ready = await Profile.start(60);
        await Profile.until(time, 120);
        if (!trinity.solver.paused) trinity.pauseSimToggle();
        await new Promise(resolve => setTimeout(resolve, 1000.0*seconds));
        Profile.result = ready + ' ' + Profile.state();
    })();
}
