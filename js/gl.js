
/**
 * Thin layer over WebGL2: shader programs, 2D/3D textures, framebuffers, and volume kernels.
 * @namespace GLU
 */
var GLU = {};

var gl;

(function() {

    ///////////////////////////////////////////////////
    // Context setup
    ///////////////////////////////////////////////////

    /**
    * Get access to the graphics hardware, to draw on the canvas with the given id. For a few seconds after a crash, browsers can refuse this, or provide
    * a context which does not work. So this keeps trying for a while (with a new canvas each time, since one only ever has a single context).
    */
    this.start = async function(id)
    {
        if (!window.WebGL2RenderingContext) this.fail("This needs WebGL2, which your browser does not provide.");
        for (let attempt=0; attempt<14; ++attempt)
        {
            let canvas = document.getElementById(id);
            if (attempt > 0 || this.canvas === canvas)
            {
                let fresh = canvas.cloneNode(false);
                canvas.replaceWith(fresh);
                canvas = fresh;
            }
            if (this.setupGL(canvas)) return;
            await new Promise(resolve => setTimeout(resolve, 300 + 100*attempt));
        }
        this.fail("Your browser is not letting this page use the graphics card. This can happen after the card stopped responding, perhaps because something else was using it. Trying again in a minute or two should help.", true);
    }

    /** Returns whether it worked */
    this.setupGL = function(canvas)
    {
        this.canvas = canvas;
        let _gl = null;
        try
        {
            _gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true,
                                                antialias: false,
                                                alpha: false,
                                                powerPreference: "high-performance" });
        }
        catch (e) { console.warn('[Trinity]', e.message); }
        if (!_gl || _gl.isContextLost() || !_gl.getSupportedExtensions()) return false;
        this.gl = _gl;
        gl = _gl;

        // Phones and tablets have little memory to spare, and stop any page which takes too much
        let agent = navigator.userAgent;
        let card = _gl.getExtension('WEBGL_debug_renderer_info');
        this.card = card ? String(_gl.getParameter(card.UNMASKED_RENDERER_WEBGL)) : '';
        this.tiled = /Apple|Adreno|Mali|PowerVR/i.test(this.card); // (these take longer to switch between targets than others, so it is best to write as much as possible each time)
        this.handheld = /iPad|iPhone|iPod|Android|Mobile/i.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1) || /[?&]handheld\b/.test(window.location.search);

        // Rendering into floating point textures is essential, since that is how all the simulation state is updated. Phones and tablets often only
        // allow this with 16 bits. The few things which need 32 are then stored as integers with the same bits (see formatInfo, and FLOAT_ACCESS)
        this.fullFloat = !!gl.getExtension("EXT_color_buffer_float") && !/[?&]half\b/.test(window.location.search); // (add ?half to the address to test this)
        if (!this.fullFloat && !gl.getExtension("EXT_color_buffer_half_float"))
            this.fail("Your platform does not support rendering to floating point textures (EXT_color_buffer_float or EXT_color_buffer_half_float).");
        this.floatLinearExt = gl.getExtension("OES_texture_float_linear");
        this.parallelCompileExt = gl.getExtension("KHR_parallel_shader_compile");

        this.maxTargets = Math.min(gl.getParameter(gl.MAX_DRAW_BUFFERS),
                                   gl.getParameter(gl.MAX_COLOR_ATTACHMENTS));
        this.max3D = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE);
        this.maxTextureBytes = 2.0e9; // (Direct3D allows no more than 2 GB)

        // All passes are full-viewport triangles generated from gl_VertexID, so there is no vertex data at all
        this.emptyVAO = gl.createVertexArray();
        this.layeredTargets = new Map();
        this.emptyFloatTexture = null;
        this.allocatedBytes = 0; // by 3D textures

        // Find out how many layers can really be written at once. Many platforms (such as Apple's) also limit the total size of a pixel in all of them
        while (this.maxTargets > 1 && !canRender(this.maxTargets, 'rgba16f')) this.maxTargets = Math.floor(this.maxTargets/2);
        let wide = this.maxTargets;
        while (wide > 1 && !canRender(wide, 'rgba32f')) wide = Math.floor(wide/2);
        this.maxTargetBytes = Math.max(16*wide, Math.min(64, 8*this.maxTargets));
        if (/[?&]narrow\b/.test(window.location.search)) this.maxTargetBytes = Math.min(64, this.maxTargetBytes); // (to test this)

        // Browsers keep the results of compiling for the next visit. To see how long the first one takes, add ?cold to the address (see Profile.compiling)
        if (/[?&]cold\b/.test(window.location.search) && !this.cold)
        {
            this.cold = [];
            setInterval(() => { for (const program of this.cold) if (!program.took && program.isReady()) program.took = performance.now() - program.started; }, 20);
        }
        return !gl.isContextLost();
    }

    function canRender(count, format)
    {
        let texture = new GLU.Texture3D([4, 4, count], format);
        let fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        for (let n=0; n<count; ++n) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + n, texture.glName, 0, n);
        let ok = (gl.checkFramebufferStatus(gl.FRAMEBUFFER) == gl.FRAMEBUFFER_COMPLETE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fbo);
        texture.dispose();
        return ok;
    }

    /** The textures whose values are stored as the bits of integers, if this platform can not render to 32 bit floats, can only be read with
    *   fetchFloat (rather than texelFetch), and have to be declared as floatSampler3D */
    function floatAccess()
    {
        return GLU.fullFloat ? '#define floatSampler3D sampler3D\n#define fetchFloat(s, X) texelFetch(s, X, 0)\n'
                             : '#define floatSampler3D usampler3D\n#define fetchFloat(s, X) uintBitsToFloat(texelFetch(s, X, 0))\n';
    }

    /** A tiny texture, to bind to the samplers of this kind which are not used at the moment */
    this.emptyFloat = function()
    {
        if (!this.emptyFloatTexture) this.emptyFloatTexture = new GLU.Texture3D([1, 1, 1], 'rgba32f');
        return this.emptyFloatTexture;
    }

    /** Draw a single triangle which covers the whole viewport. */
    this.drawFullscreen = function()
    {
        gl.bindVertexArray(this.emptyVAO);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindVertexArray(null);
    }

    const FULLSCREEN_VERTEX_SHADER = `#version 300 es
precision highp float;
out vec2 vTexCoord;
void main()
{
    vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    vTexCoord = p;
    gl_Position = vec4(2.0*p - 1.0, 0.0, 1.0);
}
`;

    // Every fragment shader starts with this
    const FRAGMENT_PREAMBLE = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
