
/**
* Renders the simulated gas by raymarching, lit by the sun, the sky, and its own glow.
*
* Each frame, before the main pass, the lighting inside the volume is tabulated in some further 3D textures:
*
*   - proxy:    the optical properties (extinction, scattering, emission) of the gas, with mip-maps
*   - shadow:   the optical depth between each point and the sun
*   - fluence:  the light arriving indirectly from all directions, which accounts for multiple scattering
*
* and the light of a fireball, as seen from far away, in a small table of how bright it looks from each direction (intensity).
*
* While the simulation is paused, the image is progressively refined by averaging over many samples per pixel. While it is running there is only
* time for one sample per pixel, at a lower resolution, so these are combined with those of the previous images (see render-upsample.glsl).
*
* @constructor
*/
var Renderer = function()
{
    this.settings = Renderer.defaultSettings();

    this.kernels = {};
    this.programs = {};
    this.new_kernels = {};              // those which are still being compiled
    this.new_programs = {};
    this.compiled_successfully = false;
    this.spp = 0;                       // number of samples accumulated in the image so far
    this.sample_index = 0;              // for random number generation
    this.fields_dirty = true;           // has the gas, or any setting which affects its appearance, changed?
    this.lighting_age = 0;              // number of iterations of the indirect lighting since it was last reset
    this.sample_scale = 1.0;            // while running, the resolution at which to take samples, relative to the canvas,
    this.output_scale = 1.0;            // and that of the image which is built up from them
    this.workload = 1.0;                // fraction of those samples to take (see Trinity.adapt_workload)
    this.pace = 1.0;                    // time since the previous image, relative to 1/30 s
    this.history_valid = false;         // has such an image been started?
    this.domain_key = '';
    this.transparent = false;           // leave out the background?

    this.exposure = [0, 1].map(() => new GLU.RenderTarget([new GLU.Texture([1, 1], 'rgba16f')]));
    this.groundMap = [0, 1].map(() => new GLU.RenderTarget([new GLU.Texture([96, 96], 'rgba16f', {linear: true})]));
    this.sky = new GLU.RenderTarget([new GLU.Texture([128, 96], 'rgba16f', {linear: true})]);
    this.fireball = new GLU.RenderTarget([new GLU.Texture([1, 1], GLU.fullFloat ? 'rgba32f' : 'rgba16f')]);
    this.intensity = [0, 1].map(() => new GLU.RenderTarget([new GLU.Texture([16, 16], 'rgba16f', {linear: true})]));
    this.rays = new GLU.RenderTarget([new GLU.Texture([16*Renderer.RAYS[0], 16*Renderer.RAYS[1]], 'rgba16f')]);
}

Renderer.RAYS = [8, 4]; // number of rays to trace towards the fireball from each direction, in each image (see render-intensity.glsl)

Renderer.defaultSettings = function()
{
    return {
        // Raymarching
        step_size: 1.0,                 // in voxels
        shadow_steps: 2,                // extra samples towards the sun at full resolution
        spp_per_frame: 1,
        max_spp: 256,
        show_bounds: true,

        // Medium
        extinctionScale: 0.0,           // log10
        emissionScale: 3.0,             // log10
        anisotropy: 0.0,
        multiple_scattering: 1.0,

        // Lighting
        sky: 'uniform',                 // or 'atmosphere'
        stars: 0.0,                     // their brightness
        skyColor: [0.5, 0.5, 1.0],
        sunColor: [1.0, 1.0, 0.5],
        sunPower: 1.0,                  // log10
        sunLatitude: 60.0,
        sunLongitude: 0.0,
        sunCurve: null,                 // optional changes of its brightness over time, as a list of [time, factor]
        turbidity: 4.0,                 // amount of haze in the atmosphere, relative to the clearest air (a hazy day is 30)
        air: 1.0,                       // how much the air itself hides what is far away, behind a blue veil (less than one is like a filter on the camera)
        clouds: 0.0,                    // amount of cloud, high above
        lights: 1.0,                    // brightness of the lights of cities, once the sun has set

        // Surroundings
        ground: false,
        groundColor: [0.42, 0.33, 0.24],
        craterColor: [0.24, 0.20, 0.16],
        mountains: false,
        sea: false,                     // is the ground water?
        bushes: 0.0,                    // how common are they, from 0 to 1?

        // Collider
        colliderSpec: [0.5, 0.5, 0.5],
        colliderDiffuse: [0.8, 0.2, 0.2],
        colliderRoughness: 0.2,

        // Camera response
        tonemapper: 'reinhard',         // or 'filmic'
        exposure: -1.0,                 // in stops
        auto_exposure: false,
        adaptation: 0.08,               // speed at which the automatic exposure adapts
        highlights: 0.5,                // how much the automatic exposure protects the brightest parts
        gamma: 2.2,
        saturation: 1.0,
        contrast: 1.0,
        bloom: 0.0
    };
}

///////////////////////////////////////////////////////////////
// Compilation
///////////////////////////////////////////////////////////////

