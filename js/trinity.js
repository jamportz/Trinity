
/**
* Trinity is the global object providing access to all functionality in the system.
* @constructor
* @param {CodeMirror} editor - code editor for the user's GLSL programs
*/

var trinity;

var Trinity = function(editor)
{
    trinity = this;
    window.trinity = this;

    // The user's GLSL programs
    this.editor = editor;
    this.errors = [];
    this.editor_docs = {};
    for (const name of Trinity.program_names)
        this.editor_docs[name] = CodeMirror.Doc('', "x-shader/x-fragment");
    this.editor.swapDoc(this.editor_docs['common']);

    this.view = document.getElementById("view");

    // Setup THREE.js orbit camera
    this.camera = new THREE.PerspectiveCamera(45, 1.0, 1.0, 20000);
    this.camera.up.set(0, 1, 0);
    this.camera.position.set(1, 1, 1);
    this.camControls = new THREE.OrbitControls(this.camera, this.view);
    this.camControls.zoomSpeed = 2.0;
    this.camControls.keyPanSpeed = 100.0;
    this.camControls.addEventListener('change', () => this.camera_dirty());

    this.create_graphics();
    this.presets = new Presets();
    this.preset_selection = 'None';
    this.io = new VolumeIO();
    this.recorder = new Recorder();
    this.gui = new GUI(window.innerWidth >= 1200 && !GLU.handheld); // (otherwise the settings would hide too much of the picture)

    // Recompile (only) once the user pauses typing
    this.loading = false;
    this.editor.on("change", () => {
        if (this.loading) return;
        clearTimeout(this.compile_timer);
        this.compile_timer = setTimeout(() => this.start_compiling(), 300);
    });

    window.addEventListener('resize', this, false);
    window.addEventListener('keydown', this, false);
    window.addEventListener('pagehide', this, false);
    document.addEventListener('visibilitychange', this, false);

    this.choose_quality();
    this.resize();

    // Load the preset named in the URL, if any
    if (!this.load_url(window.location.href))
        this.presets.load_preset(this.presets.get_default());
}

/** Make everything which lives on the graphics card */
Trinity.prototype.create_graphics = function()
{
    this.render_canvas = GLU.canvas;
    this.render_canvas.addEventListener('webglcontextlost', this, false);
    this.pacer = new GLU.Pacer(Trinity.LATENCY);
    this.step = null;       // the timestep being worked out, and
    this.picture = null;    // the picture being drawn, if nothing is moving (see advance)
    this.solver = new Solver();
    this.solver.most_substeps = 20;
    this.solver.hold = () => this.keep_waiting();
    this.renderer = new Renderer();
}

Trinity.LATENCY = 14.0; // how much work to keep ready for the GPU, in milliseconds

// The names of the user's GLSL programs. Their position in this list (starting from 1) identifies them in compiler errors.
Trinity.program_names = ['common', 'initial', 'inject', 'influence', 'collide', 'render'];

/**
* Returns the current version number of the Trinity system, in the format [1, 2, 3] (i.e. major, minor, patch version)
*  @returns {Array}
*/
Trinity.prototype.getVersion = function()
{
    return [2, 0, 0];
}

/** Access to the GUI object
*  @returns {GUI} */
Trinity.prototype.getGUI = function() { return this.gui; }

/** @returns {Renderer} */
Trinity.prototype.getRenderer = function() { return this.renderer; }

/** @returns {Solver} */
Trinity.prototype.getSolver = function() { return this.solver; }

/** @returns {Recorder} */
Trinity.prototype.getRecorder = function() { return this.recorder; }

/** @returns {THREE.PerspectiveCamera} */
Trinity.prototype.getCamera = function() { return this.camera; }

/** @returns {THREE.OrbitControls} */
Trinity.prototype.getCameraControls = function() { return this.camControls; }

/** @returns {WebGL2RenderingContext} */
Trinity.prototype.getGLContext = function() { return GLU.gl; }


///////////////////////////////////////////////////////////////
// Camera logic
///////////////////////////////////////////////////////////////

/** Move the camera to a standard view of the whole volume */
Trinity.prototype.resetCam = function()
{
    let domain = this.solver.getDomain();
    let c = domain.boundsCenter;
    let size = Math.max(...domain.L);
    this.camera.position.set(c[0] + 0.9*size, c[1] + 0.35*size, c[2] + 1.6*size);
    this.camControls.target.set(c[0], c[1], c[2]);
    this.camControls.update();
    this.camera_dirty();
}

