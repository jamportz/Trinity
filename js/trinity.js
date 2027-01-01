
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
    this.render_canvas = document.getElementById('render-canvas');

    // Setup THREE.js orbit camera
    this.camera = new THREE.PerspectiveCamera(45, 1.0, 1.0, 20000);
    this.camera.up.set(0, 1, 0);
    this.camera.position.set(1, 1, 1);
    this.camControls = new THREE.OrbitControls(this.camera, this.view);
    this.camControls.zoomSpeed = 2.0;
    this.camControls.keyPanSpeed = 100.0;
    this.camControls.addEventListener('change', () => this.camera_dirty());

    this.pacer = new GLU.Pacer(24.0);
    this.job = null;
    this.solver = new Solver();
    this.renderer = new Renderer();
    this.presets = new Presets();
    this.preset_selection = 'None';
    this.io = new VolumeIO();
    this.recorder = new Recorder();
    this.gui = new GUI(!GUI.small());

    // Recompile (only) once the user pauses typing
    this.loading = false;
    this.editor.on("change", () => {
        if (this.loading) return;
        clearTimeout(this.compile_timer);
        this.compile_timer = setTimeout(() => this.compile(), 300);
    });

    window.addEventListener('resize', this, false);
    window.addEventListener('keydown', this, false);
    this.render_canvas.addEventListener('webglcontextlost', this, false);

    this.choose_quality();
    this.resize();

    // Load the preset named in the URL, if any
    if (!this.load_url(window.location.href))
        this.presets.load_preset(this.presets.get_default());
}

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
    let domain = this.solver.getDomain();
    let ratio = domain.cameraScale/(this.followed_scale || 1.0);
    this.followed_scale = domain.cameraScale;
    if (ratio == 1.0) return;
    let fixed = new THREE.Vector3(...domain.boundsMin.map((x, a) => x + domain.anchor[a]*domain.L[a]));
    for (const point of [this.camera.position, this.camControls.target])
        point.sub(fixed).multiplyScalar(ratio).add(fixed);
    this.camControls.update();
}


///////////////////////////////////////////////////////////////
// App state management
///////////////////////////////////////////////////////////////

Trinity.prototype.get_state = function()
{
    // The camera is saved as it would be at time zero, i.e. before following any expansion of the domain
    let domain = this.solver.getDomain();
    let scale = this.followed_scale || 1.0;
    let fixed = domain.boundsMin.map((x, a) => x + domain.anchor[a]*domain.L[a]);
    let initial = p => p.toArray().map((x, a) => fixed[a] + (x - fixed[a])/scale);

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
    this.camera.position.fromArray(C.pos);
    this.camControls.target.fromArray(C.tar);
    this.camControls.update();

    this.loading = false;
    this.compile();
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
    for (const key of ['sunLongitude', 'turbidity']) state.RENDERER_STATE[key] = fitted.renderer[key];
    state.CAMERA_STATE = fitted.camera;
    this.load_state(JSON.parse(JSON.stringify(state)));
}

/** Some scenes wait for the user to set them off. Show what they look like before that */
Trinity.prototype.show_start = function()
{
    if (!this.solver.settings.start_paused || this.recorder.active) return;
    this.solver.paused = true;
    this.update_resolution_scale();
    GLU.complete(this.solver.prepareJobs());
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

Trinity.prototype.compile = function()
{
    this.cancel_job();
    this.errors = [];
    this.solver.compileShaders();
    if (this.solver.compiled_successfully)
        this.renderer.compileShaders();
    this.show_errors();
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

/** The work to do for each new image: simulate one timestep (unless paused), then draw it */
Trinity.prototype.frameJobs = function*()
{
    let simulated = !this.solver.paused && !this.io.busy;
    if (simulated)
    {
        yield* this.solver.stepJobs();
        this.follow_domain();
        this.render_dirty();
        this.confirm_quality();
    }
    this.solving = false;
    for (let n=this.recorder.samplesWanted(); n>0; --n)
        yield* this.renderer.renderJobs(this.solver);
    if (simulated) this.recorder.onFrame();
    this.measure_speed(simulated);
}

/** Keep track of how long each new image takes. If that is too long, use a lower resolution, unless the user chose this one */
Trinity.prototype.measure_speed = function(simulated)
{
    let now = performance.now();
    let elapsed = now - (this.previous_image || now);
    this.previous_image = simulated ? now : null;
    if (!simulated || elapsed <= 0.0 || elapsed > 2.0e4) return;
    this.step_time = this.step_time ? 0.9*this.step_time + 0.1*elapsed/1000 : elapsed/1000;

    // (the first few are slow, while the driver finishes compiling the shaders)
    this.images_timed = (this.images_timed || 0) + 1;
    if (this.images_timed == 8) this.step_time = 0.0;
    if (this.images_timed < 24 || !this.automatic_quality || this.quality_level == 0 || this.recorder.active) return;
    if (this.step_time > GUI.SLOWEST)
    {
        this.notify('This is running slowly, so using a lower resolution');
        setTimeout(() => this.set_quality_level(this.quality_level - 1, true), 0);
    }
}

/** Abandon any work in progress, before changing something it depends on */
Trinity.prototype.cancel_job = function()
{
    this.job = null;
    this.solving = false;
}

/** Called each time the browser is ready to draw. At high resolution it can take many of these to finish each image. */
Trinity.prototype.runFrame = function()
{
    if (this.terminated || !this.solver.textures) return; // (the map of a city could still be loading)
    if (!this.job)
    {
        if (this.renderer.isFinished(this.solver)) return;
        this.job = this.frameJobs();
        this.job_age = 0;
        this.solving = !this.solver.paused && !this.io.busy;
    }

    // Keep responding to the camera during slow timesteps, by drawing the current state again
    if (this.solving && ++this.job_age > 4 && this.camera_moved)
        this.renderer.render(this.solver);
    this.camera_moved = false;

    if (this.pacer.advance(this.job)) this.job = null;
    this.gui.update();
}

/** Call once, to start everything going */
Trinity.prototype.run = function()
{
    // Between frames, keep feeding the GPU as it catches up
    let feed = () => {
        this.feeding = false;
        if (!this.job || this.terminated) return;
        if (this.pacer.ready() && this.pacer.advance(this.job)) this.job = null;
        else feedLater();
    };
    let feedLater = () => {
        if (this.feeding) return;
        this.feeding = true;
        setTimeout(feed, 1);
    };
    let frame = () => {
        this.runFrame();
        if (this.job) feedLater();

        // Browsers stop drawing pages which are hidden, but a recording should carry on
        if (document.hidden && this.recorder.active) VolumeIO.pause().then(frame);
        else requestAnimationFrame(frame);
    };
    frame();
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.recorder.active) VolumeIO.pause().then(() => this.runFrame()); });
}