/** Definitions which depend on the contents of the user's "render" program */
Renderer.programOptions = function()
{
    let code = trinity.getGlsl('render');
    let options = '\n';
    if (trinity.getSolver().isStretched())                    options += '#define STRETCHED\n';
    if (trinity.getSolver().settings.use_medium)              options += '#define HAS_MEDIUM\n';
    if (trinity.getSolver().settings.si_units)                options += '#define SI_UNITS\n';
    if (trinity.getSolver().settings.structure)               options += '#define HAS_STRUCTURE\n' + Structure.programOptions();
    if (Solver.defines(code, 'void', 'mediumFromFields'))     options += '#define HAS_MEDIUM_FROM_FIELDS\n';
    if (Solver.defines(code, 'vec3', 'emissionAt'))           options += '#define HAS_EMISSION_AT\n';
    if (Solver.defines(code, 'void', 'groundRemap'))          options += '#define HAS_GROUND_REMAP\n';
    if (Solver.defines(code, 'vec3', 'structureColor'))       options += '#define HAS_STRUCTURE_COLOR\n';
    if (Solver.defines(code, 'vec3', 'colliderColor'))        options += '#define HAS_COLLIDER_COLOR\n';
    if (trinity.getRenderer().settings.stars > 0.0)           options += '#define HAS_STARS\n';
    return options;
}

/** Start to compile everything which depends on the scene, and has changed. Call finishShaders afterwards (see GLU.Program) */
Renderer.prototype.compileShaders = function()
{
    this.compiled_successfully = false;
    Solver.discard(this.new_kernels);
    Solver.discard(this.new_programs);

    let grid     = Shaders['grid'] + Shaders['render-grid'];
    let common   = Renderer.programOptions() + Shaders['render-common'] + grid + Shaders['atmosphere'] + Shaders['ground'];
    let simple   = Renderer.programOptions() + 'uniform vec3 uVolMin, uL;\nuniform ivec3 uN;\nuniform float uDL;\n' + grid;
    let user     = trinity.getProgramGlsl(['common', 'collide', 'render']);
    let indirect = common + Shaders['render-indirect'];
    let bricks   = trinity.getSolver().usesBricks() ? '#define HAS_BRICKS\n' + Shaders['bricks'] : '';
    let billows  = trinity.getSolver().billowsShader();

    let kernels = {
        'opacity':  [simple, { slab: 8 }],
        'proxy':    [common + user + Shaders['render-medium'], { slab: 4, fields: 2, preamble: 'init();' }],
        'emission': ['#define LIGHT_SOURCES\n' + common + user + bricks + Shaders['render-medium'], { slab: GLU.tiled ? 8 : 4, preamble: 'init();' }],
        'shadow':   [common, { slab: 8 }],
        'fluence':  [indirect, { slab: GLU.tiled ? 8 : 4 }]
    };
    if (bricks) kernels['look'] = ['#define NEARBY\n' + indirect + user + bricks + billows + Shaders['render-medium'], { bricks: true, interior: true, cost: 5, preamble: 'init();' }];
    for (const name in kernels)
    {
        let [prefix, kernelOptions] = kernels[name];
        let source = prefix + Shaders['render-' + name];
        if (this.kernels[name] && this.kernels[name].source == source) continue;
        this.new_kernels[name] = Object.assign(new (kernelOptions.bricks ? GLU.BrickKernel : GLU.Kernel)(name, source, kernelOptions), { source: source });
    }

    let view = indirect + Shaders['render-view'] + user;
    let structure = '';
    let scene = Shaders['render-scene'].replace('void main()\n{', 'void main()\n{\n    init();');
    if (trinity.getSolver().settings.structure)
    {
        structure = Shaders['structure-common'] + '\n#ifdef HAS_MODEL\n' + Shaders['structure-model'] + '\n#endif\n';
        scene = scene.replace('//STRUCTURE', Shaders['render-structure']);
    }
    let programs = {
        'scene':      view + structure + scene,
        'volume':     view + bricks + billows + Shaders['render-medium'] + Shaders['render-volume'],
        ...(bricks ? { 'march': view + bricks + Shaders['render-medium'] + Shaders['render-march'] } : {}),
        'fireball':   simple + Shaders['render-fireball'],
        'intensity':  common + user + bricks + Shaders['render-medium'] + Shaders['render-intensity'],
        'average':    Shaders['render-intensity-average'],
        'upsample':   simple + Shaders['render-upsample'],
        'ground':     indirect + Shaders['render-ground'],
        'sky':        Shaders['render-sky'],
        'soil':       Shaders['render-soil'],
        'bloom-down': Shaders['render-bloom-down'],
        'bloom-up':   Shaders['render-bloom-up'],
        'exposure':   Shaders['render-exposure'],
        'tonemap':    Shaders['render-tonemap'],
        'lines':      Shaders['render-lines'],
        ...(this.hasSparks() ? { 'sparks': Shaders['render-sparks'], 'copy': Shaders['render-copy'] } : {})
    };
    for (const name in programs)
    {
        let source = programs[name];
        if (this.programs[name] && this.programs[name].source == source) continue;
        this.new_programs[name] = Object.assign(new GLU.Program(name, source, ['lines', 'sparks'].includes(name) ? Shaders[`render-${name}-vertex`] : undefined), { source: source });
    }
}