/** As the domain expands, pull the camera back in proportion, so that the volume stays the same apparent size */
Trinity.prototype.follow_domain = function()
{
    let domain = this.solver.getShownDomain();
    let ratio = domain.cameraScale/(this.followed_scale || 1.0);
    this.followed_scale = domain.cameraScale;
    let turn = this.turn_at(this.solver.shown_time || 0.0);
    let turned = turn.some((x, a) => x != this.followed_turn[a]);
    if (ratio == 1.0 && !turned) return;
    let fixed = new THREE.Vector3(...domain.boundsMin.map((x, a) => x + domain.anchor[a]*domain.L[a]));
    for (const point of [this.camera.position, this.camControls.target])
        point.sub(fixed).multiplyScalar(ratio).add(fixed);
    if (turned) this.camControls.target.add(new THREE.Vector3(...turn.map((x, a) => domain.cameraScale*(x - this.followed_turn[a]))));
    this.followed_turn = turn;
    this.camControls.update();
}

/** How far the point which the camera looks at should have moved by a given time, in scenes with a setting for that (see Solver.defaults.watch) */
Trinity.prototype.turn_at = function(time)
{
    let moves = this.solver.settings.watch;
    if (!moves || !moves.length) return [0.0, 0.0, 0.0];
    let n = moves.findIndex(move => move[0] > time);
    if (n == 0) return moves[0].slice(1);
    if (n < 0) return moves[moves.length - 1].slice(1);
    let [before, after] = [moves[n-1], moves[n]];
    let [earlier, later] = [moves[n-2] || before, moves[n+1] || after];
    let step = after[0] - before[0];
    let f = (time - before[0])/step;
    let slope = (p, q, a) => step*(q[a] - p[a])/(q[0] - p[0]);
    return [1, 2, 3].map(a => (1.0 + f*f*(2.0*f - 3.0))*before[a] + f*f*(3.0 - 2.0*f)*after[a] + f*(1.0 - f)*((1.0 - f)*slope(earlier, after, a) - f*slope(before, later, a)));
}


///////////////////////////////////////////////////////////////
// App state management
///////////////////////////////////////////////////////////////

Trinity.prototype.get_state = function()
{
    // The camera is saved as it would be at time zero, i.e. before following any expansion of the domain
    let domain = this.solver.getShownDomain();
    let scale = this.followed_scale || 1.0;
    let fixed = domain.boundsMin.map((x, a) => x + domain.anchor[a]*domain.L[a]);
    let initial = p => p.toArray().map((x, a) => fixed[a] + (x - fixed[a])/scale - ((p === this.camControls.target) ? this.followed_turn[a] : 0.0));

    let editor_state = {};
    for (const name of Trinity.program_names)
        editor_state[name + '_glsl'] = this.getGlsl(name);

    return {
        RENDERER_STATE:   this.renderer.settings,
        SOLVER_STATE:     this.solver.settings,
        SIMULATION_STATE: this.gui.getParameters(),
        CAMERA_STATE:     { pos: initial(this.camera.position), tar: initial(this.camControls.target),
                            near: this.camera.near, far: this.camera.far, fov: this.scene_fov },
        NAME:             this.preset_selection,
        EDITOR_STATE:     editor_state
    };
}

/** Load a complete description of a scene, in the form returned by get_state. Returns whether it was valid. */
Trinity.prototype.load_state = function(state)
{
    for (const key of ['CAMERA_STATE', 'EDITOR_STATE', 'RENDERER_STATE', 'SOLVER_STATE', 'SIMULATION_STATE'])
        if (!(key in state)) return false;

    // Real cities have to be downloaded first (by which time the user might have chosen something else)
    this.requested = state;
    let city = state.SOLVER_STATE.structure;
    if (city && !City.isReady(city))
    {
        this.fetch_city(city).then(() => { if (this.requested === state) this.load_state(state); }, e => this.notify(e.message, true));
        return true;
    }

    this.cancel_job();
    this.loading = true;

    for (const name of Trinity.program_names)
        this.editor_docs[name].setValue(state.EDITOR_STATE[name + '_glsl'] || '');

    this.renderer.settings = Object.assign(Renderer.defaultSettings(), state.RENDERER_STATE);
    this.solver.settings   = Object.assign({}, Solver.defaults, state.SOLVER_STATE);
    this.solver.initial_state = null;
    this.solver.allocate();
    this.solver.paused = false;
    this.gui.setParameters(Object.assign({}, state.SIMULATION_STATE));

    let C = state.CAMERA_STATE;
    this.camera.near = C.near || 1.0;
    this.camera.far  = C.far || 20000.0;
    this.scene_fov   = C.fov || 45.0;
    this.update_projection();
    this.solver.restart();
    this.followed_scale = 1.0;
    this.followed_turn = [0.0, 0.0, 0.0];
    this.camera.position.fromArray(C.pos);
    this.camControls.target.fromArray(C.tar);
    this.camControls.update();

    this.loading = false;
    this.start_compiling();
    this.renderer.resetLighting();
    this.show_start();
    this.gui.sync();
    return true;
}