/** Call when anything which affects the appearance of the volume has changed */
Trinity.prototype.render_dirty = function()
{
    this.renderer.reset();
}

/** Call when only the camera has changed */
Trinity.prototype.camera_dirty = function()
{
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
    let info = gl.getExtension('WEBGL_debug_renderer_info');
    this.graphics_card = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    let saved = Trinity.remember('resolution');
    this.automatic_quality = (saved === null);
    let level = 0;
    if (saved !== null) level = Math.min(GUI.resolutions.length - 1, Math.max(0, Number(saved) || 0));
    else
    {
        this.benchmark = GLU.benchmark();
        while (level + 1 < GUI.resolutions.length && this.benchmark < GUI.resolutions[level + 1].fastest) level++;
        if (GUI.small()) level = Math.min(level, 1);
    }

    // If the page never got as far as running the simulation last time, it was probably too much
    let attempted = Trinity.remember('attempt');
    if (attempted !== null)
    {
        attempted = Math.min(GUI.resolutions.length - 1, Math.max(0, Number(attempted) || 0));
        level = Math.max(0, Math.min(level, attempted - 1));
        setTimeout(() => this.notify(`Using a lower resolution, since "${GUI.resolutions[attempted].name}" did not work last time`), 500);
    }
    this.apply_quality(level);
}

Trinity.prototype.apply_quality = function(level)
{
    let { quality, detail, memory, shadows } = GUI.resolutions[level];
    this.quality_level = level;
    this.fast_shadows = shadows;
    this.solver.quality = quality;
    this.solver.detail_boost = detail/4;
    this.solver.memory_budget = memory*1.0e9;
    if (!this.automatic_quality) Trinity.remember('resolution', level);
    Trinity.remember('attempt', level);
    this.steps_to_confirm = 8;
    this.images_timed = 0;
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
    this.compile();
    this.restartSim();
    this.step_time = 0.0;
}

/** Called after each step. Once there have been a few, the resolution evidently works on this machine */
Trinity.prototype.confirm_quality = function()
{
    if (this.steps_to_confirm > 0 && --this.steps_to_confirm == 0) Trinity.remember('attempt', null);
}

/** The graphics driver gave up, which usually means that it ran out of memory, or took too long */
Trinity.prototype.context_lost = function()
{
    this.terminated = true;
    Trinity.remember('attempt', null);
    Trinity.remember('resolution', Math.max(0, this.quality_level - 1));
    GLU.showFailure('The graphics card gave up', `It probably ran out of memory, or took too long over one step, at the "${GUI.resolutions[this.quality_level].name}" resolution. Reload the page to carry on at the next one down.`, true);
}


///////////////////////////////////////////////////////////////
// Messages
///////////////////////////////////////////////////////////////

/** Show a message to the user, briefly (or if it ends in an ellipsis, until the next one) */
Trinity.prototype.notify = function(message, is_error=false)
{
    let element = document.getElementById('notification');
    if (!element) return;
    element.textContent = message;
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
    let ratio = this.fixed_size ? 1.0 : Math.min(window.devicePixelRatio || 1.0, 2.0);
    let [width, height] = this.fixed_size || [window.innerWidth, window.innerHeight].map(x => Math.max(1, Math.round(x*ratio)));
    this.pixel_ratio = ratio;
    this.render_canvas.width = width;
    this.render_canvas.height = height;
    this.render_canvas.style.objectFit = this.fixed_size ? 'contain' : 'fill';
    this.camera.aspect = width/height;
    this.update_projection();
    this.renderer.resolution_scale = this.image_scale();
    this.renderer.resize(width, height);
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

/** While something is moving, only draw as many pixels as can be done quickly. Once paused, use all of them */
Trinity.prototype.image_scale = function()
{
    if (this.solver.paused || this.fixed_size) return 1.0;
    let pixels = this.render_canvas.width*this.render_canvas.height;
    return Math.min(1.0/this.pixel_ratio, Math.sqrt(1.0e6*GUI.resolutions[Math.max(0, this.quality_level)].pixels/pixels));
}

Trinity.prototype.update_resolution_scale = function() { this.renderer.setResolutionScale(this.image_scale()); }

Trinity.prototype.handleEvent = function(event)
{
    switch (event.type)
    {
        case 'resize':  this.resize(); break;
        case 'keydown': this.onkeydown(event); break;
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