/** Draw the pattern of the ground, when it is first needed (see render-soil.glsl) */
Renderer.prototype.getSoil = function()
{
    if (!this.soil)
    {
        this.soil = new GLU.RenderTarget([new GLU.Texture([1024, 1024], 'rgba8', {linear: true, repeat: true, mips: true, slanted: true})]);
        this.soil.bind();
        this.programs['soil'].bind();
        GLU.drawFullscreen();
        gl.bindTexture(gl.TEXTURE_2D, this.soil.textures[0].glName);
        gl.generateMipmap(gl.TEXTURE_2D);
    }
    return this.soil.textures[0];
}

/** Would finishShaders return at once? */
Renderer.prototype.shadersReady = function()
{
    return [this.new_kernels, this.new_programs].every(table => Object.values(table).every(program => program.isReady()));
}

/** Wait until everything has been compiled, and start to use it if there were no errors */
Renderer.prototype.finishShaders = function()
{
    for (const table of [this.new_kernels, this.new_programs])
        for (const name in table)
            if (!table[name].finish()) return;
    Solver.replace(this.kernels, this.new_kernels);
    Solver.replace(this.programs, this.new_programs);
    this.compiled_successfully = true;
    this.reset();
}

///////////////////////////////////////////////////////////////
// Resources
///////////////////////////////////////////////////////////////

/** Set the resolution at which to take samples, and that of the image built up from them (if it is higher), relative to the canvas */
Renderer.prototype.setResolutionScale = function(sample_scale, output_scale=sample_scale)
{
    this.sample_scale = sample_scale;
    this.output_scale = Math.max(sample_scale, output_scale);
    this.allocateImages();
}

Renderer.prototype.allocateImages = function()
{
    let scaled = scale => [this.width, this.height].map(x => Math.max(1, Math.round(x*scale)));
    let size = scaled(this.sample_scale);
    let output = scaled(this.output_scale);
    let key = [size, output].join();
    if (key == this.images_key) return;
    this.images_key = key;
    trinity.picture = null; // (which could be in the middle of drawing to these)
    this.full_image_size = size;
    this.image_size = size;
    this.output_size = output;

    for (const target of [].concat(this.images || [], this.scene || [], this.history || [], this.bloomDown || [], this.bloomUp || [], this.sparkling || [])) target.dispose();
    this.sparkling = null; // (only needed if there are any sparks, see addSparks)

    let format = (GLU.fullFloat && GLU.floatLinearExt && !GLU.handheld) ? 'rgba32f' : 'rgba16f';
    this.images = [0, 1].map(() => {
        let t = new GLU.Texture(size, format);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        return new GLU.RenderTarget([t]);
    });
    this.scene = new GLU.RenderTarget([new GLU.Texture(size, GLU.fullFloat ? 'rgba32f' : 'rgba16f')]);
    this.history = null; // (only needed while running, see buildUp)
    this.history_valid = false;

    this.bloomDown = [];
    this.bloomUp = [];
    let [w, h] = output;
    while (Math.min(w, h) > 8 && this.bloomDown.length < 8)
    {
        w = Math.ceil(w/2);
        h = Math.ceil(h/2);
        this.bloomDown.push(new GLU.RenderTarget([new GLU.Texture([w, h], 'rgba16f', {linear: true})]));
        this.bloomUp.push(new GLU.RenderTarget([new GLU.Texture([w, h], 'rgba16f', {linear: true})]));
    }
    this.spp = 0;
}

/** (Re)allocate the textures which tabulate the lighting, if the resolution of the simulation changed */
Renderer.prototype.allocateLighting = function(domain)
{
    let key = domain.N.join();
    if (key == this.domain_key) return;
    this.domain_key = key;

    for (const texture of [].concat(this.proxy || [], this.fluence || [], this.shadow || [])) texture.dispose();

    let most = Math.max(...domain.N);
    this.lightN = domain.N.map(n => Math.ceil(n*Math.min(1.0, 112.0/most)));
    this.fluenceN = this.lightN.map(n => Math.ceil(n/2));
    this.proxy = [0, 1, 2].map(() => new GLU.Texture3D(this.lightN, 'rgba16f', {linear: true, mips: true}));
    this.shadow = new GLU.Texture3D(this.lightN, 'rgba16f', {linear: true});
    this.fluence = [0, 1].map(() => new GLU.Texture3D(this.fluenceN, 'rgba16f', {linear: true}));
    this.lighting_age = 0;
    this.fields_dirty = true;
}

/** Total size of the lighting tables on the GPU, in bytes */
Renderer.prototype.bytes = function()
{
    return [].concat(this.proxy || [], this.fluence || [], this.shadow || []).reduce((sum, t) => sum + t.bytes()*((t.levels>1) ? 8/7 : 1), 0);
}

///////////////////////////////////////////////////////////////
// Rendering
///////////////////////////////////////////////////////////////

/** Call when the simulation or any setting has changed */
Renderer.prototype.reset = function()
{
    this.spp = 0;
    this.fields_dirty = true;
}

/** Call when only the camera has changed */
Renderer.prototype.resetImage = function()
{
    this.spp = 0;
}

/** Call when starting an entirely different scene */
Renderer.prototype.resetLighting = function()
{
    this.reset();
    this.lighting_age = 0;
    this.exposure_age = 0;
    this.history_valid = false;
}