/** Make sure that the map of a city has been downloaded */
Trinity.prototype.fetch_city = async function(description)
{
    if (City.isReady(description)) return;
    this.notify(`Loading the map of ${City.title(description)}…`);
    await City.fetch(description);
    this.notify('');
}

/** Put a different city in the current scene, given its description (see City.fromDescription) */
Trinity.prototype.load_city = async function(description)
{
    let S = this.solver.settings;
    description = Object.assign({ width: S.structure.width, voxel: S.structure.voxel }, description);
    let current = this.requested;
    await this.fetch_city(description);
    if (this.requested !== current) return;
    this.cancel_job();
    S.structure = description;
    let preset = Presets.table[this.preset_selection];
    if (preset && preset.explode && S.explosion)
    {
        // (each city has its own camera)
        this.choose_explosion(S.explosion);
        return;
    }
    this.solver.allocate();
    this.restartSim();
    this.gui.refresh();
}

/** Put a different one of the historical explosions in the current scene (see js/presets/nuclear.js) */
Trinity.prototype.choose_explosion = function(name)
{
    let preset = Presets.table[this.preset_selection];
    if (!preset || !preset.explode) return;
    let state = this.get_state();
    let city = state.SOLVER_STATE.structure;
    let fitted = JSON.parse(JSON.stringify(preset.explode(name, city || undefined)));
    Object.assign(state.SOLVER_STATE, fitted.solver, city ? { structure: city } : {});
    Object.assign(state.SIMULATION_STATE, fitted.bomb);
    for (const key of ['sunLongitude', 'turbidity', 'air']) state.RENDERER_STATE[key] = fitted.renderer[key];
    state.CAMERA_STATE = fitted.camera;
    this.load_state(JSON.parse(JSON.stringify(state)));
}

/** Some scenes wait for the user to set them off. Show what they look like before that (see frameJobs) */
Trinity.prototype.show_start = function()
{
    this.start_when_ready = false;
    this.unprepared = this.solver.settings.start_paused && !this.recorder.active;
    if (!this.unprepared) return;
    this.solver.paused = true;
    this.update_resolution_scale();
}

/** Load one of the built-in scenes, and put it in the address of the page so that it can be shared */
Trinity.prototype.choose_preset = function(name)
{
    if (!this.presets.load_preset(name)) return;
    let url = new URL(window.location.href);
    url.searchParams.set('preset', name);
    try { window.history.replaceState(null, '', url); } catch (e) {} // (not allowed when opened from a file)
}

/** Let the user choose a file to open */
Trinity.prototype.open_file = function()
{
    let input = document.createElement('input');
    input.type = 'file';
    input.accept = '.vdb,.json';
    input.onchange = () => { if (input.files[0]) this.load_file(input.files[0]); };
    input.click();
}

/** Open a volume or scene */
Trinity.prototype.load_file = async function(file)
{
    this.gui.show('export', false);
    if (/\.vdb$/i.test(file.name)) return this.io.open(file);
    let state = null;
    try { state = JSON.parse(await file.text()); } catch (e) {}
    if (state) this.preset_selection = state.NAME || file.name.replace(/\.json$/i, '');
    if (state && this.load_state(state)) this.notify('Opened ' + file.name);
    else this.notify(file.name + ' is not a scene or a volume', true);
}

Trinity.prototype.save_scene = function()
{
    let blob = new Blob([JSON.stringify(this.get_state())], {type: 'application/json'});
    Trinity.download(blob, `${this.io.scene_slug()}.json`);
}

Trinity.prototype.load_url = function(url)
{
    let preset_name = new URL(url).searchParams.get('preset');
    if (!preset_name) return false;
    return this.presets.load_preset(preset_name.replace(/^"|"$/g, ''));
}

/** Offer some data to the user as a file */
Trinity.download = function(blob, filename)
{
    let link = document.createElement('a');
    link.download = filename;
    link.href = URL.createObjectURL(blob);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}


///////////////////////////////////////////////////////////////
// user code management
///////////////////////////////////////////////////////////////

Trinity.prototype.getDoc = function(program_name)
{
    return this.editor_docs[program_name] || null;
}

Trinity.prototype.getGlsl = function(program_name)
{
    let doc = this.editor_docs[program_name];
    return doc ? doc.getValue() : '';
}

/** The source of several user programs one after the other, annotated so that the compiler reports
*   errors with the line number within the relevant program. */
Trinity.prototype.getProgramGlsl = function(program_names)
{
    let glsl = '';
    for (const name of program_names)
        glsl += `\n#line 1 ${1 + Trinity.program_names.indexOf(name)}\n${this.getGlsl(name)}\n`;
    return glsl + '\n#line 1 0\n';
}