precision highp usampler3D;
uniform int ZERO; // (this is never set. Starting a loop from it stops compilers from writing out every iteration, which takes some of them very long)
`;

    ///////////////////////////////////////////////////
    // GLU.Program
    ///////////////////////////////////////////////////

    /**
    * A linked vertex + fragment shader pair, which knows the type of all its uniforms. Drivers can take a long time over this, but most compile several at
    * once in the background. So this only starts it off, and finish has to be called later (which waits for it, unless isReady).
    * @constructor
    * @param {string} name           - identifies the program in error reports
    * @param {string} fragmentSource - GLSL (without the #version line)
    * @param {string} [vertexSource] - GLSL (without the #version line), defaults to a fullscreen triangle
    */
    this.Program = function(name, fragmentSource, vertexSource)
    {
        this.name = name;
        this.uniforms = null;
        let preamble = FRAGMENT_PREAMBLE;
        if (GLU.cold)
        {
            let zero = 'zero' + Math.floor(1.0e9*Math.random());
            preamble = preamble.replace('uniform int ZERO;', `uniform int ${zero};\n#define ZERO ${zero}\n`);
            this.started = performance.now();
            GLU.cold.push(this);
        }
        this.shaders = [[gl.VERTEX_SHADER, vertexSource ? "#version 300 es\n" + vertexSource : FULLSCREEN_VERTEX_SHADER],
                        [gl.FRAGMENT_SHADER, preamble + floatAccess() + '#line 1\n' + fragmentSource]].map(([type, source]) => {
            let shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            return shader;
        });
        this.program = gl.createProgram();
        this.shaders.forEach(shader => gl.attachShader(this.program, shader));
        gl.linkProgram(this.program);
    }

    /** Would finish return at once? */
    this.Program.prototype.isReady = function()
    {
        return !!this.uniforms || !this.program || !GLU.parallelCompileExt || gl.isContextLost() ||
               gl.getProgramParameter(this.program, GLU.parallelCompileExt.COMPLETION_STATUS_KHR);
    }

    /** Returns whether it compiled. Otherwise, this reports any errors in the code */
    this.Program.prototype.finish = function()
    {
        if (this.uniforms) return true;
        let program = this.program;
        if (!program) return false;
        if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        {
            let failed = gl.isContextLost();
            ['vertex', 'fragment'].forEach((type, n) => {
                if (failed || gl.getShaderParameter(this.shaders[n], gl.COMPILE_STATUS)) return;
                trinity.compile_error(this.name, type, gl.getShaderInfoLog(this.shaders[n]));
                failed = true;
            });
            if (!failed) trinity.link_error(this.name, gl.getProgramInfoLog(program));
            this.dispose();
            return false;
        }
        this.shaders.forEach(shader => gl.deleteShader(shader));
        this.shaders = [];
        this.uniforms = {};

        // Record the location and type of each uniform, and give each sampler its own texture unit
        let units = 0;
        let count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
        gl.useProgram(program);
        for (let i=0; i<count; ++i)
        {
            let info = gl.getActiveUniform(program, i);
            let uname = info.name.replace(/\[0\]$/, '');
            let u = { location: gl.getUniformLocation(program, info.name), type: info.type, size: info.size, unit: -1 };
            if (info.type == gl.SAMPLER_2D || info.type == gl.SAMPLER_3D || info.type == gl.UNSIGNED_INT_SAMPLER_3D)
            {
                u.unit = units++;
                gl.uniform1i(u.location, u.unit);
            }
            this.uniforms[uname] = u;
        }
        if (units > 16) console.warn(`[Trinity] the ${this.name} program reads from ${units} textures, which is more than many graphics cards allow`);
        return true;
    }

    this.Program.prototype.bind = function()
    {
        if (!this.uniforms) this.finish();
        if (!this.used) { this.used = true; GLU.fresh = true; } // (see GLU.Pacer)
        gl.useProgram(this.program);
        return this;
    }

    this.Program.prototype.has = function(name)
    {
        return name in this.uniforms;
    }

    /** Set uniforms from an object of name-value pairs (program must be bound).
    *   Values are numbers, arrays or textures. Names which the program does not use are ignored. */
    this.Program.prototype.set = function(values)
    {
        for (const name in values)
        {
            let u = this.uniforms[name];
            if (!u) continue;
            let v = values[name];
            switch (u.type)
            {
                case gl.FLOAT:       if (u.size > 1) gl.uniform1fv(u.location, v);
                                     else            gl.uniform1f(u.location, v);
                                     break;
                case gl.FLOAT_VEC2:  gl.uniform2fv(u.location, v); break;
                case gl.FLOAT_VEC3:  gl.uniform3fv(u.location, v); break;
                case gl.FLOAT_VEC4:  gl.uniform4fv(u.location, v); break;
                case gl.FLOAT_MAT3:  gl.uniformMatrix3fv(u.location, false, v); break;
                case gl.FLOAT_MAT4:  gl.uniformMatrix4fv(u.location, false, v); break;
                case gl.BOOL:
                case gl.INT:         gl.uniform1i(u.location, v); break;
                case gl.INT_VEC2:    gl.uniform2iv(u.location, v); break;
                case gl.INT_VEC3:    gl.uniform3iv(u.location, v); break;
                case gl.INT_VEC4:    gl.uniform4iv(u.location, v); break;
                case gl.SAMPLER_2D:
                case gl.SAMPLER_3D:
                case gl.UNSIGNED_INT_SAMPLER_3D:
                    gl.activeTexture(gl.TEXTURE0 + u.unit);
                    gl.bindTexture(v.target, v.glName);
                    break;
                default: console.error("[Trinity] unhandled type of uniform", name);
            }
        }
        return this;
    }

    this.Program.prototype.dispose = function()
    {
        this.shaders.forEach(shader => gl.deleteShader(shader));
        this.shaders = [];
        if (this.program) gl.deleteProgram(this.program);
        this.program = null;
        this.uniforms = null;
    }

    ///////////////////////////////////////////////////
    // Textures
    ///////////////////////////////////////////////////

    let textureCount = 0;

    function formatInfo(format)
    {
        switch (format)
        {
            case 'r8':      return { internal: gl.R8,      format: gl.RED,  type: gl.UNSIGNED_BYTE, channels: 1, bytes: 1,  filter: true  };
            case 'rgba8':   return { internal: gl.RGBA8,   format: gl.RGBA, type: gl.UNSIGNED_BYTE, channels: 4, bytes: 4,  filter: true  };
            case 'r16f':    return { internal: gl.R16F,    format: gl.RED,  type: gl.HALF_FLOAT,    channels: 1, bytes: 2,  filter: true  };
            case 'rg16f':   return { internal: gl.RG16F,   format: gl.RG,   type: gl.HALF_FLOAT,    channels: 2, bytes: 4,  filter: true  };
            case 'rgba16f': return { internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT,    channels: 4, bytes: 8,  filter: true  };
            case 'r32f':    return GLU.fullFloat ? { internal: gl.R32F,     format: gl.RED,          type: gl.FLOAT,        channels: 1, bytes: 4,  filter: false }
                                                 : { internal: gl.R32UI,    format: gl.RED_INTEGER,  type: gl.UNSIGNED_INT, channels: 1, bytes: 4,  filter: false, bits: true };
            case 'rgba32f': return GLU.fullFloat ? { internal: gl.RGBA32F,  format: gl.RGBA,         type: gl.FLOAT,        channels: 4, bytes: 16, filter: false }
                                                 : { internal: gl.RGBA32UI, format: gl.RGBA_INTEGER, type: gl.UNSIGNED_INT, channels: 4, bytes: 16, filter: false, bits: true };
            case 'rgba8ui': return { internal: gl.RGBA8UI, format: gl.RGBA_INTEGER, type: gl.UNSIGNED_BYTE, channels: 4, bytes: 4, filter: false };
        }
        throw new Error("Unknown texture format " + format);
    }

    /**
    * @constructor
    * @param {number[]} size  - [width, height]
    * @param {string} format  - one of the names in formatInfo
    * @param {object} [options] - {linear: bilinear filtering, repeat: wrap around, mips: allocate a mip chain, slanted: average over long thin areas, data: initial texels,
    *                              sampled: this is never rendered to (so can be 32-bit everywhere, without having to be stored as integers)}
    */
    this.Texture = function(size, format, options={})
    {
        this.id = textureCount++;
        this.target = gl.TEXTURE_2D;
        this.size = [size[0], size[1]];
        this.format = format;
        this.info = (options.sampled && format == 'rgba32f') ? { internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, channels: 4, bytes: 16, filter: false } : formatInfo(format);
        this.levels = options.mips ? 1 + Math.floor(Math.log2(Math.max(size[0], size[1]))) : 1;
        this.glName = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.glName);
        gl.texStorage2D(gl.TEXTURE_2D, this.levels, this.info.internal, size[0], size[1]);
        setSampling(gl.TEXTURE_2D, options.linear && this.info.filter, options.repeat, this.levels > 1);
        let anisotropic = options.slanted && gl.getExtension('EXT_texture_filter_anisotropic');
        if (anisotropic) gl.texParameterf(gl.TEXTURE_2D, anisotropic.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16.0, gl.getParameter(anisotropic.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
        if (options.data)
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size[0], size[1], this.info.format, dataType(options.data, this.info), options.data);
    }

    /**
    * A genuine 3D texture. Shaders sample it with hardware trilinear filtering, and kernels render into its layers.
    * @constructor
    * @param {number[]} size  - [Nx, Ny, Nz]
    * @param {string} format  - one of the names in formatInfo
    * @param {object} [options] - {linear: trilinear filtering, repeat: wrap around, mips: allocate a mip chain}
    */
    this.Texture3D = function(size, format, options={})
    {
        this.id = textureCount++;
        this.target = gl.TEXTURE_3D;
        this.size = [size[0], size[1], size[2]];
        this.format = format;
        this.info = formatInfo(format);
        this.levels = options.mips ? 1 + Math.floor(Math.log2(Math.max(size[0], size[1], size[2]))) : 1;
        this.glName = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_3D, this.glName);
        gl.texStorage3D(gl.TEXTURE_3D, this.levels, this.info.internal, size[0], size[1], size[2]);
        setSampling(gl.TEXTURE_3D, options.linear && this.info.filter, options.repeat, this.levels > 1);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, options.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        GLU.allocatedBytes += this.bytes();
    }

    function setSampling(target, linear, repeat, mips)
    {
        let wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
        let min = linear ? (mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR) : gl.NEAREST;
        gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap);
        gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
        gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, min);
        gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    }

    function dataType(data, info)
    {
        if (data instanceof Float32Array) return gl.FLOAT;
        if (data instanceof Uint16Array)  return gl.HALF_FLOAT;
        return info.type;
    }

    /** Size of the texture in bytes (excluding mips) */
    this.Texture3D.prototype.bytes = function()
    {
        return this.size[0]*this.size[1]*this.size[2]*this.info.bytes;
    }

    /** Upload texels to a range of layers, from an array with this.info.channels values per voxel */
    this.Texture3D.prototype.upload = function(data, firstLayer=0, numLayers=this.size[2])
    {
        gl.bindTexture(gl.TEXTURE_3D, this.glName);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, firstLayer, this.size[0], this.size[1], numLayers,
                         this.info.format, dataType(data, this.info), data);
    }

    /** Upload RGBA floats to a box of voxels, given its lowest corner and size */
    this.Texture3D.prototype.uploadBlock = function(corner, size, data)
    {
        let bytes = (this.info.type == gl.UNSIGNED_BYTE);
        if (bytes) data = Uint8Array.from(data, x => Math.round(255.0*Math.min(1.0, Math.max(0.0, x))));
        gl.bindTexture(gl.TEXTURE_3D, this.glName);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texSubImage3D(gl.TEXTURE_3D, 0, ...corner, ...size, gl.RGBA, bytes ? gl.UNSIGNED_BYTE : gl.FLOAT, data);
    }

    /** Read one layer back to the CPU, as RGBA floats */
    this.Texture3D.prototype.readLayer = function(layer, out)
    {
        let [w, h] = this.size;
        if (!out) out = new Float32Array(4*w*h);
        if (!this.readFBO) this.readFBO = gl.createFramebuffer();
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.readFBO);
        gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.glName, 0, layer);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        if (this.info.type == gl.UNSIGNED_BYTE)
        {
            let bytes = new Uint8Array(4*w*h);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
            for (let n=0; n<bytes.length; ++n) out[n] = bytes[n]/255.0;
        }
        else gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, out);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        return out;
    }

    this.Texture3D.prototype.generateMips = function()
    {
        gl.bindTexture(gl.TEXTURE_3D, this.glName);
        gl.generateMipmap(gl.TEXTURE_3D);
    }

    this.Texture.prototype.generateMips = function()
    {
        gl.bindTexture(gl.TEXTURE_2D, this.glName);
        gl.generateMipmap(gl.TEXTURE_2D);
    }

    this.Texture.prototype.dispose = this.Texture3D.prototype.dispose = function()
    {
        if (this.readFBO) gl.deleteFramebuffer(this.readFBO);
        for (const [key, targets] of GLU.layeredTargets)
        {
            if (!targets.ids.includes(this.id)) continue;
            targets.fbos.forEach(fbo => gl.deleteFramebuffer(fbo));
            GLU.layeredTargets.delete(key);
        }
        if (this.glName && this.bytes) GLU.allocatedBytes -= this.bytes();
        gl.deleteTexture(this.glName);
        this.glName = null;
    }

    /** Has the graphics driver given up? Nothing works any more then, and every check fails, until Trinity.context_lost starts again */
    this.isLost = function() { return gl.isContextLost(); }

    /**
    * Run a function which allocates textures, and return whether the GPU had enough memory for them.
    * (Graphics drivers often postpone the actual allocation, so this also touches the memory).
    * @param {function} allocate - returns the list of textures
    */
    this.tryAllocate = function(allocate)
    {
        while (gl.getError() != gl.NO_ERROR) {} // discard previous errors
        let textures = allocate();
        let ok = (gl.getError() == gl.NO_ERROR);
        for (const texture of textures)
        {
            if (!ok) break;
            if (texture.info.format != gl.RGBA_INTEGER) texture.clear();
            ok = (gl.getError() == gl.NO_ERROR) && !gl.isContextLost();
        }
        if (!ok) textures.forEach(texture => texture.dispose());
        return ok;
    }

    ///////////////////////////////////////////////////
    // 2D render targets
    ///////////////////////////////////////////////////

    /** Framebuffer which writes to one or more 2D textures (at the given mip level)
    * @constructor */
    this.RenderTarget = function(textures, level=0)
    {
        this.textures = textures;
        this.size = [Math.max(1, textures[0].size[0] >> level), Math.max(1, textures[0].size[1] >> level)];
        this.fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        textures.forEach(function(t, i) {
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t.glName, level);
        });
        gl.drawBuffers(textures.map((t, i) => gl.COLOR_ATTACHMENT0 + i));
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    /** Bind, and make the viewport match */
    this.RenderTarget.prototype.bind = function()
    {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.viewport(0, 0, this.size[0], this.size[1]);
    }

    /** Read the first of the textures back to the CPU, into an array of bytes or floats (4 per texel) */
    this.RenderTarget.prototype.read = function(out)
    {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        if (this.textures[0].info.bits) gl.readPixels(0, 0, this.size[0], this.size[1], gl.RGBA_INTEGER, gl.UNSIGNED_INT, new Uint32Array(out.buffer, out.byteOffset, out.length));
        else gl.readPixels(0, 0, this.size[0], this.size[1], gl.RGBA, (out instanceof Float32Array) ? gl.FLOAT : gl.UNSIGNED_BYTE, out);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return out;
    }

    /** Ask for a copy of the contents to be sent back to the CPU, as soon as the GPU has done everything submitted so far */
    this.RenderTarget.prototype.request = function()
    {
        let [w, h] = this.size;
        let info = this.textures[0].info;
        let bytes = (info.type == gl.UNSIGNED_BYTE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        if (!this.copy) this.copy = gl.createBuffer();
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.copy);
        if (!this.copySize) gl.bufferData(gl.PIXEL_PACK_BUFFER, this.copySize = (bytes ? 4 : 16)*w*h, gl.STREAM_READ);
        if (info.bits) gl.readPixels(0, 0, w, h, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
        else gl.readPixels(0, 0, w, h, gl.RGBA, bytes ? gl.UNSIGNED_BYTE : gl.FLOAT, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (this.fence) gl.deleteSync(this.fence);
        this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    }

    /** Wait until that arrives, in the form of an array of bytes or floats (4 per texel). This is a generator, see GLU.Kernel.jobs */
    this.RenderTarget.prototype.receive = function*(out)
    {
        while (!GLU.blocking && gl.clientWaitSync(this.fence, 0, 0) == gl.TIMEOUT_EXPIRED) yield GLU.WAIT;
        gl.deleteSync(this.fence);
        this.fence = null;
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.copy);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        return out;
    }

    /** Set all texels to zero */
    this.RenderTarget.prototype.clear = function()
    {
        this.bind();
        gl.clearColor(0.0, 0.0, 0.0, 0.0);
        gl.clear(gl.COLOR_BUFFER_BIT);
    }

    /** Set all voxels to zero */
    this.Texture3D.prototype.clear = function()
    {
        gl.clearColor(0.0, 0.0, 0.0, 0.0);
        let slab = Math.max(1, Math.min(GLU.maxTargets, Math.floor(GLU.maxTargetBytes/this.info.bytes)));
        for (const fbo of getLayeredTargets([this], slab))
        {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            if (this.info.bits) for (let n=0; n<slab; ++n) gl.clearBufferuiv(gl.COLOR, n, [0, 0, 0, 0]);
            else gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    this.RenderTarget.prototype.dispose = function(withTextures=true)
    {
        gl.deleteFramebuffer(this.fbo);
        if (this.copy) gl.deleteBuffer(this.copy);
        if (this.fence) gl.deleteSync(this.fence);
        if (withTextures) this.textures.forEach(t => t.dispose());
    }

    ///////////////////////////////////////////////////
    // GLU.Kernel
    ///////////////////////////////////////////////////

    /**
    * A function evaluated at every voxel of one or more 3D textures, i.e. what would be a compute shader elsewhere.
    *
    * WebGL2 has no compute shaders or image writes, but a framebuffer can be attached to individual layers of a 3D
    * texture. So each draw call covers a slab of several layers at once, using one render target per layer (and per field):
    *
    *         layer z+3  +-----------+ <- COLOR_ATTACHMENT3         Each fragment (i, j) runs the kernel at voxels
    *         layer z+2  +-----------+ <- COLOR_ATTACHMENT2         (i, j, z), (i, j, z+1), ... and writes each
    *         layer z+1  +-----------+ <- COLOR_ATTACHMENT1         result to its own attachment.
    *         layer z    +-----------+ <- COLOR_ATTACHMENT0
    *
    * With the usual limit of 8 render targets, a 128^3 grid takes just 16 draw calls to update.
    *
    * The source must define a function  void kernel(in ivec3 X, out vec4 field0, out vec4 field1, ...)
    * where X is the voxel index.
    *
    * @constructor
    * @param {string} name     - identifies the kernel in error reports
    * @param {string} source   - GLSL
    * @param {object} [options] - {fields: number of 3D textures written, slab: max number of layers per draw call,
    *                              preamble: statement to run once per fragment, precise: number of channels of the textures, if they have 32 bits}
    */
    this.Kernel = function(name, source, options={})
    {
        let fields = options.fields || 1;
        this.fields = fields;
        let bytes = options.precise ? 4*options.precise : 8;
        this.slab = Math.max(1, Math.min(Math.floor(GLU.maxTargets/fields), Math.floor(GLU.maxTargetBytes/(fields*bytes)), options.slab || 8));

        let bits = options.precise && !GLU.fullFloat;
        let { outputs, zeros, results, store } = layeredOutputs(this.slab, fields, bits);
        let main = `
uniform int uLayer;
uniform int uLayers;
${outputs}
void main()
{
    ivec2 ij = ivec2(gl_FragCoord.xy);
    ${options.preamble || ''}
${zeros}    for (int layer=0; layer<uLayers; ++layer)
    {
        vec4 ${results};
        kernel(ivec3(ij, uLayer + layer), ${results});
${store}    }
}
`;
        this.program = new GLU.Program(name, source + main);
    }

    /** GLSL which declares the outputs for each of the fields in several layers, and stores those of one of them. (This calls the kernel in a loop,
    *   because compiling as many copies of it as there are layers would take much longer) */
    function layeredOutputs(slab, fields, bits=false)
    {
        let results = Array.from({length: fields}, (_, f) => `result_${f}`);
        let code = { outputs: '', zeros: '', results: results.join(', '), store: '' };
        for (let k=0; k<slab; ++k)
        {
            let assign = '';
            results.forEach((result, f) => {
                let n = k*fields + f;
                code.outputs += `layout(location = ${n}) out ${bits ? 'uvec4' : 'vec4'} out_${n};\n`;
                code.zeros += `    out_${n} = ${bits ? 'uvec4(0u)' : 'vec4(0.0)'};\n`;
                assign += ` out_${n} = ${bits ? `floatBitsToUint(${result})` : result};`;
            });
            code.store += `        ${k ? 'else ' : ''}if (layer == ${k}) {${assign} }\n`;
        }
        return code;
    }

    /**
    * Evaluate the kernel at all voxels of the output textures (which must all have the same size).
    * This is a generator, which yields after each draw call the number of voxels updated by it (see GLU.Pacer).
    */
    this.Kernel.prototype.jobs = function*(outputs, uniforms)
    {
        let [w, h, d] = outputs[0].size;
        let program = this.program;
        program.finish();
        let fbos = getLayeredTargets(outputs, this.slab);
        let layer = program.uniforms['uLayer'] ? program.uniforms['uLayer'].location : null;
        let begin = () => {
            program.bind().set(uniforms);
            gl.viewport(0, 0, w, h);
            gl.bindVertexArray(GLU.emptyVAO);
        };
        begin();
        let pending = 0;
        for (let n=0; n<fbos.length; ++n)
        {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbos[n]);
            gl.uniform1i(layer, n*this.slab);
            if (n == 0 || n == fbos.length - 1) program.set({ uLayers: Math.min(this.slab, d - n*this.slab) });
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            pending += w*h*this.slab;
            if (pending > 1.0e6 && n+1 < fbos.length)
            {
                yield GLU.did(program.name, pending); // (anything may change the GL state here)
                pending = 0;
                begin();
            }
        }
        gl.bindVertexArray(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        yield GLU.did(program.name, pending);
    }

    /** As above, but all at once */
    this.Kernel.prototype.run = function(outputs, uniforms)
    {
        for (const work of this.jobs(outputs, uniforms)) {}
    }

    /** Calculate the mip levels of a texture, each from the previous one (which the kernel reads from source_sampler) */
    this.Kernel.prototype.mips = function(texture, uniforms)
    {
        this.program.finish();
        let layer = this.program.uniforms['uLayer'] ? this.program.uniforms['uLayer'].location : null;
        for (let level=1; level<texture.levels; ++level)
        {
            let size = texture.size.map(n => Math.max(1, n >> level));
            let fbos = getLayeredTargets([texture], this.slab, level);

            // Reading from a texture while writing to it is only allowed if it is clear that the levels are different
            gl.bindTexture(gl.TEXTURE_3D, texture.glName);
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_BASE_LEVEL, level - 1);
            gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAX_LEVEL, level - 1);

            this.program.bind().set(Object.assign({}, uniforms, { source_sampler: texture, uSize: size, uLevel: level }));
            gl.viewport(0, 0, size[0], size[1]);
            gl.bindVertexArray(GLU.emptyVAO);
            fbos.forEach((fbo, n) => {
                gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
                gl.uniform1i(layer, n*this.slab);
                this.program.set({ uLayers: Math.min(this.slab, size[2] - n*this.slab) });
                gl.drawArrays(gl.TRIANGLES, 0, 3);
            });
        }
        gl.bindVertexArray(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_3D, texture.glName);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_BASE_LEVEL, 0);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAX_LEVEL, texture.levels - 1);
    }

    this.Kernel.prototype.dispose = function()
    {
        this.program.dispose();
    }

    ///////////////////////////////////////////////////
    // GLU.ImageKernel
    ///////////////////////////////////////////////////

    /** A function evaluated at every pixel of a 2D render target, whose results are needed by the CPU. The source must define main().
    * (If the target has 32 bits, set options.precise)
    * @constructor */
    this.ImageKernel = function(name, source, options={})
    {
        if (options.precise && !GLU.fullFloat)
        {
            let output = /layout\s*\(.*?\)\s*out\s+vec4\s+(\w+)\s*;/.exec(source);
            source = source.replace(output[0], `layout(location = 0) out uvec4 bits; vec4 ${output[1]};`).replace(/\bvoid\s+main\s*\(\s*\)/, 'void evaluate()')
                   + `\nvoid main()\n{\n    evaluate();\n    bits = floatBitsToUint(${output[1]});\n}\n`;
        }
        this.program = new GLU.Program(name, source);
    }

    /** Evaluate it, and ask for the results. These can be collected later with target.receive, by when they have usually arrived already */
    this.ImageKernel.prototype.request = function*(target, uniforms)
    {
        target.bind();
        this.program.bind().set(uniforms);
        GLU.drawFullscreen();
        target.request();
        yield GLU.did(this.program.name, target.size[0]*target.size[1]);
    }

    this.ImageKernel.prototype.dispose = function()
    {
        this.program.dispose();
    }

    ///////////////////////////////////////////////////
    // GLU.BrickKernel
    ///////////////////////////////////////////////////

    /** A list of tiles within a pool texture, as instances to draw
    * @constructor */
    this.TileList = function()
    {
        this.rows = [];
        this.vao = gl.createVertexArray();
        this.instances = gl.createBuffer();
        gl.bindVertexArray(this.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
        for (const location of [0, 1])
        {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribDivisor(location, 1);
        }
        gl.bindVertexArray(null);
    }

    /** Specify the tiles, given for each layer of the pool a list of { tile: position in the pool, brick: position in the virtual grid, level: see js/bricks.js (optional) } */
    this.TileList.prototype.set = function(rows)
    {
        let total = rows.reduce((sum, row) => sum + row.length, 0);
        let data = new Int16Array(6*Math.max(1, total));
        let n = 0;
        this.rows = [];
        for (const row of rows)
        {
            this.rows.push({ first: n/6, count: row.length });
            for (const {tile, brick, level} of row)
            {
                data[n++] = tile[0]; data[n++] = tile[1];
                data[n++] = brick[0]; data[n++] = brick[1]; data[n++] = brick[2];
                data[n++] = level || 0;
            }
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    }

    this.TileList.prototype.dispose = function()
    {
        gl.deleteVertexArray(this.vao);
        gl.deleteBuffer(this.instances);
    }

    const BRICK_VERTEX_SHADER = `
precision highp float;
precision highp int;
precision highp sampler3D;
uniform vec3 uPoolTexels;
uniform int uTileSize;
uniform int uInset;
//CULL
layout(location = 0) in ivec2 aTile;     // position in the pool, within this row of tiles
layout(location = 1) in ivec4 aBrick;    // position in the virtual grid, and level
flat out ivec2 vOrigin;
flat out ivec4 vBrick;
void main()
{
    vOrigin = aTile*uTileSize;
    vBrick = aBrick;
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    gl_Position = vec4(2.0*(vec2(vOrigin) + mix(vec2(uInset), vec2(uTileSize - uInset), corner))/uPoolTexels.xy - 1.0, 0.0, 1.0);
#ifdef CULL
    if (texelFetch(busy_sampler, aBrick.xyz, 0).r == 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
#endif
}
`;

    /**
    * Like GLU.Kernel, but evaluated at the voxels of a sparse grid (see js/bricks.js), writing to its pool texture.
    * Each draw call covers a slab of the pool, and draws one square for each of the tiles which it intersects.
    * The kernel has the same form as for a regular grid. It also has access to the position of the texel being written, as brickTexel, and
    * that of the brick, as brickIndex (and its level, as brickLevel).
    *
    * In the options, brick is the size of the bricks (by default 16^3 voxels), border the number of extra voxels stored all
    * round each (by default 1), interior whether to leave those out, and fields the number of pools written (by default 1). If cull is set, it skips the
    * bricks for which the texture busy_sampler, which has one texel for each, contains zero. If largest is set, this does not replace what the pool contains. Instead it
    * keeps the larger of that and the result, for each of the channels.
    * @constructor
    */
    this.BrickKernel = function(name, source, options={})
    {
        let brick = options.brick || 16;
        let border = (options.border === undefined) ? 1 : options.border;
        this.tile = brick + 2*border;
        this.inset = options.interior ? border : 0;
        this.largest = !!options.largest;
        let fields = options.fields || 1;
        this.slab = [8, 6, 4, 3, 2, 1].find(n => this.tile % n == 0 && n <= Math.min(Math.floor(GLU.maxTargets/fields), options.slab || 6));
        let { outputs, zeros, results, store } = layeredOutputs(this.slab, fields);
        let main = `
${/ivec3 brickTexel;/.test(source) ? '' : 'ivec3 brickTexel, brickIndex; int brickLevel;'}
uniform int uLayer;       // first layer of the slab, in the pool
uniform int uTileLayer;   // the same relative to the tiles
uniform int uLayers;
flat in ivec2 vOrigin;
flat in ivec4 vBrick;
${outputs}
void main()
{
    ivec2 ij = ivec2(gl_FragCoord.xy);
    ivec3 X = vBrick.xyz*${brick} + ivec3(ij - vOrigin, uTileLayer) - ${border};
    brickIndex = vBrick.xyz;
    brickLevel = vBrick.w;
    ${options.preamble || ''}
${zeros}    for (int layer=0; layer<uLayers; ++layer)
    {
        vec4 ${results};
        ${this.inset ? `if (uTileLayer + layer < ${this.inset} || uTileLayer + layer >= ${this.tile - this.inset}) continue;` : ''}
        brickTexel = ivec3(ij, uLayer + layer);
        kernel(X + ivec3(0, 0, layer), ${results});
${store}    }
}
`;
        this.program = new GLU.Program(name, source + main, BRICK_VERTEX_SHADER.replace('//CULL', options.cull ? '#define CULL\nuniform sampler3D busy_sampler;' : ''));
    }

    /** Evaluate the kernel at all the voxels of a list of tiles, writing to a pool (or a list of them). This is a generator, see GLU.Kernel.jobs. */
    this.BrickKernel.prototype.jobs = function*(tiles, pools, uniforms)
    {
        pools = [].concat(pools);
        let pool = pools[0];
        let fbos = getLayeredTargets(pools, this.slab);
        let program = this.program;
        let begin = () => {
            program.bind().set(uniforms);
            program.set({ uPoolTexels: pool.size, uTileSize: this.tile, uInset: this.inset, uLayers: this.slab });
            gl.viewport(0, 0, pool.size[0], pool.size[1]);
            gl.bindVertexArray(tiles.vao);
            gl.bindBuffer(gl.ARRAY_BUFFER, tiles.instances);
            if (this.largest) { gl.enable(gl.BLEND); gl.blendEquation(gl.MAX); }
        };
        let end = () => { if (this.largest) { gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND); } };
        begin();
        let pending = 0;
        const perTile = this.tile*this.tile*this.slab;
        for (let row=0; row<tiles.rows.length; ++row)
        {
            let {first, count} = tiles.rows[row];
            if (!count) continue;
            for (let j=0; j<this.tile/this.slab; ++j)
            {
                if (pending > 1.0e6)
                {
                    end();
                    yield GLU.did(program.name, pending);
                    pending = 0;
                    begin();
                }
                gl.vertexAttribIPointer(0, 2, gl.SHORT, 12, 12*first);
                gl.vertexAttribIPointer(1, 4, gl.SHORT, 12, 12*first + 4);
                let layer = this.tile*row + this.slab*j;
                gl.bindFramebuffer(gl.FRAMEBUFFER, fbos[layer/this.slab]);
                program.set({ uLayer: layer, uTileLayer: this.slab*j });
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
                pending += perTile*count;
            }
        }
        end();
        gl.bindVertexArray(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        yield GLU.did(program.name, pending);
    }

    this.BrickKernel.prototype.dispose = function()
    {
        this.program.dispose();
    }

    // (see GLU.Program)
    for (const type of [this.Kernel, this.ImageKernel, this.BrickKernel])
    {
        type.prototype.isReady = function() { return this.program.isReady(); }
        type.prototype.finish = function() { return this.program.finish(); }
    }

    // The framebuffers needed to write to all layers of the given textures, a slab at a time (created on demand).
    function getLayeredTargets(textures, slab, level=0)
    {
        let ids = textures.map(t => t.id);
        let key = ids.join(',') + ':' + slab + ':' + level;
        let targets = GLU.layeredTargets.get(key);
        if (targets) return targets.fbos;

        let depth = Math.max(1, textures[0].size[2] >> level);
        let fbos = [];
        for (let z=0; z<depth; z+=slab)
        {
            let fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            let buffers = [];
            for (let k=0; k<slab; ++k)
            {
                for (let f=0; f<textures.length; ++f)
                {
                    let attachment = gl.COLOR_ATTACHMENT0 + buffers.length;
                    if (z+k < depth)
                    {
                        gl.framebufferTextureLayer(gl.FRAMEBUFFER, attachment, textures[f].glName, level, z+k);
                        buffers.push(attachment);
                    }
                    else buffers.push(gl.NONE);
                }
            }
            gl.drawBuffers(buffers);
            fbos.push(fbo);
        }
        let status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status != gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) // (see isLost)
            GLU.fail("Could not render into the layers of a 3D texture on this platform (status " + status + ").");
        GLU.layeredTargets.set(key, { ids: ids, fbos: fbos });
        return fbos;
    }

    ///////////////////////////////////////////////////
    // GLU.Pacer
    ///////////////////////////////////////////////////

    /** Yielded by a job which can not continue until something it asked for has arrived (see GLU.RenderTarget.receive) */
    this.WAIT = 'wait';

    /** Yielded by a job which is ready to continue, but should not yet */
    this.HOLD = 'hold';

    /** Jobs call this just before they yield some work, to say which program it was for (so that the time it takes can be predicted, see below) */
    this.did = function(name, work)
    {
        this.working = name;
        return work;
    }

    /**
    * Feeds work to the GPU in small batches, just fast enough to keep it busy.
    *
    * At high resolution a single timestep can take the GPU seconds. Submitting that much work in one go freezes the browser, and
    * worse, the operating system resets the graphics driver if it stops responding for too long (usually 2 seconds),
    * which kills the page. So jobs are written as generators which yield between draw calls, and this runs them a batch at a time. It uses
    * fences to find out how far the GPU has got, and never lets it fall behind by more than a given time.
    *
    * To do so it has to predict how long each batch will take. It learns how fast each of the programs is, in milliseconds per unit of the work reported by the jobs.
    *
    * Many drivers only finish compiling a program when it is first used. That can take them up to a second, during which nothing else can be drawn, even by
    * other programs. So this also waits after the first use of each, to let everything else catch up.
    *
    * @constructor
    * @param {number} latency - how far the GPU can fall behind, in milliseconds
    */
    this.Pacer = function(latency)
    {
        this.latency = latency;
        this.rates = {};          // the speed of each program
        this.pending = 0.0;       // how much work the GPU still has to do, in milliseconds
        this.batches = [];        // consisting of these
        this.waiting = false;     // is the job waiting for something?
        this.holding = false;     // has it been told to wait?
        this.settling = false;    // are we waiting for the first use of a program to finish?
        this.finished = 0.0;      // when the last batch to be completed was
        this.timer = /[?&]untimed\b/.test(window.location.search) ? null : gl.getExtension('EXT_disjoint_timer_query_webgl2'); // (which not all browsers have)
        this.queries = [];        // measurements which have not arrived yet
    }

    const TYPICAL_RATE = 1.0e-6;  // for programs which have not been used yet

    /** Improve the predictions, given how long something really took */
    this.Pacer.prototype.learn = function(parts, estimate, milliseconds)
    {
        let error = Math.min(5.0, Math.max(0.2, milliseconds/Math.max(1.0e-3, estimate)));
        for (const name in parts) this.rates[name] = Math.min(1.0e-3, Math.max(1.0e-10, this.rateOf(name)*Math.pow(error, 0.4*parts[name]/estimate)));
    }

    this.Pacer.prototype.rateOf = function(name) { return this.rates[name] || TYPICAL_RATE; }

    /** See how far the GPU has got */
    this.Pacer.prototype.poll = function()
    {
        let now = performance.now();
        while (this.batches.length && gl.clientWaitSync(this.batches[0].fence, 0, 0) != gl.TIMEOUT_EXPIRED)
        {
            let batch = this.batches.shift();
            gl.deleteSync(batch.fence);
            this.pending = Math.max(0.0, this.pending - batch.estimate);

            // Without a timer this can only tell that it finished at some point since the last time
            let took = now - Math.max(this.finished, batch.submitted);
            if (!this.timer && batch.parts && !batch.fresh)
            {
                if (this.batches.length || took < batch.estimate) this.learn(batch.parts, batch.estimate, took);
                else if (took - 4.0 > batch.estimate) this.learn(batch.parts, batch.estimate, took - 4.0);
            }
            this.finished = now;
        }
        if (!this.batches.length) this.pending = 0.0;
        while (this.queries.length && gl.getQueryParameter(this.queries[0].query, gl.QUERY_RESULT_AVAILABLE))
        {
            let {query, batch} = this.queries.shift();
            if (!batch.fresh) this.learn(batch.parts, batch.estimate, gl.getQueryParameter(query, gl.QUERY_RESULT)/1.0e6);
            gl.deleteQuery(query);
        }
    }

    /** Run a function which gives the GPU something to do, and keep track of it. This returns how long that should take each of the programs involved */
    this.Pacer.prototype.submit = function(work)
    {
        let query = this.timer ? gl.createQuery() : null;
        if (query) gl.beginQuery(this.timer.TIME_ELAPSED_EXT, query);
        GLU.fresh = false;
        let parts = work();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); // (some browsers attach something else to whichever is bound, when they come to draw the page)
        if (query) gl.endQuery(this.timer.TIME_ELAPSED_EXT);
        let estimate = Object.values(parts).reduce((sum, time) => sum + time, 0.0);
        if (estimate <= 0.0) { if (query) gl.deleteQuery(query); return; }

        let batch = { fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), submitted: performance.now(), estimate: estimate, parts: parts, fresh: !!GLU.fresh };
        this.batches.push(batch);
        this.pending += estimate;
        if (query) this.queries.push({ query: query, batch: batch });
        gl.flush();
    }

    /** Something else which is done again and again, and how long that takes now, in milliseconds */
    this.Pacer.prototype.repeat = function(name, work) { this.submit(() => { work(); return { [name]: this.costOf(name) }; }); }
    this.Pacer.prototype.costOf = function(name) { return 1.0e6*this.rateOf(name); }

    /** Submit as much of a job as the GPU is ready for. Returns whether all of it has been. */
    this.Pacer.prototype.advance = function(job)
    {
        this.poll();
        if (this.settling && this.batches.length) return false;
        this.settling = false;
        this.waiting = false;
        this.holding = false;
        let began = performance.now();
        while (true)
        {
            if (this.pending >= this.latency) return false;
            if (performance.now() - began > 8.0) return false; // (this is taking too much of the CPU's time, so let the browser do something else)

            let finished = false;
            this.submit(() => {
                let parts = {}, total = 0.0;
                while (total < 0.25*this.latency && !GLU.fresh)
                {
                    let next = job.next();
                    if (next.done) { finished = true; break; }
                    if (next.value === GLU.WAIT) { this.waiting = true; break; }
                    if (next.value === GLU.HOLD) { this.holding = true; break; }
                    let time = next.value*this.rateOf(GLU.working);
                    parts[GLU.working] = (parts[GLU.working] || 0.0) + time;
                    total += time;
                }
                return parts;
            });
            if (finished) return true;
            if (GLU.fresh) this.settling = true;
            if (this.settling || this.waiting || this.holding) return false;
        }
    }

    /** Is the GPU about to run out of things to do? */
    this.Pacer.prototype.ready = function()
    {
        this.poll();
        if (this.settling) return !this.batches.length;
        return this.waiting || this.pending < 0.6*this.latency;
    }

    /** Find out how fast the GPU is at the sort of work which the simulation consists of. Returns the time it takes, in milliseconds, to update a million
    *   voxels with 8 interpolated samples for each */
    this.benchmark = function()
    {
        const N = 96;
        let textures = [0, 1].map(() => new GLU.Texture3D([N, N, N], 'rgba16f', {linear: true}));
        let kernel = new GLU.Kernel('benchmark', `
uniform sampler3D source_sampler;
void kernel(in ivec3 X, out vec4 result)
{
    vec3 x = (vec3(X) + 0.5)/${N}.0;
    vec4 sum = vec4(0.1);
    for (int n=0; n<8; ++n) sum += textureLod(source_sampler, x + 0.04*sum.xyz + 0.01*float(n), 0.0);
    result = 0.1*sum;
}`);
        let run = passes => {
            let start = performance.now();
            for (let n=0; n<passes; ++n)
            {
                kernel.run([textures[1]], { source_sampler: textures[0] });
                textures.reverse();
            }
            textures[0].readLayer(0); // (this waits for it to finish)
            return performance.now() - start;
        };
        run(1); // (the first time, the driver has to finish compiling it)
        let passes = 2, time = run(passes);
        while (time < 12.0 && passes < 512) { passes *= 2; time = run(passes); }
        textures.forEach(t => t.dispose());
        kernel.dispose();
        return time/passes*1.0e6/(N*N*N);
    }

    /** Run a job to completion without interruption */
    this.complete = function(job)
    {
        let before = this.blocking;
        this.blocking = true;
        try { for (const work of job) {} }
        finally { this.blocking = before; }
    }

    ///////////////////////////////////////////////////
    // Failure
    ///////////////////////////////////////////////////

    /** Cover the page with an explanation of what went wrong */
    this.showFailure = function(title, message, canReload=false)
    {
        let div = document.createElement("div");
        div.className = "fatal-error";
        let heading = document.createElement("h1");
        heading.textContent = title;
        let text = document.createElement("p");
        text.textContent = message;
        div.append(heading, text);
        if (canReload)
        {
            let button = document.createElement("button");
            button.className = "main";
            button.textContent = "Reload";
            button.onclick = () => window.location.reload();
            div.append(button);
        }
        (document.getElementById("container") || document.body).appendChild(div);
        if (window.trinity) trinity.terminated = true;
    }

    this.fail = function(message, canReload=false)
    {
        this.showFailure("Trinity can't run here", message, canReload);
        throw new Error("[Trinity] " + message);
    }

}).apply(GLU);