Renderer.prototype.getSunDirection = function()
{
    let theta = (90.0 - this.settings.sunLatitude)*Math.PI/180.0;
    let phi = this.settings.sunLongitude*Math.PI/180.0;
    return [Math.sin(theta)*Math.cos(phi), Math.cos(theta), Math.sin(theta)*Math.sin(phi)];
}

/** Brightness of the windows and streets of cities (relative to sunlight), which are turned on when the sun sets. A nuclear explosion cuts off the power */
Renderer.prototype.cityLights = function(solver, time)
{
    let working = 1.0;
    if (solver.getUserUniforms().yield_kt && time > 0.0)
        working = Math.max(0.0, 1.0 - time/0.9)*((time < 0.15 || Math.sin(61.0*time) + Math.sin(97.0*time) > 0.2) ? 1.0 : 0.15); // (after some flickering)
    return 0.006*this.settings.lights*working*Math.min(1.0, Math.max(0.0, -this.getSunDirection()[1]/0.07));
}

/** Fraction of sunlight which reaches the ground through the atmosphere modelled in render-sky.glsl */
Renderer.prototype.sunTransmittance = function(sunDir)
{
    const R = 6.36e6;
    let y = R + 100.0;
    let mu = Math.max(sunDir[1], -0.02);
    let tmax = -y*mu + Math.sqrt(y*y*mu*mu + 6.46e6*6.46e6 - y*y);
    let depth = [0, 0, 0];
    const steps = 400;
    for (let n=0; n<steps; ++n)
    {
        let s0 = n/steps, s1 = (n + 1)/steps;
        let dt = tmax*(s1*s1 - s0*s0);
        let t = tmax*0.5*(s0*s0 + s1*s1);
        let altitude = Math.max(0.0, Math.sqrt(y*y + t*t + 2.0*y*t*mu) - R);
        let air = Math.exp(-altitude/8.0e3);
        let haze = this.settings.turbidity*Math.exp(-altitude/1.2e3);
        let ozone = Math.max(0.0, 1.0 - Math.abs(altitude - 25.0e3)/15.0e3);
        [5.802e-6, 13.558e-6, 33.1e-6].forEach((rayleigh, c) => {
            depth[c] += dt*(air*rayleigh + haze*4.44e-6 + ozone*[0.65e-6, 1.881e-6, 0.085e-6][c]);
        });
    }
    return depth.map(d => Math.exp(-d));
}

/** The uniforms which describe the scene at some time, and the tables of the lighting */
Renderer.prototype.sceneUniforms = function(solver, domain, time)
{
    let S = this.settings;
    let sunDir = this.getSunDirection();
    let power = Math.pow(10.0, S.sunPower);
    let sunLight = S.sunColor.map(c => c*power);
    let skyColor = S.skyColor;
    let atmosphere = (S.sky == 'atmosphere');
    if (atmosphere)
    {
        skyColor = skyColor.map((c, i) => c*sunLight[i]);
        // (the view changes with the height of the camera, but not by much)
        let height = Math.min(2.0e4, Math.max(2.0, trinity.getCamera().position.y - domain.boundsMin[1]));
        height = Math.pow(2.0, Math.round(2.0*Math.log2(height))/2.0);
        let key = [sunDir[1], S.turbidity, height].join();
        if (key != this.sky_key)
        {
            this.sky_key = key;
            this.transmittance = this.sunTransmittance(sunDir);
            this.sky.bind();
            this.programs['sky'].bind().set({ uSunElevation: Math.asin(sunDir[1]), uTurbidity: S.turbidity, uHeight: height });
            GLU.drawFullscreen();
        }
        sunLight = sunLight.map((c, i) => c*this.transmittance[i]);
    }
    if (S.sunCurve) sunLight = sunLight.map(c => c*Renderer.interpolate(S.sunCurve, time));

    return Object.assign({}, solver.getUserUniforms(), this.mediumUniforms(), solver.gridUniforms(), solver.atmosphereUniforms(), solver.groundUniforms(time), {
        uVolMin: domain.boundsMin,
        uVolMax: domain.boundsMax,
        uL: domain.L,
        uDL: domain.dL,
        uN: domain.N,
        uTime: time,
        uSunDir: sunDir,
        uSunLight: sunLight,
        uSkyColor: skyColor,
        uAtmosphere: atmosphere,
        sky_sampler: this.sky.textures[0],
        uSkyGlow: [1.0, 0.72, 0.48].map(c => (atmosphere && solver.structure && !solver.structure.model) ? 0.003*this.cityLights(solver, time)*c : 0.0),
        uGround: S.ground,
        uGroundColor: S.groundColor,
        uGroundRange: domain.L[0],
        uAnisotropy: S.anisotropy,
        uMultipleScattering: S.multiple_scattering,
        uLightN: this.lightN,
        uFluenceN: this.fluenceN,
        extinction_sampler: this.proxy[0],
        scatter_sampler: this.proxy[1],
        emission_sampler: this.proxy[2],
        shadow_sampler: this.shadow
    });
}