/** Start to compile the programs, after something they depend on has changed. The simulation carries on once they are ready (see advance) */
Trinity.prototype.start_compiling = function()
{
    this.cancel_job();
    this.errors = [];
    this.compiling = true;
    this.preparing = true;
    this.compile_started = performance.now();
    this.solver.compileShaders();
    this.renderer.compileShaders();
}

Trinity.prototype.shaders_ready = function() { return this.solver.shadersReady() && this.renderer.shadersReady(); }

/** How many of the programs are ready, and how many are there? */
Trinity.prototype.compile_progress = function()
{
    let programs = [Multigrid.kernels, this.solver.new_kernels, this.renderer.new_kernels, this.renderer.new_programs].flatMap(table => Object.values(table));
    return [programs.filter(program => program.isReady()).length, programs.length];
}

Trinity.prototype.finish_compiling = function()
{
    if (!this.compiling) return;
    this.compiling = false;
    this.solver.finishShaders();
    if (this.solver.compiled_successfully) this.renderer.finishShaders();
    this.rehearsal_due = this.solver.settings.start_paused;
    this.show_errors();
    console.log(`[Trinity] compiled in ${((performance.now() - this.compile_started)/1000).toFixed(1)} s`);
}

/** Do this without waiting for the browser, which freezes the page until it is done */
Trinity.prototype.compile = function()
{
    this.start_compiling();
    this.finish_compiling();
}

/** Wait until it is done */
Trinity.prototype.compiled = async function()
{
    while (this.compiling && !this.shaders_ready()) await new Promise(resolve => setTimeout(resolve, 10));
    this.finish_compiling();
}

Trinity.prototype.compile_error = function(shader_name, shader_type, log)
{
    // Messages have the form  ERROR: <index of program>:<line number>: message
    for (const message of (log || '').split('\n'))
    {
        let m = /ERROR:\s*(\d+):(\d+):\s*(.*)/.exec(message);
        if (!m) continue;
        let program = Trinity.program_names[parseInt(m[1]) - 1];
        this.errors.push(program ? `${program}, line ${m[2]}: ${m[3]}`
                                 : `in the ${shader_name} shader, line ${m[2]}: ${m[3]}`);
    }
    if (!this.errors.length) this.errors.push(`${shader_name} ${shader_type} shader: ${log}`);
    console.warn('[Trinity]', shader_name, shader_type, log);
}

Trinity.prototype.link_error = function(shader_name, log)
{
    this.errors.push(`${shader_name}: ${log}`);
    console.warn('[Trinity] link error', shader_name, log);
}

Trinity.prototype.show_errors = function()
{
    this.gui.showErrors(this.errors);
}


///////////////////////////////////////////////////////////////
// Simulation controls
///////////////////////////////////////////////////////////////

Trinity.prototype.pauseSimToggle = function()
{
    if (this.rehearsal_due && this.solver.paused && this.solver.frame == 0 && !this.recorder.active)
    {
        // If it started now it would keep stopping, so finish getting ready first (see pictureJobs)
        this.start_when_ready = !this.start_when_ready;
        this.notify(this.start_when_ready ? 'Getting ready…' : '');
        return;
    }
    this.stop_rehearsing();
    this.solver.pauseToggle();
    this.update_resolution_scale();
}

Trinity.prototype.restartSim = function()
{
    this.cancel_job();
    this.solver.restart();
    this.follow_domain();
    this.renderer.resetLighting();
    if (this.solver.paused) this.pauseSimToggle();
    this.show_start();
}

/** Is there anything to simulate and draw yet? This also starts to use newly compiled programs, once they are ready */
Trinity.prototype.is_ready = function()
{
    if (this.terminated || !this.solver.textures) return false; // (the map of a city could still be loading)
    if (this.compiling)
    {
        if (!this.shaders_ready()) return false;
        this.finish_compiling();
    }
    return this.solver.compiled_successfully && this.renderer.compiled_successfully;
}

/** Is the simulation running, for someone to watch as it goes along? */
Trinity.prototype.is_live = function() { return !this.solver.paused && !this.recorder.active; }

/**
* The simulation and the picture go at different speeds.
*
* One timestep after another is worked out in the background. Meanwhile, the picture shows the gas on its way from one completed state to the next (see
* Solver.show). Each timestep is meant to last for a fixed time on screen. If it takes longer than that to work out the next one, the film plays
* more slowly, rather than in jumps. This moves the film on to the present, and works out how fast it should go.
*/
Trinity.prototype.advance_film = function(now)
{
    let solver = this.solver;
    let elapsed = Math.min(250.0, now - (this.film_at || now));
    this.film_at = now;
    this.renderer.pace = Math.max(0.1, elapsed/33.3);
    if (!this.is_live() || this.io.busy || solver.frame == 0) { this.shown_frame = solver.frame; this.film_time = solver.shown_time; return; }
    if (solver.frame != this.shown_frame)
    {
        // Another step was completed
        if (solver.frame < this.shown_frame || !(this.film_time >= solver.previous_time)) this.film_time = solver.previous_time;
        this.shown_frame = solver.frame;
        let seconds = solver.haste/(solver.settings.pace || Trinity.PACE);
        this.film_speed = (solver.time - solver.previous_time)/Math.max(seconds, 1.05*(this.step_time || 0.0));
    }
    this.film_step = this.film_speed*elapsed/1000.0;
    this.film_time = Math.min(this.film_time, solver.time) + this.film_step;
    solver.show(this.film_time);
    this.follow_domain();
}

