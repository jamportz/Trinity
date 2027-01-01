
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
        catch (e) { this.fail(e.message + ". This can't run in your browser."); }
        if (!_gl) this.fail("This needs WebGL2, which your browser or graphics driver does not provide.");
        this.gl = _gl;
        gl = _gl;

        // Rendering into floating point textures is essential, since that is how all the simulation state is updated
        if (!gl.getExtension("EXT_color_buffer_float"))
            this.fail("Your platform does not support EXT_color_buffer_float (rendering to float textures).");
        this.floatLinearExt = gl.getExtension("OES_texture_float_linear");
        this.parallelCompileExt = gl.getExtension("KHR_parallel_shader_compile");

        this.maxTargets = Math.min(gl.getParameter(gl.MAX_DRAW_BUFFERS),
                                   gl.getParameter(gl.MAX_COLOR_ATTACHMENTS));
        this.max3D = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE);
        this.maxTextureBytes = 2.0e9; // (Direct3D allows no more than 2 GB)

        // All passes are full-viewport triangles generated from gl_VertexID, so there is no vertex data at all
        this.emptyVAO = gl.createVertexArray();
        this.layeredTargets = new Map();
        this.allocatedBytes = 0; // by 3D textures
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
`;

    ///////////////////////////////////////////////////
    // GLU.Program
    ///////////////////////////////////////////////////

    /**
    * A linked vertex + fragment shader pair, which knows the type of all its uniforms.
    * @constructor
    * @param {string} name           - identifies the program in error reports
    * @param {string} fragmentSource - GLSL (without the #version line)
    * @param {string} [vertexSource] - GLSL (without the #version line), defaults to a fullscreen triangle
    */
    this.Program = function(name, fragmentSource, vertexSource)
    {
        this.name = name;
        this.program = null;
        this.uniforms = {};

        let vs = compile(name, gl.VERTEX_SHADER, vertexSource ? "#version 300 es\n" + vertexSource : FULLSCREEN_VERTEX_SHADER);
        let fs = compile(name, gl.FRAGMENT_SHADER, FRAGMENT_PREAMBLE + fragmentSource);
        if (!vs || !fs) return;

        let program = gl.createProgram();
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        {
            trinity.link_error(name, gl.getProgramInfoLog(program));
            gl.deleteProgram(program);
            return;
        }
        this.program = program;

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
    }

    function compile(name, type, source)
    {
        let shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        {
            trinity.compile_error(name, (type==gl.VERTEX_SHADER) ? 'vertex' : 'fragment', gl.getShaderInfoLog(shader));
            gl.deleteShader(shader);
            return null;
        }
        return shader;
    }

    this.Program.prototype.bind = function()
    {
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
        if (this.program) gl.deleteProgram(this.program);
        this.program = null;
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
            case 'r32f':    return { internal: gl.R32F,    format: gl.RED,  type: gl.FLOAT,         channels: 1, bytes: 4,  filter: false };
            case 'rgba32f': return { internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT,         channels: 4, bytes: 16, filter: false };
            case 'rgba8ui': return { internal: gl.RGBA8UI, format: gl.RGBA_INTEGER, type: gl.UNSIGNED_BYTE, channels: 4, bytes: 4, filter: false };
        }
        throw new Error("Unknown texture format " + format);
    }

    /**
    * @constructor
    * @param {number[]} size  - [width, height]
    * @param {string} format  - one of the names in formatInfo
    * @param {object} [options] - {linear: bilinear filtering, repeat: wrap around, mips: allocate a mip chain, data: initial texels}
    */
    this.Texture = function(size, format, options={})
    {
        this.id = textureCount++;
        this.target = gl.TEXTURE_2D;
        this.size = [size[0], size[1]];
        this.format = format;
        this.info = formatInfo(format);
        this.levels = options.mips ? 1 + Math.floor(Math.log2(Math.max(size[0], size[1]))) : 1;
        this.glName = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.glName);
        gl.texStorage2D(gl.TEXTURE_2D, this.levels, this.info.internal, size[0], size[1]);
        setSampling(gl.TEXTURE_2D, options.linear && this.info.filter, options.repeat, this.levels > 1);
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
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, out);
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
        gl.readPixels(0, 0, this.size[0], this.size[1], gl.RGBA, (out instanceof Float32Array) ? gl.FLOAT : gl.UNSIGNED_BYTE, out);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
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
        for (const fbo of getLayeredTargets([this], GLU.maxTargets))
        {
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    this.RenderTarget.prototype.dispose = function(withTextures=true)
    {
        gl.deleteFramebuffer(this.fbo);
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
    *                              preamble: statement to run once per fragment}
    */
    this.Kernel = function(name, source, options={})
    {
        let fields = options.fields || 1;
        this.fields = fields;
        this.slab = Math.max(1, Math.min(Math.floor(GLU.maxTargets/fields), options.slab || 8));

        let outputs = '';
        let calls = '';
        for (let k=0; k<this.slab; ++k)
        {
            let args = '';
            for (let f=0; f<fields; ++f)
            {
                outputs += `layout(location = ${k*fields + f}) out vec4 out_${k*fields + f};\n`;
                args += `, out_${k*fields + f}`;
            }
            calls += `    kernel(ivec3(ij, uLayer + ${k})${args});\n`;
        }
        let main = `