/** All the uniforms needed to draw the current state, as if it was at some other time */
Renderer.prototype.stateUniforms = function(solver, domain, time)
{
    let uniforms = this.sceneUniforms(solver, domain, time);
    uniforms.T_sampler = solver.getTemperature();
    if (solver.getBricks()) Object.assign(uniforms, solver.getBricks().getUniforms(), solver.billowUniforms());
    if (solver.settings.use_medium)
    {
        uniforms.absorption_sampler = solver.getAbsorption();
        uniforms.scattering_sampler = solver.getScattering();
    }
    return uniforms;
}

/**
* Work out what the gas looks like in each voxel of the sparse grid at the end of the step in progress, so that it can be drawn quickly from then on (see
* render-look.glsl). The light which reaches each region is that of the last picture. Called by Solver.stepBricks, with the backward displacements.
*/
Renderer.prototype.tabulateLook = function*(solver, time, back)
{
    let bricks = solver.getBricks();
    if (!this.compiled_successfully || !this.proxy || this.lighting_age == 0 || trinity.getRecorder().active) return;
    let uniforms = Object.assign(this.sceneUniforms(solver, solver.domainAt(time), time), this.lookUniforms(solver), bricks.getNextUniforms(), solver.billowUniforms(time, true), {
        T_sampler: solver.T[1],
        fluence_sampler: this.fluence[0],
        previous_table_sampler: bricks.tables[0],
        uHasLook: bricks.looks_ready,
        back_sampler: back,
        uCamPos: trinity.getCamera().position.toArray(),
        uShadowSteps: Math.min(this.settings.shadow_steps, GLU.handheld ? 3 : 5)
    });
    yield* this.kernels['look'].jobs(bricks.selected, bricks.pools[2], uniforms);
    bricks.looks_next = true;
}

/** How to interpret that table */
Renderer.prototype.lookUniforms = function(solver)
{
    let bricks = solver.getBricks();
    return { look_sampler: bricks.look, uLookUnit: solver.dL0/bricks.scale, uLookGain: 1.0/(32.0*Math.max(1.0, Math.pow(10.0, this.settings.sunPower))) };
}

/** Value of a curve at some time, given a list of [time, value] in order */
Renderer.interpolate = function(curve, time)
{
    let n = curve.findIndex(point => point[0] > time);
    if (n <= 0) return curve[n == 0 ? 0 : curve.length - 1][1];
    let [[t0, a], [t1, b]] = [curve[n - 1], curve[n]];
    return a + (b - a)*(time - t0)/(t1 - t0);
}

/** Uniforms used to evaluate the optical properties of the gas (see render-medium.glsl) */
Renderer.prototype.mediumUniforms = function()
{
    let S = this.settings;
    return { uExtinctionScale: Math.pow(10.0, S.extinctionScale),
             uEmissionScale: Math.pow(10.0, S.emissionScale),
             uLightLevel: Math.max(1.0e-6, Math.pow(10.0, S.sunPower)) };
}

/** A uniformly random rotation, as a column-major 3x3 matrix */
Renderer.randomRotation = function()
{
    let [u, v, w] = [Math.random(), 2*Math.PI*Math.random(), 2*Math.PI*Math.random()];
    let [a, b] = [Math.sqrt(1 - u), Math.sqrt(u)];
    let [x, y, z, s] = [a*Math.sin(v), a*Math.cos(v), b*Math.sin(w), b*Math.cos(w)]; // quaternion
    return [1-2*(y*y+z*z), 2*(x*y+z*s), 2*(x*z-y*s),
            2*(x*y-z*s), 1-2*(x*x+z*z), 2*(y*z+x*s),
            2*(x*z+y*s), 2*(y*z-x*s), 1-2*(x*x+y*y)];
}

/** Work out the lighting of a new state as part of the timestep, rather than along with the next picture (which would then take longer than the others) */
Renderer.prototype.lightJobs = function*(solver)
{
    if (!this.compiled_successfully || !solver.textures || !this.images) return;
    let domain = solver.getDomain();
    this.allocateLighting(domain);
    yield* this.updateLighting(domain, this.stateUniforms(solver, domain, solver.time), true);
}