Trinity.PACE = 12.0; // number of timesteps per second on screen, unless the scene has a setting for it

/** Work for the GPU: one timestep, then (only when recording) draw it properly and save the picture */
Trinity.prototype.stepJobs = function*()
{
    let started = performance.now();
    this.interrupted = false;
    this.solver.ready_at = 0;
    this.unprepared = false;
    yield* this.solver.stepJobs();
    this.solving = false;
    this.render_dirty();
    this.pacer.latency = this.recorder.active ? 40.0 : Trinity.LATENCY;
    if (this.recorder.active)
    {
        this.follow_domain();
        for (let n=this.recorder.samplesWanted(); n>0; --n) yield* this.renderer.renderJobs(this.solver);
        this.recorder.onFrame();
        return;
    }
    yield* this.renderer.lightJobs(this.solver);
    if (!this.interrupted) this.measure_speed((this.solver.ready_at || performance.now()) - started);
}

/** Work for the GPU while nothing is moving: show what the scene looks like before the start, or add to the quality of the picture */
Trinity.prototype.pictureJobs = function*()
{
    if (this.unprepared)
    {
        yield* this.solver.prepareJobs();
        this.unprepared = false;
        this.render_dirty();
    }
    else if (this.rehearsal_due && this.solver.frame == 0 && (this.renderer.spp >= 12 || this.start_when_ready))
    {
        // Graphics drivers only finish compiling the programs when they are first used, which would keep the user waiting after starting the simulation.
        // So go through two timesteps while there is nothing else to do, then put everything back. (If it starts with a blast, the second one is what comes after that)
        this.rehearsing = this.solver.rehearsing = true;
        for (let n=0; n<2; ++n)
        {
            yield* this.solver.stepJobs();
            yield* this.renderer.lightJobs(this.solver);
        }
        yield* this.renderer.renderJobs(this.solver, true);
        this.solver.restart();
        yield* this.solver.prepareJobs();
        this.rehearsing = this.solver.rehearsing = false;
        this.rehearsal_due = false;
        let samples = this.renderer.spp;
        this.renderer.resetLighting();
        this.renderer.spp = samples; // (what was drawn so far is still right)
        if (!this.start_when_ready) return;
        this.start_when_ready = false;
        this.notify('');
        this.solver.paused = false;
        this.update_resolution_scale();
        return;
    }
    yield* this.renderer.renderJobs(this.solver);
}

/** The user has done something, so leave this until later */
Trinity.prototype.stop_rehearsing = function()
{
    if (!this.rehearsing) return;
    this.rehearsing = this.solver.rehearsing = false;
    this.picture = null;
    this.solver.restart();
    this.unprepared = true;
}

/** Keep track of how long it takes to work out each timestep. If that is far too long, use a lower resolution, unless the user chose this one */
Trinity.prototype.measure_speed = function(milliseconds)
{
    this.steps_timed = (this.steps_timed || 0) + 1;
    if (this.steps_timed <= 4) return; // (the first few are slow, while the driver finishes compiling the shaders)
    if (this.step_time) milliseconds = Math.min(milliseconds, 3000.0*this.step_time + 30.0); // (the film should not slow down much because of a single delay)
    this.step_time = this.step_time ? 0.8*this.step_time + 0.2*milliseconds/1000.0 : milliseconds/1000.0;
    if (this.steps_timed > 16 && this.step_time > GUI.SLOWEST && this.automatic_quality && this.quality_level > 0)
    {
        this.notify('This is running slowly, so using a lower resolution');
        setTimeout(() => this.set_quality_level(this.quality_level - 1, true), 0);
    }
}

/** Abandon any work in progress, before changing something it depends on */
Trinity.prototype.cancel_job = function()
{
    this.stop_rehearsing();
    this.step = null;
    this.picture = null;
    this.solving = false;
}

