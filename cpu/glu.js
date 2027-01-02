/**
* Implements the part of js/gl.js which the solver uses, on the CPU instead of with WebGL.
*
* So exactly the same code runs the simulation (js/solver.js and the rest), and the same kernels do the work. Here each
* is translated from GLSL into C++ (which needs few changes, see cpu/glsl.h), then compiled and run on all cores.
*/

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const koffi = require('koffi');

const FORMATS = { r8: [0, 1, 1], rgba8: [1, 4, 4], r16f: [2, 1, 2], rg16f: [3, 2, 4], rgba16f: [4, 4, 8], r32f: [5, 1, 4], rgba32f: [6, 4, 16], rgba8ui: [7, 4, 4] };

const FLAGS = ['-std=c++17', '-O3', '-march=native', '-fPIC', '-shared', '-fno-math-errno', '-fno-trapping-math', '-ffp-contract=fast', '-w'];

/**
* @param {object} options - { threads, compiler, cache: directory for compiled code }
*/
module.exports = function(options = {})
{
    const GLU = { SYNC: 'sync', WAIT: 'wait', max3D: 1 << 20, maxTargets: 8, maxTextureBytes: Infinity, allocatedBytes: 0 };
    const cache = options.cache || path.join(os.homedir(), '.cache', 'trinity');
    fs.mkdirSync(cache, { recursive: true });

    const compiler = options.compiler || process.env.CXX || ['clang++', 'g++', 'c++'].find(c => !spawnSync(c, ['--version']).error);
    if (!compiler) throw new Error('A C++ compiler is needed (install clang or g++, or set CXX)');

    // Compile C++ source files, unless this was done before. Each is { name, source }, and the result is the list of libraries
    function build(files)
    {
        const headers = ['glsl.h', 'texture.h', 'leaves.h'].map(f => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('');
        const version = spawnSync(compiler, ['--version']).stdout.toString() + os.cpus()[0].model + FLAGS.join(' ');
        const jobs = [];
        const libraries = files.map(({name, source}) => {
            const hash = crypto.createHash('sha1').update(version + headers + source).digest('hex').slice(0, 16);
            const base = path.join(cache, `${name}-${hash}`);
            if (!fs.existsSync(base + '.so') && !jobs.includes(base))
            {
                fs.writeFileSync(base + '.cpp', source);
                jobs.push(base);
            }
            return base + '.so';
        });
        if (jobs.length)
        {
            console.log(`Compiling ${jobs.length} kernels with ${compiler}...`);
            const quote = s => `'${s.replace(/'/g, `'\\''`)}'`;
            const commands = jobs.map(base => `${quote(compiler)} ${FLAGS.join(' ')} -I${quote(__dirname)} -o ${quote(base + '.tmp')} ${quote(base + '.cpp')} -ldl -lpthread && mv ${quote(base + '.tmp')} ${quote(base + '.so')}`);
            const result = spawnSync('xargs', ['-0', '-P', String(os.cpus().length), '-n', '1', 'sh', '-c'], { input: commands.join('\0'), maxBuffer: 1 << 26 });
            const failed = jobs.find(base => !fs.existsSync(base + '.so'));
            if (failed) throw new Error(`Could not compile ${path.basename(failed)}:\n` + result.stderr.toString().split('\n').filter(line => /error/.test(line)).slice(0, 20).join('\n'));
        }
        return libraries;
    }

    const [runtimePath] = build([{ name: 'runtime', source: fs.readFileSync(path.join(__dirname, 'runtime.cpp'), 'utf8') }]);
    const library = koffi.load(runtimePath);
    const native = {
        start:         library.func('void start(int)'),
        stop:          library.func('void stop()'),
        threads:       library.func('int thread_count()'),
        create:        library.func('void* texture_create(int, int, int, int, int, int, int)'),
        destroy:       library.func('void texture_destroy(void*)'),
        clear:         library.func('void texture_clear(void*)'),
        clearTiles:    library.func('void tiles_clear(void*, void*, int)'),
        max:           library.func('double texture_max(void*, int)'),
        upload:        library.func('void texture_upload(void*, int, int, int, int, int, int, void*)'),
        uploadRaw:     library.func('void texture_upload_raw(void*, int, void*, double)'),
        readLayer:     library.func('void texture_read_layer(void*, int, void*)'),
        readBytes:     library.func('void texture_read_bytes(void*, void*)'),
        generateMips:  library.func('void texture_generate_mips(void*)'),
        memoryUsed:    library.func('double memory_used()'),
        loadKernel:    library.func('int kernel_load(const char*)'),
        runKernel:     library.func('void kernel_run(int, void*, void**, void**)'),
        runTiles:      library.func('void kernel_run_tiles(int, void*, void**, void**, void*, int)'),
        encodeLeaves:  library.func('void* leaves_encode(void*, int, int, double, void*, int, int, void*, void*, int, void*, void*, void*, void*)'),
        takeLeaves:    library.func('void leaves_take(void*, void*)')
    };
    native.start(options.threads || 0);
    process.on('exit', () => native.stop());
    GLU.native = native;
    GLU.koffi = koffi;
    GLU.library = library;
    GLU.threads = native.threads();
    if (!options.quiet) console.log(`Running on ${GLU.threads} threads`);

    ///////////////////////////////////////////////////////////////
    // Textures
    ///////////////////////////////////////////////////////////////

    let textureCount = 0;

    class Texture3D
    {
        constructor(size, format, options = {})
        {
            let [code, channels, bytes] = FORMATS[format];
            this.id = textureCount++;
            this.size = size.slice(0, 3);
            this.format = format;
            this.info = { channels: channels, bytes: bytes };
            this.levels = options.mips ? 1 + Math.floor(Math.log2(Math.max(...size))) : 1;
            this.pointer = native.create(...this.size, code, this.levels, options.repeat ? 1 : 0, options.tiled ? 1 : 0);
            if (!this.pointer) throw new Error('out of memory');
            this.glName = this.pointer;
            GLU.allocatedBytes += this.bytes();
        }
        bytes()                         { return this.size[0]*this.size[1]*this.size[2]*this.info.bytes; }
        upload(data, first = 0, count = this.size[2])
        {
            if (data instanceof Float32Array && this.format != 'r32f' && this.format != 'rgba32f')
                native.upload(this.pointer, 0, 0, first, this.size[0], this.size[1], count, data);
            else native.uploadRaw(this.pointer, first, data, data.byteLength);
        }
        uploadBlock(corner, size, data) { native.upload(this.pointer, ...corner, ...size, data); }
        readLayer(layer, out)
        {
            out = out || new Float32Array(4*this.size[0]*this.size[1]);
            native.readLayer(this.pointer, layer, out);
            return out;
        }
        clear()                         { native.clear(this.pointer); }
        generateMips()                  { native.generateMips(this.pointer); }
        dispose()
        {
            if (!this.pointer) return;
            GLU.allocatedBytes -= this.bytes();
            native.destroy(this.pointer);
            this.pointer = this.glName = null;
        }
    }

    class Texture extends Texture3D
    {
        constructor(size, format, options = {})
        {
            super([size[0], size[1], 1], format, options);
            if (options.data) this.upload(options.data);
        }
    }

    class RenderTarget
    {
        constructor(textures) { this.textures = textures; this.size = textures[0].size; }
        clear()               { this.textures.forEach(t => t.clear()); }
        dispose()             { this.textures.forEach(t => t.dispose()); }
        read(out)
        {
            if (out instanceof Float32Array) native.readLayer(this.textures[0].pointer, 0, out);
            else native.readBytes(this.textures[0].pointer, out);
            return out;
        }
        *receive(out)         { return this.read(out); }
    }

    // The tiles to run a kernel on, as [x, y, z within the pool, x, y, z within the virtual grid]
    class TileList
    {
        constructor() { this.data = new Int32Array(0); this.count = 0; }
        set(rows)
        {
            let tiles = rows.flat();
            this.count = tiles.length;
            this.data = new Int32Array(7*Math.max(1, this.count));
            tiles.forEach(({tile, brick, level}, n) => { this.data.set(tile, 7*n); this.data.set(brick, 7*n + 3); this.data[7*n + 6] = level || 0; });
        }
        dispose() {}
    }

    GLU.tryAllocate = function(allocate)
    {
        try { allocate(); return true; }
        catch (e) { return false; }
    }

    /** Give back the memory of a texture, whose contents are no longer needed (until it is next written to) */
    GLU.release = function(texture) { texture.clear(); }

    /** The same for some of the tiles of a sparse grid */
    GLU.releaseTiles = function(pool, tiles) { if (tiles.count) native.clearTiles(pool.pointer, tiles.data, tiles.count); }

    ///////////////////////////////////////////////////////////////
    // Translation of GLSL to C++
    ///////////////////////////////////////////////////////////////

    // Drop the code excluded by #if, #ifdef etc. (so that the uniforms declared there are not counted)
    function preprocess(code)
    {
        let macros = {};
        let stack = []; // for each open conditional: is this branch active, and was any branch so far?
        let evaluate = expression => {
            expression = expression.replace(/\bdefined\s*\(?\s*(\w+)\s*\)?/g, (m, name) => (name in macros) ? 1 : 0)
                                   .replace(/\b[A-Za-z_]\w*\b/g, name => (macros[name] || '0'));
            if (!/^[\d\s()!<>=&|+\-*\/%]*$/.test(expression)) throw new Error('can not evaluate #if ' + expression);
            return !!Function(`return (${expression});`)();
        };
        return code.split('\n').map(line => {
            let active = stack.every(s => s.active);
            let m = /^\s*#\s*(\w+)\s*(.*)$/.exec(line);
            if (!m) return active ? line : '';
            let [, directive, rest] = m;
            switch (directive)
            {
                case 'ifdef':  stack.push({ active: rest.trim() in macros }); stack[stack.length-1].done = stack[stack.length-1].active; return '';
                case 'ifndef': stack.push({ active: !(rest.trim() in macros) }); stack[stack.length-1].done = stack[stack.length-1].active; return '';
                case 'if':     { let a = active && evaluate(rest); stack.push({ active: a, done: a }); return ''; }
                case 'elif':   { let top = stack[stack.length-1]; top.active = !top.done && evaluate(rest); top.done = top.done || top.active; return ''; }
                case 'else':   { let top = stack[stack.length-1]; top.active = !top.done; top.done = true; return ''; }
                case 'endif':  stack.pop(); return '';
                case 'define':
                {
                    if (!active) return '';
                    let d = /^(\w+)(\(.*?\))?\s*(.*)$/.exec(rest);
                    macros[d[1]] = d[2] ? '' : d[3].trim();
                    return line;
                }
                case 'undef':  if (active) delete macros[rest.trim()]; return active ? line : '';
                default:       return '';
            }
        }).join('\n');
    }

    const COMPONENTS = { x: 'x', y: 'y', z: 'z', w: 'w', r: 'x', g: 'y', b: 'z', a: 'w', s: 'x', t: 'y', p: 'z', q: 'w' };

    function translate(source)
    {
        // Strip the comments, but keep their lines so that errors make sense
        let code = source.replace(/\/\*[\s\S]*?\*\//g, c => c.replace(/[^\n\\]/g, '')).replace(/\/\/.*$/gm, '').replace(/^\s*precision .*$/gm, '');
        code = '#define floatSampler3D sampler3D\n#define fetchFloat(s, X) texelFetch(s, X, 0)\n#define ZERO 0\n' + preprocess(code);

        // Uniforms become members of the class
        let uniforms = [];
        code = code.replace(/\buniform\s+(\w+)\s+(\w+)\s*;/g, (match, type, name) => {
            if (uniforms.some(u => u.name == name)) return '';
            if (type == 'floatSampler3D') type = 'sampler3D';
            uniforms.push({ type: type, name: name });
            return `${type} ${name};`;
        });

        // Parameters
        code = code.replace(/\b(?:inout|out)\s+(\w+)\s+(\w+)/g, '$1 &$2').replace(/([(,]\s*)(?:const\s+)?in\s+(\w+)/g, '$1$2');

        // Lists of values
        code = code.replace(/=\s*\w+\s*\[\s*\d*\s*\]\s*\(([\s\S]*?)\)\s*;/g, '= {$1};');

        // Constants, and numbers
        code = code.replace(/^const\s+(float|int|uint|bool)\b/gm, 'static constexpr $1');
        code = code.replace(/(?<![\w.])(\d+\.\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+)(?![\w.])/g, '$1f');

        // Swizzles
        let used = new Set();
        code = code.replace(/\.([xyzw]{1,4}|[rgba]{1,4}|[stpq]{1,4})\b(?!\s*\()(\s*(?:=(?!=)|\+=|-=|\*=|\/=))?/g, (match, letters, assignment) => {
            let name = letters.split('').map(c => COMPONENTS[c]).join('');
            if (name.length == 1) return '.' + name + (assignment || '');
            used.add(name);
            return assignment ? `.ref_${name}()${assignment}` : `.${name}()`;
        });
        let macro = allowed => [...used].filter(name => name.split('').every(c => allowed.includes(c)))
                                        .map(name => `SWIZZLE${name.length}(${name.split('').join(', ')})`).join(' ');
        let header = `#define SWIZZLES_2 ${macro('xy')}\n#define SWIZZLES_3 ${macro('xyz')}\n#define SWIZZLES_4 ${macro('xyzw')}\n#include "glsl.h"\n`;
        return { code: code, header: header, uniforms: uniforms };
    }

    const SIZES = { float: 1, int: 1, uint: 1, bool: 1, vec2: 2, vec3: 3, vec4: 4, ivec2: 2, ivec3: 3, ivec4: 4 };

    /** Translate a kernel into a complete C++ file. The loop is the body of the function which evaluates it over part of its domain. */
    function generate(source, loop)
    {
        let {code, header, uniforms} = translate(source);
        let setup = '', values = 0, textures = 0;
        for (const u of uniforms)
        {
            if (/sampler/.test(u.type)) setup += `    s.${u.name}.t = textures[${textures++}];\n`;
            else if (!(u.type in SIZES)) throw new Error('uniforms of type ' + u.type + ' are not supported on the CPU');
            else
            {
                let n = SIZES[u.type];
                let scalar = (u.type == 'bool') ? 'bool' : (u.type == 'uint') ? 'uint' : /^i/.test(u.type) ? 'int' : 'float';
                let args = Array.from({length: n}, (_, i) => `${scalar}(uniforms[${values + i}])`).join(', ');
                setup += `    s.${u.name} = ${(n == 1) ? args : `${u.type}(${args})`};\n`;
                values += n;
            }
        }
        return { uniforms: uniforms, values: values, textures: textures, source: `${header}
namespace {
struct Shader : Builtins
{
${code}
};

void setup(Shader& s, const double* uniforms, Texture* const* textures)
{
${setup}}

INLINE void store(const Texture* t, size_t index, vec4 v)
{
    storeTexel(t->mips[0].data + index*FORMAT_BYTES[t->format], t->format, _mm_loadu_ps(&v.x));
}

INLINE vec4 load(const Texture* t, size_t index)
{
    vec4 v;
    _mm_storeu_ps(&v.x, loadTexel(t->mips[0].data + index*FORMAT_BYTES[t->format], t->format));
    return v;
}
}

extern "C" void run(const double* uniforms, Texture* const* textures, Texture* const* outputs, long first, long last, const int* tiles)
{
    _mm_setcsr(_mm_getcsr() | 0x8040); // (flush denormals to zero)
    Shader prototype;
    setup(prototype, uniforms, textures);
${loop}}
` };
    }

    // Kernels are compiled together, when GLU.compile is called
    let pending = [];

    GLU.compile = function()
    {
        let libraries = build(pending.map(kernel => ({ name: kernel.name, source: kernel.generated.source })));
        pending.forEach((kernel, n) => {
            kernel.index = native.loadKernel(libraries[n]);
            if (kernel.index < 0) throw new Error('Could not load ' + libraries[n]);
        });
        pending = [];
    }

    function define(kernel, name, source, loop)
    {
        kernel.name = name;
        kernel.ok = true;
        kernel.generated = generate('#define CPU\n' + source, loop);
        pending.push(kernel);
    }

    // What kernels read from if they are not given a texture
    let blanks = {};
    function blank(type)
    {
        if (!blanks[type]) blanks[type] = new Texture3D([1, 1, 1], (type[0] == 'u') ? 'rgba8ui' : 'rgba16f');
        return blanks[type];
    }

    GLU.emptyFloat = () => null; // (see blank)

    function pack(kernel, values)
    {
        if (kernel.index === undefined) GLU.compile();
        let {uniforms, values: count, textures: textureCount} = kernel.generated;
        let numbers = new Float64Array(Math.max(1, count));
        let textures = [];
        let n = 0;
        for (const u of uniforms)
        {
            let v = values[u.name];
            if (/sampler/.test(u.type)) { textures.push((v || blank(u.type)).pointer); continue; }
            let size = SIZES[u.type];
            if (v === undefined) { n += size; continue; }
            if (size == 1) numbers[n++] = Number(v);
            else for (let i=0; i<size; ++i) numbers[n++] = Number(v[i]);
        }
        if (!textures.length) textures.push(null);
        return [numbers, textures];
    }

    // Time spent in each kernel
    GLU.profile = {};
    function timed(kernel, f)
    {
        let start = performance.now();
        f();
        let entry = GLU.profile[kernel.name] = GLU.profile[kernel.name] || { calls: 0, seconds: 0 };
        entry.calls++;
        entry.seconds += (performance.now() - start)/1000;
    }

    const names = count => Array.from({length: count}, (_, i) => `o${i}`);

    GLU.Kernel = class
    {
        constructor(name, source, options = {})
        {
            let outputs = names(options.fields || 1);
            define(this, name, source, `
    int w = outputs[0]->mips[0].w, h = outputs[0]->mips[0].h;
    for (long row=first; row<last; ++row)
    {
        Shader s = prototype;
        ${options.preamble ? 's.' + options.preamble : ''}
        int y = int(row % h), z = int(row/h);
        for (int x=0; x<w; ++x)
        {
            vec4 ${outputs.join(', ')};
            s.kernel(ivec3(x, y, z), ${outputs.join(', ')});
            size_t index = size_t(row)*w + x;
            ${outputs.map((o, i) => `store(outputs[${i}], index, ${o});`).join(' ')}
        }
    }
`);
        }

        *jobs(outputs, uniforms)
        {
            let args = pack(this, uniforms);
            timed(this, () => native.runKernel(this.index, ...args, outputs.map(t => t.pointer)));
            yield 1;
        }
        dispose() {}
    };

    GLU.BrickKernel = class
    {
        constructor(name, source, options = {})
        {
            if (!/ivec3 brickTexel;/.test(source)) source += '\nivec3 brickTexel;\nivec3 brickIndex;\nint brickLevel;\n';
            if (options.brick)
            {
                // Tiles of some other size than those of the smoke are stored like any other texture
                let border = (options.border === undefined) ? 1 : options.border;
                let size = options.brick + 2*border;
                let fields = Array.from({ length: options.fields || 1 }, (x, f) => f);
                define(this, name, source, `
    for (long n=first; n<last; ++n)
    {
        ivec3 tile = ivec3(tiles[7*n], tiles[7*n + 1], tiles[7*n + 2])*${size};
        ivec3 brick = ivec3(tiles[7*n + 3], tiles[7*n + 4], tiles[7*n + 5])*${options.brick};
        Shader s = prototype;
        s.brickIndex = ivec3(tiles[7*n + 3], tiles[7*n + 4], tiles[7*n + 5]);
        s.brickLevel = tiles[7*n + 6];
        ${options.cull ? 'if (Shader::texelFetch(s.busy_sampler, s.brickIndex, 0).x == 0.0f) continue;' : ''}
        ${options.preamble ? 's.' + options.preamble : ''}
        for (int z=0; z<${size}; ++z)
            for (int y=0; y<${size}; ++y)
            {
                size_t index = outputs[0]->mips[0].index(tile.x, tile.y + y, tile.z + z);
                for (int x=0; x<${size}; ++x, ++index)
                {
                    vec4 ${fields.map(f => 'o' + f).join(', ')};
                    s.brickTexel = tile + ivec3(x, y, z);
                    s.kernel(brick + ivec3(x, y, z) - ${border}, ${fields.map(f => 'o' + f).join(', ')});
                    ${fields.map(f => `store(outputs[${f}], index, o${f});`).join(' ')}
                }
            }
    }
`);
                return;
            }
            let fields = Array.from({ length: options.fields || 1 }, (x, f) => f);
            define(this, name, source, `
    for (long n=first; n<last; ++n)
    {
        ivec3 tile = ivec3(tiles[7*n], tiles[7*n + 1], tiles[7*n + 2])*TILE_SIZE;
        ivec3 brick = ivec3(tiles[7*n + 3], tiles[7*n + 4], tiles[7*n + 5])*16;
        size_t index = outputs[0]->tiledIndex(tile.x, tile.y, tile.z);
        Shader s = prototype;
        s.brickIndex = ivec3(tiles[7*n + 3], tiles[7*n + 4], tiles[7*n + 5]);
        s.brickLevel = tiles[7*n + 6];
        ${options.preamble ? 's.' + options.preamble : ''}
        for (int z=0; z<TILE_SIZE; ++z)
            for (int y=0; y<TILE_SIZE; ++y)
                for (int x=0; x<TILE_SIZE; ++x, ++index)
                {
                    vec4 ${fields.map(f => 'o' + f).join(', ')};
                    s.brickTexel = tile + ivec3(x, y, z);
                    s.kernel(brick + ivec3(x, y, z) - 1, ${fields.map(f => 'o' + f).join(', ')});
                    ${options.largest ? fields.map(f => `o${f} = Shader::max(o${f}, load(outputs[${f}], index));`).join(' ') : ''}
                    ${fields.map(f => `store(outputs[${f}], index, o${f});`).join(' ')}
                }
    }
`);
        }

        *jobs(tiles, pools, uniforms)
        {
            let args = pack(this, uniforms);
            if (tiles.count) timed(this, () => native.runTiles(this.index, ...args, [].concat(pools).map(p => p.pointer), tiles.data, tiles.count));
            yield 1;
        }
        dispose() {}
    };

    GLU.ImageKernel = class
    {
        constructor(name, source)
        {
            let output = /layout\s*\(.*?\)\s*out\s+vec4\s+(\w+)\s*;/.exec(source);
            source = source.replace(output[0], `vec4 ${output[1]};\nvec4 gl_FragCoord;`);
            define(this, name, source, `
    int w = outputs[0]->mips[0].w;
    for (long row=first; row<last; ++row)
    {
        Shader s = prototype;
        for (int x=0; x<w; ++x)
        {
            s.gl_FragCoord = vec4(x + 0.5f, row + 0.5f, 0.0f, 1.0f);
            s.main();
            store(outputs[0], size_t(row)*w + x, s.${output[1]});
        }
    }
`);
        }

        *jobs(target, uniforms)
        {
            let args = pack(this, uniforms);
            timed(this, () => native.runKernel(this.index, ...args, target.textures.map(t => t.pointer)));
            yield GLU.SYNC;
        }
        *request(target, uniforms) { yield* this.jobs(target, uniforms); }
        dispose() {}
    };

    for (const type of [GLU.Kernel, GLU.BrickKernel, GLU.ImageKernel])
    {
        type.prototype.isReady = () => true;
        type.prototype.finish = () => true;  // (they are all compiled together, see GLU.compile)
    }

    GLU.complete = function(job)
    {
        for (const work of job) {}
    }

    GLU.fail = function(message) { throw new Error(message); }

    return Object.assign(GLU, { Texture3D, Texture, RenderTarget, TileList });
}