Renderer.prototype.updateLighting = function*(domain, uniforms, running)
{
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    if (this.lighting_age == 0)
    {
        for (const target of this.groundMap) target.clear();
        for (const texture of this.fluence) texture.clear();
        for (const target of this.intensity) target.clear();
    }
    if (this.fields_dirty)
    {
        let [extinction, scattering, emission] = this.proxy;
        yield* this.kernels['proxy'].jobs([extinction, scattering], uniforms);
        this.kernels['opacity'].mips(extinction, Object.assign({}, uniforms, { uVoxel: domain.dL*domain.N[0]/this.lightN[0] }));
        scattering.generateMips();
        yield* this.kernels['emission'].jobs([emission], uniforms);
        emission.generateMips();
        yield* this.kernels['shadow'].jobs([this.shadow], uniforms);
        if (uniforms.summary_sampler) uniforms.summary_sampler.generateMips();
        this.fireball.bind();
        this.programs['fireball'].bind().set(uniforms).set({
            emission_sampler: this.proxy[2], uLevel: Math.max(0, Math.ceil(Math.log2(Math.max(...this.lightN)/16))),
            uDefault: domain.boundsMin.map((x, a) => x + [0.5, 0.15, 0.5][a]*domain.L[a]) });
        GLU.drawFullscreen();
        this.fields_dirty = false;
    }

    // Each iteration of the indirect lighting accounts for one more bounce, so a new scene needs a few to get going.
    // After that it keeps up with the changes from one timestep to the next.
    let iterations = (this.lighting_age == 0) ? 6 : 1;
    let cones = Math.min(24, Math.max(10, Math.round(1.5e6/this.fluenceN.reduce((a, b) => a*b))));
    let solver = trinity.getSolver();
    if (GLU.handheld && running && this.lighting_age >= 10 && solver.frame % 2 == 1) iterations = 0; // (this changes slowly, and takes these a long time)
    for (let n=0; n<iterations; ++n)
    {
        let blend = (this.lighting_age < 4) ? 1.0/(1.0 + 0.5*this.lighting_age) : 0.35;
        if (!running && this.lighting_age >= 4) blend = Math.max(0.02, Math.min(blend, 1.0/(1.0 + 0.5*this.spp)));
        let u = Object.assign({}, uniforms, {
            fluence_sampler: this.fluence[0], ground_sampler: this.groundMap[0].textures[0], fireball_sampler: this.fireball.textures[0],
            uRotation: Renderer.randomRotation(), uRandom: [Math.random(), Math.random(), Math.random(), Math.random()], uBlend: blend, uCones: cones });
        this.rays.bind();
        this.programs['intensity'].bind().set(u).set({ uDirections: this.intensity[0].size, uRays: Renderer.RAYS, uVoxel: Renderer.finestVoxel(solver) });
        GLU.drawFullscreen();
        this.intensity[1].bind();
        this.programs['average'].bind().set({ rays_sampler: this.rays.textures[0], previous_sampler: this.intensity[0].textures[0], uRays: Renderer.RAYS,
                                              uBlend: (this.lighting_age < 8) ? 1.0/(1.0 + this.lighting_age) : 0.5*blend });
        GLU.drawFullscreen();
        this.intensity.reverse();
        u.intensity_sampler = this.intensity[0].textures[0];
        yield GLU.did('intensity', 1.0e6);
        yield* this.kernels['fluence'].jobs([this.fluence[1]], u);
        if (this.settings.ground)
        {
            this.groundMap[1].bind();
            this.programs['ground'].bind().set(u);
            GLU.drawFullscreen();
            this.groundMap.reverse();
            yield GLU.did('ground', 1.0e6);
        }
        this.fluence.reverse();
        this.lighting_age++;
    }
}

/** Size of the smallest voxels of the smoke */
Renderer.finestVoxel = function(solver)
{
    return solver.getShownDomain().dL/(solver.getBricks() ? solver.getBricks().scale : 1.0);
}

/** Terms of a sequence of numbers between 0 and 1 which are spread as evenly as possible, given a prime number */
Renderer.halton = function(n, base)
{
    let x = 0.0;
    for (let f=1.0/base; n>0; n=Math.floor(n/base), f/=base) x += f*(n % base);
    return x;
}

/** Render everything in one go */
Renderer.prototype.render = function(solver)
{
    GLU.complete(this.renderJobs(solver));
}

/** Is there nothing left to do until something changes? */
Renderer.prototype.isFinished = function(solver)
{
    return solver.paused && this.spp >= this.settings.max_spp;
}