/** Draw the current moment of the film, as long as the GPU is keeping up */
Trinity.prototype.draw_film = function(now)
{
    let solver = this.solver;
    if (solver.frame == 0) return;
    this.images = (this.images || []).filter(image => {
        if (gl.clientWaitSync(image.fence, 0, 0) == gl.TIMEOUT_EXPIRED) return true;
        gl.deleteSync(image.fence);
        return false;
    });

    // (leave more time for the simulation, if it needs all it can get)
    let interval = now - (this.drawn_at || 0.0);
    let cost = this.pacer.costOf('picture');
    if (this.images.length > 1 || interval < Math.max(2.5*cost, this.pacer.holding ? 12.0 : 28.0)) return;
    this.drawn_at = now;
    this.renderer.pace = Math.min(3.0, interval/33.3);
    this.renderer.resetImage();
    this.pacer.repeat('picture', () => this.renderer.render(solver));
    this.images.push({ fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) });
    gl.flush();

    // Take fewer samples if they leave too little time for the simulation, when there are 30 images per second
    this.image_interval = this.image_interval ? 0.95*this.image_interval + 0.05*Math.min(200.0, interval) : interval;
    let share = cost/33.3, most = this.pacer.holding ? 0.8 : 0.4;
    if (share > 1.1*most) this.renderer.workload = Math.max(0.5, 0.985*this.renderer.workload);
    else if (share < 0.9*most) this.renderer.workload = Math.min(1.0, 1.005*this.renderer.workload);
}

/** Give the GPU more of the work in the background to do, if it is ready. Returns whether to call this again soon, rather than waiting for the next frame */
Trinity.prototype.advance = function()
{
    if (!this.is_ready()) return false;

    // (any step in progress has to be completed before saving the state)
    let simulate = !this.solver.paused && !this.io.busy;
    if (simulate && !this.step) { this.step = this.stepJobs(); this.solving = true; }
    let which = (this.step && (simulate || this.io.busy)) ? 'step' : 'picture';
    if (which == 'picture' && !this.picture)
    {
        if (simulate || (!this.unprepared && this.renderer.isFinished(this.solver))) return false;
        this.picture = this.pictureJobs();
    }
    if (!this.pacer.ready()) return true;
    if (!this.pacer.advance(this[which])) return !this.pacer.holding;
    this[which] = null;
    if (this.preparing)
    {
        console.log(`[Trinity] started after ${((performance.now() - this.compile_started)/1000).toFixed(1)} s`);
        if (this.preparing == 'slowly') this.notify('');
        this.preparing = false;
    }
    return true;
}

/** Called each time the browser is ready to draw */
Trinity.prototype.runFrame = function()
{
    if (this.terminated) return false;
    let now = performance.now();
    if (this.solver.paused || now - (this.ran_at || now) > 500.0) this.interrupted = true; // (so the time taken by this step is not typical. The page may have been hidden)
    this.ran_at = now;
    if (this.preparing === true && now - this.compile_started > 800.0)
    {
        this.preparing = 'slowly';
        this.notify('Preparing this scene…');
    }
    if (this.preparing == 'slowly' && this.compiling && this.solver.textures && !(now - this.progress_at < 250.0))
    {
        this.progress_at = now;
        let [done, total] = this.compile_progress();
        document.getElementById('notification').textContent = `Preparing this scene (${done} of ${total})…`;
    }
    if (this.is_ready())
    {
        // If the next step is ready, and it is time to show it, then start to
        this.advance_film(now);
        if (this.step && this.pacer.holding && this.is_live() && !this.keep_waiting())
        {
            this.advance();
            this.advance_film(now);
        }
        if (this.is_live() && !this.io.busy) this.draw_film(now);
    }
    let again = this.advance();
    this.gui.update();
    this.report();
    return again;
}

/** Should the next state, which is ready, wait until the film gets to the end of the last step? */
Trinity.prototype.keep_waiting = function()
{
    if (!this.is_live() || this.io.busy || this.solver.frame == 0) return false;
    return this.film_time + 0.5*(this.film_step || 0.0) < this.solver.time;
}

/** Call once, to start everything going */
Trinity.prototype.run = function()
{
    // Between frames, keep feeding the GPU as it catches up. (Timers can't be relied on to take less than about 4 ms, which is too long if the
    // GPU is waiting for the next part of a step, which depends on the last. So then use messages instead)
    let channel = new MessageChannel();
    let feed = () => {
        this.feeding = false;
        if (this.advance()) feedLater();
    };
    let feedLater = () => {
        if (this.feeding) return;
        this.feeding = true;
        if (this.pacer.waiting && !GLU.handheld) channel.port2.postMessage(0);
        else setTimeout(feed, 1);
    };
    channel.port1.onmessage = feed;
    let frame = () => {
        try { if (this.runFrame()) feedLater(); }
        finally
        {
            // Browsers stop drawing pages which are hidden, but a recording should carry on
            if (document.hidden && this.recorder.active) VolumeIO.pause().then(frame);
            else requestAnimationFrame(frame);
        }
    };
    frame();
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.recorder.active) VolumeIO.pause().then(() => this.runFrame()); });
}