uniform int uLayer;
${outputs}
void main()
{
    ivec2 ij = ivec2(gl_FragCoord.xy);
    ${options.preamble || ''}
${calls}}
`;
        this.program = new GLU.Program(name, source + main);
        this.ok = (this.program.program !== null);
    }

    /**
    * Evaluate the kernel at all voxels of the output textures (which must all have the same size).
    * This is a generator, which yields after each draw call the number of voxels updated by it (see GLU.Pacer).
    */
    this.Kernel.prototype.jobs = function*(outputs, uniforms)
    {
        let [w, h, d] = outputs[0].size;
        let program = this.program;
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
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            pending += w*h*this.slab;
            if (pending > 1.0e6 && n+1 < fbos.length)
            {
                yield pending; // (anything may change the GL state here)
                pending = 0;
                begin();
            }
        }
        gl.bindVertexArray(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        yield pending;
    }

    /** As above, but all at once */
    this.Kernel.prototype.run = function(outputs, uniforms)
    {
        for (const work of this.jobs(outputs, uniforms)) {}
    }

    /** Calculate the mip levels of a texture, each from the previous one (which the kernel reads from source_sampler) */
    this.Kernel.prototype.mips = function(texture, uniforms)
    {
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
    * @constructor */
    this.ImageKernel = function(name, source)
    {
        this.program = new GLU.Program(name, source);
        this.ok = (this.program.program !== null);
    }

    /** Evaluate it, and wait for the results. This is a generator, see GLU.Kernel.jobs. */
    this.ImageKernel.prototype.jobs = function*(target, uniforms)
    {
        target.bind();
        this.program.bind().set(uniforms);
        GLU.drawFullscreen();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        yield GLU.SYNC;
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

    /** Specify the tiles, given for each layer of the pool a list of { tile: position in the pool, brick: position in the virtual grid } */
    this.TileList.prototype.set = function(rows)
    {
        let total = rows.reduce((sum, row) => sum + row.length, 0);
        let data = new Int16Array(6*Math.max(1, total));
        let n = 0;
        this.rows = [];
        for (const row of rows)
        {
            this.rows.push({ first: n/6, count: row.length });
            for (const {tile, brick} of row)
            {
                data[n++] = tile[0]; data[n++] = tile[1];
                data[n++] = brick[0]; data[n++] = brick[1]; data[n++] = brick[2];
                n++;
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
uniform vec3 uPoolTexels;
uniform int uTileSize;
layout(location = 0) in ivec2 aTile;     // position in the pool, within this row of tiles
layout(location = 1) in ivec3 aBrick;    // position in the virtual grid
flat out ivec2 vOrigin;
flat out ivec3 vBrick;
void main()
{
    vOrigin = aTile*uTileSize;
    vBrick = aBrick;
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    gl_Position = vec4(2.0*(vec2(vOrigin) + float(uTileSize)*corner)/uPoolTexels.xy - 1.0, 0.0, 1.0);
}
`;

    /**
    * Like GLU.Kernel, but evaluated at the voxels of a sparse grid (see js/bricks.js), writing to its pool texture.
    * Each draw call covers a slab of the pool, and draws one square for each of the tiles which it intersects.
    * The kernel has the same form as for a regular grid. It also has access to the position of the texel being written, as brickTexel.
    *
    * In the options, brick is the size of the bricks (by default 16^3 voxels), and border the number of extra voxels stored all
    * round each (by default 1).
    * @constructor
    */
    this.BrickKernel = function(name, source, options={})
    {
        let brick = options.brick || 16;
        let border = (options.border === undefined) ? 1 : options.border;
        this.tile = brick + 2*border;
        this.slab = [8, 6, 4, 3, 2, 1].find(n => this.tile % n == 0 && n <= Math.min(GLU.maxTargets, options.slab || 6));
        let outputs = '';
        let calls = '';
        for (let k=0; k<this.slab; ++k)
        {
            outputs += `layout(location = ${k}) out vec4 out_${k};\n`;
            calls += `    brickTexel = ivec3(ij, uLayer + ${k});\n    kernel(X + ivec3(0, 0, ${k}), out_${k});\n`;
        }
        let main = `
${/ivec3 brickTexel;/.test(source) ? '' : 'ivec3 brickTexel;'}
uniform int uLayer;       // first layer of the slab, in the pool
uniform int uTileLayer;   // the same relative to the tiles
flat in ivec2 vOrigin;
flat in ivec3 vBrick;
${outputs}
void main()
{
    ivec2 ij = ivec2(gl_FragCoord.xy);
    ivec3 X = vBrick*${brick} + ivec3(ij - vOrigin, uTileLayer) - ${border};
    ${options.preamble || ''}
${calls}}
`;
        this.program = new GLU.Program(name, source + main, BRICK_VERTEX_SHADER);
        this.ok = (this.program.program !== null);
    }

    /** Evaluate the kernel at all the voxels of a list of tiles. This is a generator, see GLU.Kernel.jobs. */
    this.BrickKernel.prototype.jobs = function*(tiles, pool, uniforms)
    {
        let fbos = getLayeredTargets([pool], this.slab);
        let program = this.program;
        let begin = () => {
            program.bind().set(uniforms);
            program.set({ uPoolTexels: pool.size, uTileSize: this.tile });
            gl.viewport(0, 0, pool.size[0], pool.size[1]);
            gl.bindVertexArray(tiles.vao);
            gl.bindBuffer(gl.ARRAY_BUFFER, tiles.instances);
        };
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
                    yield pending;
                    pending = 0;
                    begin();
                }
                gl.vertexAttribIPointer(0, 2, gl.SHORT, 12, 12*first);
                gl.vertexAttribIPointer(1, 3, gl.SHORT, 12, 12*first + 4);
                let layer = this.tile*row + this.slab*j;
                gl.bindFramebuffer(gl.FRAMEBUFFER, fbos[layer/this.slab]);
                program.set({ uLayer: layer, uTileLayer: this.slab*j });
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
                pending += perTile*count;
            }
        }
        gl.bindVertexArray(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        yield pending;
    }

    this.BrickKernel.prototype.dispose = function()
    {
        this.program.dispose();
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
        if (status != gl.FRAMEBUFFER_COMPLETE)
            GLU.fail("Could not render into the layers of a 3D texture on this platform (status " + status + ").");
        GLU.layeredTargets.set(key, { ids: ids, fbos: fbos });
        return fbos;
    }

    ///////////////////////////////////////////////////
    // GLU.Pacer
    ///////////////////////////////////////////////////

    /** Yielded by a job which needs all its previous GPU work to finish before continuing, e.g. to read back the results */
    this.SYNC = 'sync';

    /**
    * Feeds work to the GPU in small batches.
    *
    * At high resolution a single timestep can take the GPU seconds. Submitting that much work in one go freezes the browser, and
    * worse, the operating system resets the graphics driver if it stops responding for too long (usually 2 seconds),
    * which kills the page. So jobs are written as generators which yield between draw calls, and this runs them a batch at a time,
    * using fences to measure how long each batch takes, and never letting more than two batches queue up.
    *
    * @constructor
    * @param {number} target - how long each batch should keep the GPU busy, in milliseconds
    */
    this.Pacer = function(target)
    {
        this.target = target;
        this.quantum = 2.0e7;   // size of a batch, in the (arbitrary) units of work reported by jobs
        this.batches = [];
        this.waiting = false;
    }

    /** Submit the next batch of a job, if the GPU is ready for it. Returns whether the job is finished. */
    this.Pacer.prototype.advance = function(job)
    {
        while (this.batches.length)
        {
            let batch = this.batches[0];
            let status = gl.clientWaitSync(batch.fence, 0, 0);
            if (status == gl.TIMEOUT_EXPIRED) break;
            let now = performance.now();
            let elapsed = Math.max(1.0, now - Math.max(batch.start, this.finished || 0.0));
            this.finished = now;
            gl.deleteSync(batch.fence);
            this.batches.shift();
            if (batch.work > 0.25*this.quantum)
                this.quantum = Math.min(4.0e9, Math.max(1.0e6, this.quantum*Math.min(1.5, Math.max(0.4, this.target/elapsed))));
        }
        if (this.batches.length >= (this.waiting ? 1 : 2)) return false;
        this.waiting = false;

        let start = performance.now();
        let work = 0;
        let finished = false;
        while (work < this.quantum)
        {
            let next = job.next();
            if (next.done) { finished = true; break; }
            if (next.value === GLU.SYNC) { this.waiting = true; break; }
            work += next.value;
        }
        this.batches.push({ fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), start: start, work: work });
        gl.flush();
        return finished;
    }

    /** Run a job to completion without interruption */
    this.complete = function(job)
    {
        for (const work of job) {}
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

    this.fail = function(message)
    {
        this.showFailure("Trinity can't run here", message);
        throw new Error("[Trinity] " + message);
    }

}).apply(GLU);