/** Add another sample to the image, and show it. (This is a generator, see GLU.Pacer). To get ready, this can also go through what it does while the simulation is running,
*   without showing the result */
Renderer.prototype.renderJobs = function*(solver, rehearsing=false)
{
    if (!this.compiled_successfully || !solver.textures || !this.images)
        return;

    let S = this.settings;
    let running = !solver.paused || rehearsing;
    if (!running && this.spp >= S.max_spp)
        return;
    let building = running && !trinity.getRecorder().active && !trinity.fixed_size; // (see buildUp)

    let domain = solver.getShownDomain();
    this.allocateLighting(domain);

    let uniforms = this.stateUniforms(solver, domain, solver.shown_time);
    if (!building || this.lighting_age == 0) yield* this.updateLighting(domain, uniforms, running); // (otherwise, see lightJobs)
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    let camera = trinity.getCamera();
    camera.updateMatrixWorld();
    let camDir = camera.getWorldDirection();
    let camUp = camera.up.clone().transformDirection(camera.matrixWorld);
    let camX = new THREE.Vector3().crossVectors(camDir, camUp).normalize();
    let air = (S.sky == 'atmosphere') ? 1.0 : 0.0;

    // While running, all samples are at the same place within their pixels
    this.image_size = this.full_image_size.map(x => building ? Math.max(1, Math.ceil(x*this.workload)) : x);
    let phase = 1 + this.sample_index % 64;
    let jitter = building ? [Renderer.halton(phase, 2), Renderer.halton(phase, 3)] : [-1.0, -1.0];

    // Raymarch, in horizontal bands so that each draw call is short
    let viewUniforms = Object.assign({ uHills: [0.0, 0.03] }, uniforms, {
        uResolution: this.image_size,
        uCamPos: camera.position.toArray(),
        uCamDir: camDir.toArray(),
        uCamX: camX.toArray(),
        uCamY: camUp.toArray(),
        uTanHalfFov: Math.tan(0.5*camera.fov*Math.PI/180.0),
        uJitter: jitter,
        uStoreDistance: building || (this.hasSparks() && !this.transparent),
        motion_sampler: solver.motion,
        uBehind: solver.behind,
        uVoxel: Renderer.finestVoxel(solver),
        uStepSize: S.step_size,
        uShadowSteps: running ? Math.min(S.shadow_steps, trinity.fast_shadows || 5) : S.shadow_steps,
        uAirScattering: [5.802e-6, 13.558e-6, 33.1e-6].map(x => air*S.air*x), // (as in render-sky.glsl)
        uHazeExtinction: air*S.turbidity*4.44e-6,
        uClouds: air*S.clouds,
        uLights: this.cityLights(solver, solver.shown_time),
        uSharpness: building ? Math.min(1.0, Math.max(0.35, this.image_size[1]/this.output_size[1])) : 1.0,
        uMountains: S.mountains && S.ground,
        uSea: S.sea,
        uBushes: S.bushes,
        uStars: S.stars,
        soil_sampler: this.getSoil(),
        uCraterColor: S.craterColor,
        uTransparent: this.transparent,
        uColliderDiffuse: S.colliderDiffuse,
        uColliderSpec: S.colliderSpec,
        uColliderRoughness: S.colliderRoughness,
        fluence_sampler: this.fluence[0],
        ground_sampler: this.groundMap[0].textures[0],
        fireball_sampler: this.fireball.textures[0]
    });
    let quick = building && solver.getBricks() && solver.getBricks().looks_ready; // (see tabulateLook)
    if (quick) Object.assign(viewUniforms, this.lookUniforms(solver));
    let [width, height] = this.image_size;
    let rows = Math.max(16, Math.ceil(2.0e5/width));
    for (let n=0; n<S.spp_per_frame; ++n)
    {
        let sample = { radiance_sampler: this.images[0].textures[0], scene_sampler: this.scene.textures[0], uSampleIndex: this.sample_index++, uBlend: building ? 1.0 : 1.0/(this.spp + 1.0) };
        for (let y=0; y<height; y+=rows)
            for (const [target, program] of [[this.scene, 'scene'], [this.images[1], quick ? 'march' : 'volume']])
            {
                target.bind();
                this.programs[program].bind().set(viewUniforms).set(sample);
                gl.enable(gl.SCISSOR_TEST);
                gl.scissor(0, y, width, rows);
                GLU.drawFullscreen();
                gl.disable(gl.SCISSOR_TEST);
                yield GLU.did(program, width*rows);
            }
        if (rehearsing) break;
        this.images.reverse();
        this.spp++;
    }
    if (building) this.buildUp(solver, viewUniforms);
    this.view = viewUniforms;
    if (rehearsing)
    {
        this.history_valid = false;
        return;
    }

    this.display(running);
    if (S.show_bounds && !this.transparent) this.drawBounds(camera, domain);
}

/** Combine the latest samples with the previous image (see render-upsample.glsl) */
Renderer.prototype.buildUp = function(solver, view)
{
    if (!this.history) this.history = [0, 1].map(() => new GLU.RenderTarget([new GLU.Texture(this.output_size, 'rgba16f', {linear: true})]));
    let S = this.settings;
    let old = this.history_valid ? this.previous_view : view;
    let moved = (this.history_valid && solver.traced_last) ? Math.min(3.0, Math.max(0.0, (solver.shown_time - old.uTime)/(solver.time - solver.previous_time))) : 0.0;
    let still = this.history_valid && ['uCamPos', 'uCamDir'].every(name => old[name].every((x, n) => Math.abs(x - view[name][n]) < 1.0e-3*Math.abs(x) + 1.0e-3));
    this.history[1].bind();
    this.programs['upsample'].bind().set(view).set({
        image_sampler: this.images[0].textures[0], history_sampler: this.history[0].textures[0], exposure_sampler: this.exposure[0].textures[0],
        uAutoExposure: S.auto_exposure && this.exposure_age > 0, uExposure: S.exposure, uImageSize: this.image_size, uOutputSize: this.output_size, uKeep: this.history_valid,
        uOldPos: old.uCamPos, uOldDir: old.uCamDir, uOldX: old.uCamX, uOldY: old.uCamY, uOldTanHalfFov: old.uTanHalfFov,
        uMoved: moved, uFade: (still && moved > 0.0) ? solver.behind/(solver.behind + moved) : 0.0,
        uOldVolMin: old.uVolMin, uOldDL: old.uDL });
    GLU.drawFullscreen();
    this.history.reverse();
    this.previous_view = view;
    this.history_valid = true;
}

/** Does the scene contain anything which gives off sparks? */
Renderer.prototype.hasSparks = function()
{
    let fragments = trinity.getSolver().settings.fragments;
    return !!(fragments && fragments.points);
}