/** Call when anything which affects the appearance of the volume has changed */
Trinity.prototype.render_dirty = function()
{
    this.stop_rehearsing();
    this.renderer.reset();
}

/** Call when only the camera has changed */
Trinity.prototype.camera_dirty = function()
{
    if (!this.start_when_ready) this.stop_rehearsing();
    this.camera_moved = true;
    if (this.renderer) this.renderer.resetImage();
}


///////////////////////////////////////////////////////////////
// Quality
///////////////////////////////////////////////////////////////

/** Remember something about this machine between visits (this does nothing if the browser does not allow it) */
Trinity.remember = function(key, value)
{
    try
    {
        if (value === undefined) return window.localStorage.getItem('trinity.' + key);
        if (value === null) window.localStorage.removeItem('trinity.' + key);
        else window.localStorage.setItem('trinity.' + key, String(value));
    }
    catch (e) {}
    return null;
}

/** Choose a resolution which this machine is likely to cope with (see GUI.resolutions) */
Trinity.prototype.choose_quality = function()
{
    let saved = Trinity.remember('quality');
    this.automatic_quality = (saved === null);
    let level = 0;
    if (saved !== null) level = Math.min(GUI.resolutions.length - 1, Math.max(0, Number(saved) || 0));
    else
    {
        this.benchmark = GLU.benchmark();
        while (level + 1 < GUI.resolutions.length && this.benchmark < GUI.resolutions[level + 1].fastest) level++;
        if (GUI.small() || GLU.handheld) level = Math.min(level, 1);
    }

    // If the browser stopped this page while it was running last time, it was probably too much
    try { this.last_crash = JSON.parse(Trinity.remember('running')); } catch (e) {}
    if (this.last_crash && this.last_crash.level >= 0)
    {
        let { level: attempted, images, memory } = this.last_crash;
        level = Math.max(0, Math.min(level, attempted - 1));
        console.warn(`[Trinity] stopped last time after ${images} images at level ${attempted}, using ${memory} MB`);
        let name = (GUI.resolutions[attempted] || {}).name;
        if (attempted > level) setTimeout(() => this.notify(`Using a lower resolution, since "${name}" stopped working last time`), 500);
    }
    this.apply_quality(level);
}

/** Leave a note while running, which is removed when the page closes normally (see choose_quality) */
Trinity.prototype.report = function(finished=false)
{
    let now = performance.now();
    if (!finished && (document.hidden || now - (this.reported || -1.0e9) < 1000.0)) return;
    this.reported = finished ? null : now;
    Trinity.remember('running', finished ? null : JSON.stringify({ level: this.quality_level, images: this.steps_timed || 0, memory: Math.round(GLU.allocatedBytes/1.0e6) }));
}

Trinity.prototype.apply_quality = function(level)
{
    let { quality, detail, memory, shadows } = GUI.resolutions[level];
    if (GLU.handheld) memory *= 0.65;
    this.quality_level = level;
    this.fast_shadows = shadows;
    this.solver.quality = quality;
    this.solver.detail_boost = detail/4;
    this.solver.memory_budget = memory*1.0e9;
    if (!this.automatic_quality) Trinity.remember('quality', level);
    this.steps_timed = 0;
    this.renderer.workload = 1.0;
    this.step_time = 0.0;
}

/** Change the resolution (and start again) */
Trinity.prototype.set_quality_level = function(level, automatic=false)
{
    if (level < 0) return;
    this.cancel_job();
    this.automatic_quality = automatic;
    this.apply_quality(level);
    this.update_resolution_scale();
    this.solver.allocate();
    this.start_compiling();
    this.restartSim();
    this.step_time = 0.0;
}

/** The graphics driver gave up, which usually means that it ran out of memory, or took too long. Start again at a lower resolution */
Trinity.prototype.context_lost = async function()
{
    if (this.terminated) return;
    this.terminated = true;
    let level = this.quality_level;
    let details = `${GUI.resolutions[level].name}, step ${this.solver.frame}, ${Math.round(GLU.allocatedBytes/1.0e6)} MB, ${Math.round(1000.0*(this.step_time || 0.0))} ms, ${GLU.card}`;
    console.warn('[Trinity] the graphics card gave up:', details);
    this.times_lost = (this.times_lost || 0) + 1;
    if (this.times_lost > 3 || this.recorder.active)
    {
        this.report(true);
        GLU.showFailure('The graphics card gave up', `It probably ran out of memory, or took too long over one step. (${details})`, true);
        return;
    }
    this.notify('The graphics card gave up, so starting again at a lower resolution…');
    let state = JSON.parse(JSON.stringify(this.get_state()));
    await new Promise(resolve => setTimeout(resolve, 500));
    await GLU.start('render-canvas');
    this.images = [];
    Multigrid.kernels = null;
    this.io.kernels = {};
    this.cancel_job();
    this.create_graphics();
    this.automatic_quality = true;
    this.apply_quality(Math.max(0, level - 1));
    this.resize();
    this.terminated = false;
    this.load_state(state);
}