/** Returns a copy of the image with any sparks on top, or the image itself if there are none (see js/sparks.js) */
Renderer.prototype.addSparks = function(image)
{
    let solver = trinity.getSolver();
    let fragments = this.hasSparks() && solver.fragments;
    if (this.sparks && this.sparks.fragments != fragments)
    {
        this.sparks.dispose();
        this.sparks = null;
    }
    if (!fragments || !this.view || solver.frame == 0) return image;
    if (!this.sparks) this.sparks = Object.assign(new Sparks(fragments), { fragments: fragments });
    if (!this.sparkling) this.sparkling = new GLU.RenderTarget([new GLU.Texture(this.output_size, 'rgba16f', {linear: true})]);
    this.sparkling.bind();
    this.programs['copy'].bind().set({ image_sampler: image });
    GLU.drawFullscreen();
    let S = solver.settings;
    let domain = solver.getShownDomain();
    let parameters = solver.getUserUniforms();
    let view = {};
    for (const name of ['uCamPos', 'uCamDir', 'uCamX', 'uCamY', 'uTanHalfFov', 'uAirScattering', 'uHazeExtinction']) view[name] = this.view[name];
    this.sparks.draw(this.programs['sparks'], solver.shown_time - (parameters[this.sparks.after] || 0.0), parameters.wind || 0.0, Object.assign(view, {
        scene_sampler: this.scene.textures[0], gas_sampler: this.images[0].textures[0], uImageSize: this.image_size, uResolution: this.output_size,
        uShutter: 0.025*S.timestep*(S.pace || Trinity.PACE), uHidden: domain.dL,
        uOrigin: [0, 1, 2].map(a => (a == 1) ? domain.boundsMin[1] : 0.5*(domain.boundsMin[a] + domain.boundsMax[a])) }));
    return this.sparkling.textures[0];
}

/** Post-process the image, and show it on the canvas (or write it to another render target) */
Renderer.prototype.display = function(running, target=null)
{
    let S = this.settings;
    let image = this.addSparks((this.history_valid && running) ? this.history[0].textures[0] : this.images[0].textures[0]);
    let bloom = image;
    let levels = this.bloomDown.length;
    if ((S.bloom > 0.0 || S.auto_exposure) && levels > 1)
    {
        // Blur at all scales, with a pyramid of images at successively lower resolution
        this.programs['bloom-down'].bind();
        for (let n=0; n<levels; ++n)
        {
            this.bloomDown[n].bind();
            this.programs['bloom-down'].set({ image_sampler: (n == 0) ? image : this.bloomDown[n-1].textures[0] });
            GLU.drawFullscreen();
        }
        this.programs['bloom-up'].bind();
        for (let n=levels-2; n>=0; --n)
        {
            let coarse = (n == levels-2) ? this.bloomDown[n+1] : this.bloomUp[n+1];
            this.bloomUp[n].bind();
            this.programs['bloom-up'].set({ image_sampler: this.bloomDown[n].textures[0], coarse_sampler: coarse.textures[0], uSpread: 0.6 });
            GLU.drawFullscreen();
        }
        bloom = this.bloomUp[0].textures[0];

        if (S.auto_exposure && (running || !this.exposure_age))
        {
            this.exposure[1].bind();
            this.programs['exposure'].bind().set({
                image_sampler: this.bloomDown[levels-1].textures[0], exposure_sampler: this.exposure[0].textures[0],
                uAdaptation: this.exposure_age ? Math.min(1.0, S.adaptation*this.pace) : 1.0, uHighlights: S.highlights });
            GLU.drawFullscreen();
            this.exposure.reverse();
            this.exposure_age = (this.exposure_age || 0) + 1;
        }
    }

    if (target) target.bind();
    else
    {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.width, this.height);
    }

    // (Against a transparent background the exposure is fixed, for daylight)
    let adaptive = S.auto_exposure && !this.transparent;
    this.programs['tonemap'].bind().set({
        image_sampler: image, bloom_sampler: bloom, exposure_sampler: this.exposure[0].textures[0],
        uBloom: this.transparent ? 0.0 : S.bloom, // (which would spill over from one sprite to the next)
        uAutoExposure: adaptive,
        uFilmic: (S.tonemapper == 'filmic'),
        uExposure: S.exposure + ((S.auto_exposure && !adaptive) ? 0.7 : 0.0),
        uTransparent: this.transparent,
        uInvGamma: 1.0/Math.max(0.01, S.gamma),
        uSaturation: Math.max(0.01, S.saturation),
        uContrast: S.contrast });
    GLU.drawFullscreen();
}

/** Read back the image without its background
* @returns {ImageData} */
Renderer.prototype.readTransparent = function()
{
    let target = new GLU.RenderTarget([new GLU.Texture([this.width, this.height], 'rgba8')]);
    this.display(false, target);
    let pixels = target.read(new Uint8Array(4*this.width*this.height));
    target.dispose();
    let image = new ImageData(this.width, this.height);
    for (let y=0; y<this.height; ++y) // (images are stored from the top down)
        image.data.set(pixels.subarray(4*this.width*y, 4*this.width*(y + 1)), 4*this.width*(this.height - 1 - y));
    return image;
}

Renderer.prototype.drawBounds = function(camera, domain)
{
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    let view = new THREE.Matrix4().getInverse(camera.matrixWorld);
    this.programs['lines'].bind().set({
        uProjection: camera.projectionMatrix.toArray(), uView: view.toArray(),
        uVolMin: domain.boundsMin, uVolMax: domain.boundsMax, uColor: [0.5, 0.5, 0.6, 0.25] });
    gl.bindVertexArray(GLU.emptyVAO);
    gl.drawArrays(gl.LINES, 0, 24);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
}