///////////////////////////////////////////////////////////////
// Messages
///////////////////////////////////////////////////////////////

/** Show a message to the user, briefly (or if it ends in an ellipsis, until the next one) */
Trinity.prototype.notify = function(message, is_error=false)
{
    let element = document.getElementById('notification');
    if (!element) return;
    if (message) element.textContent = message; // (otherwise, the last one fades away)
    element.className = 'glass visible' + (is_error ? ' error' : '');
    clearTimeout(this.notification_timer);
    if (!message) element.className = 'glass';
    else this.notification_timer = setTimeout(() => { element.className = 'glass'; }, is_error ? 8000 : message.endsWith('…') ? 120000 : 4000);
}


///////////////////////////////////////////////////////////////
// Window and keyboard events
///////////////////////////////////////////////////////////////

Trinity.prototype.resize = function()
{
    let ratio = this.fixed_size ? 1.0 : Math.min(window.devicePixelRatio || 1.0, GLU.handheld ? 1.5 : 2.0);
    let [width, height] = this.fixed_size || [window.innerWidth, window.innerHeight].map(x => Math.max(1, Math.round(x*ratio)));
    this.pixel_ratio = ratio;
    this.render_canvas.width = width;
    this.render_canvas.height = height;
    this.render_canvas.style.objectFit = this.fixed_size ? 'contain' : 'fill';
    this.camera.aspect = width/height;
    this.update_projection();
    this.renderer.width = width;
    this.renderer.height = height;
    this.update_resolution_scale();
}

/** Scenes are framed for a wide window, so show more above and below in a tall one (such as a phone), rather than cutting off the sides */
Trinity.prototype.update_projection = function()
{
    let widen = Math.min(2.0, Math.pow(Math.max(1.0, 1.25/this.camera.aspect), 0.85));
    this.camera.fov = 2.0*Math.atan(widen*Math.tan(0.5*(this.scene_fov || 45.0)*Math.PI/180.0))*180.0/Math.PI;
    this.camera.updateProjectionMatrix();
}

/** Draw at a given size, whatever that of the window (or null to go back to normal) */
Trinity.prototype.set_fixed_size = function(size)
{
    this.fixed_size = size;
    this.resize();
}

/** While something is moving, only draw as many pixels as can be done quickly (see Renderer.buildUp). Once paused, use all of them */
Trinity.prototype.update_resolution_scale = function()
{
    if (this.solver.paused || this.fixed_size) { this.renderer.setResolutionScale(1.0); return; }
    let pixels = this.render_canvas.width*this.render_canvas.height;
    let samples = Math.min(1.0/this.pixel_ratio, Math.sqrt(1.0e6*GUI.resolutions[Math.max(0, this.quality_level)].pixels/pixels));
    this.renderer.setResolutionScale(samples, Math.min(1.0, Math.max(2.5*samples, 1.0/this.pixel_ratio), Math.sqrt(3.0e6/pixels)));
}

Trinity.prototype.handleEvent = function(event)
{
    switch (event.type)
    {
        case 'resize':  this.resize(); break;
        case 'keydown': this.onkeydown(event); break;
        case 'pagehide': this.report(true); break;
        case 'visibilitychange': if (document.hidden) this.report(true); break;
        case 'webglcontextlost': event.preventDefault(); this.context_lost(); break;
    }
}

Trinity.prototype.save_screenshot = function()
{
    this.render_canvas.toBlob(blob => Trinity.download(blob, `${this.io.filename()}.png`), 'image/png');
}

Trinity.prototype.toggle_fullscreen = function()
{
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
}

Trinity.prototype.onkeydown = function(event)
{
    // Ignore keys typed into the code editor or a GUI field
    let target = event.target;
    if (target && (/^(input|textarea|select)$/i.test(target.tagName) || target.isContentEditable)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (target && target.tagName == 'BUTTON' && (event.key == ' ' || event.key == 'Enter')) return;

    switch (event.key.toLowerCase())
    {
        case 'f11':    this.toggle_fullscreen(); break;
        case 'h':      this.gui.toggleHide(); break;
        case 'o':      console.log(JSON.stringify(this.get_state())); break;
        case 'f':      this.resetCam(); break;
        case ' ':      this.pauseSimToggle(); break;
        case 'escape': this.restartSim(); break;
        case 'p':      this.save_screenshot(); break;
        default: return;
    }
    event.preventDefault();
}
