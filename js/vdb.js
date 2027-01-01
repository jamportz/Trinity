
/**
 * Reads and writes OpenVDB files (.vdb), in plain JavaScript with no dependencies.
 *
 * A .vdb file holds a number of named grids. Each stores its values in a shallow tree: a root node, which points to nodes of 32^3
 * children, which point to nodes of 16^3 children, which point to leaves of 8^3 voxels. Regions with no children have a
 * constant value. Each leaf and node also has a bit mask, which says which of its voxels are "active".
 *
 *   VDB.read(buffer)          parses an ArrayBuffer, and returns { version, metadata, grids }
 *   VDB.write(grids, metadata) returns the contents of a file, given a list of VDB.Grid
 *
 * Supports grids of floats (including half precision), doubles, integers and vectors, with any of the
 * compression schemes used by OpenVDB (ZIP, Blosc with LZ4, and active mask), as written by versions 3 onwards.
 *
 * @namespace VDB
 */
var VDB = {};

(function() {

    const MAGIC = 0x56444220;

    // Compression flags
    const ZIP = 1, ACTIVE_MASK = 2, BLOSC = 4;

    // File format versions which changed something relevant here
    const SELECTIVE_COMPRESSION = 220;
    const NODE_MASK_COMPRESSION = 222;
    const OLDEST_SUPPORTED = 218;

    // The supported types of value, as named in the type of a tree (e.g. "Tree_float_5_4_3")
    const VALUE_TYPES = {
        float:  { bytes: 4, components: 1, real: true,  read: (view, p) => view.getFloat32(p, true) },
        double: { bytes: 8, components: 1, real: true,  read: (view, p) => view.getFloat64(p, true) },
        half:   { bytes: 2, components: 1, real: true,  read: (view, p) => halfToFloat(view.getUint16(p, true)) },
        int32:  { bytes: 4, components: 1, real: false, read: (view, p) => view.getInt32(p, true) },
        int64:  { bytes: 8, components: 1, real: false, read: (view, p) => Number(view.getBigInt64(p, true)) },
        vec3s:  { bytes: 4, components: 3, real: true,  read: (view, p) => view.getFloat32(p, true) },
        vec3d:  { bytes: 8, components: 3, real: true,  read: (view, p) => view.getFloat64(p, true) },
        vec3i:  { bytes: 4, components: 3, real: false, read: (view, p) => view.getInt32(p, true) }
    };

    ///////////////////////////////////////////////////
    // Half precision numbers
    ///////////////////////////////////////////////////

    const halfTable = (function() {
        let table = new Float32Array(65536);
        for (let h=0; h<65536; ++h)
        {
            let sign = (h & 0x8000) ? -1 : 1;
            let exponent = (h >> 10) & 31;
            let mantissa = h & 1023;
            table[h] = sign*((exponent == 0)  ? mantissa*Math.pow(2, -24) :
                             (exponent == 31) ? (mantissa ? NaN : Infinity) :
                                                (1 + mantissa/1024)*Math.pow(2, exponent - 15));
        }
        return table;
    })();

    function halfToFloat(h) { return halfTable[h]; }

    const floatView = new Float32Array(1);
    const bitsView = new Uint32Array(floatView.buffer);

    // (rounds to nearest, with ties to even)
    function floatToHalf(x)
    {
        floatView[0] = x;
        let bits = bitsView[0];
        let sign = (bits >>> 16) & 0x8000;
        let magnitude = bits & 0x7fffffff;
        if (magnitude > 0x7f800000) return sign | 0x7e00;                   // NaN
        if (magnitude >= 0x477ff000) return sign | 0x7c00;                  // too large, so infinity
        if (magnitude < 0x38800000)                                         // denormal
            return sign | roundToEven(Math.abs(x)*16777216);
        let h = (magnitude - 0x38000000) >>> 13;
        let rest = magnitude & 0x1fff;
        if (rest > 0x1000 || (rest == 0x1000 && (h & 1))) h++;
        return sign | h;
    }

    function roundToEven(x)
    {
        let r = Math.round(x);
        return (r - x == 0.5 && (r & 1)) ? r - 1 : r;
    }

    ///////////////////////////////////////////////////
    // Decompression
    ///////////////////////////////////////////////////

    /** Decode a block of LZ4 data */
    function decodeLZ4(src, s, end, dst, d)
    {
        while (s < end)
        {
            let token = src[s++];
            let literals = token >> 4;
            if (literals == 15)
            {
                let b;
                do { b = src[s++]; literals += b; } while (b == 255);
            }
            for (let i=0; i<literals; ++i) dst[d++] = src[s++];
            if (s >= end) break;

            let offset = src[s] | (src[s+1] << 8);
            s += 2;
            let length = token & 15;
            if (length == 15)
            {
                let b;
                do { b = src[s++]; length += b; } while (b == 255);
            }
            length += 4;
            if (offset == 0 || offset > d) throw new Error('corrupt LZ4 data');
            for (let i=0, m=d-offset; i<length; ++i) dst[d++] = dst[m++];
        }
        return d;
    }

    /** Decode a Blosc (version 1) container */
    function decodeBlosc(src)
    {
        let view = new DataView(src.buffer, src.byteOffset, src.byteLength);
        let flags = src[2];
        let typesize = src[3];
        let nbytes = view.getUint32(4, true);
        let blocksize = view.getUint32(8, true);
        let out = new Uint8Array(nbytes);
        if (flags & 2) // stored without compression
        {
            out.set(src.subarray(16, 16 + nbytes));
            return out;
        }

        let codec = flags >> 5;
        if (codec != 1 && codec != 3) throw new Error('this file uses an unsupported Blosc codec (' + ['BloscLZ', 'LZ4', 'Snappy', 'Zlib', 'Zstd'][codec] + ')');
        let blocks = Math.ceil(nbytes/blocksize);
        let temp = new Uint8Array(blocksize);
        for (let n=0; n<blocks; ++n)
        {
            let size = Math.min(blocksize, nbytes - n*blocksize);
            let leftover = (size < blocksize);
            let split = !(flags & 0x10) && !leftover && typesize <= 16 && blocksize/typesize >= 128;
            let streams = split ? typesize : 1;
            let each = size/streams;
            let p = view.getUint32(16 + 4*n, true);
            for (let i=0; i<streams; ++i)
            {
                let compressed = view.getInt32(p, true);
                p += 4;
                if (compressed == each) temp.set(src.subarray(p, p + each), i*each);
                else if (codec == 1)    decodeLZ4(src, p, p + compressed, temp, i*each);
                else                    temp.set(inflate(src.subarray(p, p + compressed), each), i*each);
                p += compressed;
            }

            // The bytes of each value were separated into different streams ("shuffled"), so put them back together
            let base = n*blocksize;
            if (flags & 1 && typesize > 1)
            {
                let count = Math.floor(size/typesize);
                for (let b=0; b<typesize; ++b)
                    for (let i=0, q=base+b; i<count; ++i, q+=typesize) out[q] = temp[b*count + i];
                for (let i=count*typesize; i<size; ++i) out[base + i] = temp[i];
            }
            else if (flags & 4) throw new Error('this file uses Blosc bit shuffling, which is not supported');
            else out.set(temp.subarray(0, size), base);
        }
        return out;
    }

    /** Decode zlib data (RFC 1950 and 1951), given the size of the result */
    function inflate(src, size)
    {
        let out = new Uint8Array(size);
        let d = 0, s = 2, bits = 0, count = 0;
        let need = n => { while (count < n) { bits |= src[s++] << count; count += 8; } };
        let get = n => { if (n == 0) return 0; need(n); let v = bits & ((1 << n) - 1); bits >>>= n; count -= n; return v; };

        let build = lengths => {
            let counts = new Uint16Array(16), offsets = new Uint16Array(16), symbols = new Uint16Array(lengths.length);
            for (const l of lengths) counts[l]++;
            counts[0] = 0;
            for (let i=1; i<16; ++i) offsets[i] = offsets[i-1] + counts[i-1];
            lengths.forEach((l, i) => { if (l) symbols[offsets[l]++] = i; });
            return { counts: counts, symbols: symbols };
        };
        let decode = tree => {
            let code = 0, first = 0, index = 0;
            for (let length=1; length<16; ++length)
            {
                code |= get(1);
                let n = tree.counts[length];
                if (code - n < first) return tree.symbols[index + (code - first)];
                index += n;
                first = (first + n) << 1;
                code <<= 1;
            }
            throw new Error('corrupt ZIP data');
        };

        const lengthBase  = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
        const lengthExtra = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
        const distBase    = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
        const distExtra   = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];

        let last;
        do
        {
            last = get(1);
            let type = get(2);
            if (type == 0)
            {
                bits = count = 0;
                let n = src[s] | (src[s+1] << 8);
                s += 4;
                out.set(src.subarray(s, s + n), d);
                s += n;
                d += n;
                continue;
            }
            let literalTree, distTree;
            if (type == 1)
            {
                literalTree = build(Array.from({length: 288}, (_, i) => (i < 144) ? 8 : (i < 256) ? 9 : (i < 280) ? 7 : 8));
                distTree = build(new Array(30).fill(5));
            }
            else
            {
                let nl = get(5) + 257, nd = get(5) + 1, nc = get(4) + 4;
                let lengths = new Array(19).fill(0);
                for (let i=0; i<nc; ++i) lengths[[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15][i]] = get(3);
                let codeTree = build(lengths);
                let all = [];
                while (all.length < nl + nd)
                {
                    let symbol = decode(codeTree);
                    if (symbol < 16) all.push(symbol);
                    else
                    {
                        let value = (symbol == 16) ? all[all.length-1] : 0;
                        let repeat = (symbol == 16) ? 3 + get(2) : (symbol == 17) ? 3 + get(3) : 11 + get(7);
                        while (repeat--) all.push(value);
                    }
                }
                literalTree = build(all.slice(0, nl));
                distTree = build(all.slice(nl));
            }
            while (true)
            {
                let symbol = decode(literalTree);
                if (symbol < 256) out[d++] = symbol;
                else if (symbol == 256) break;
                else
                {
                    let length = lengthBase[symbol - 257] + get(lengthExtra[symbol - 257]);
                    let code = decode(distTree);
                    let m = d - distBase[code] - get(distExtra[code]);
                    while (length--) out[d++] = out[m++];
                }
            }
        }
        while (!last);
        return out;
    }

    ///////////////////////////////////////////////////
    // Compression
    ///////////////////////////////////////////////////

    const hashTable = new Int32Array(4096);

    /** Compress a block with LZ4. Returns its size, or 0 if it would not get any smaller. */
    function encodeLZ4(src, start, size, dst, d, limit)
    {
        hashTable.fill(-1);
        let end = start + size;
        let matchLimit = end - 12; // (the format requires that the last few bytes are literals)
        let anchor = start, s = start, first = d;
        let writeLength = n => { while (n >= 255) { dst[d++] = 255; n -= 255; } dst[d++] = n; };
        while (s < matchLimit)
        {
            let sequence = src[s] | (src[s+1] << 8) | (src[s+2] << 16) | (src[s+3] << 24);
            let h = Math.imul(sequence, -1640531535) >>> 20;
            let m = hashTable[h];
            hashTable[h] = s;
            if (m < 0 || s - m > 65535 || src[m] != src[s] || src[m+1] != src[s+1] || src[m+2] != src[s+2] || src[m+3] != src[s+3])
            {
                s++;
                continue;
            }
            let length = 4;
            while (s + length < end - 5 && src[m + length] == src[s + length]) length++;
            let literals = s - anchor;
            if (d + literals + 16 + length/255 > limit) return 0;
            dst[d++] = (Math.min(literals, 15) << 4) | Math.min(length - 4, 15);
            if (literals >= 15) writeLength(literals - 15);
            for (let i=anchor; i<s; ++i) dst[d++] = src[i];
            dst[d++] = (s - m) & 255;
            dst[d++] = (s - m) >> 8;
            if (length - 4 >= 15) writeLength(length - 4 - 15);
            s += length;
            anchor = s;
        }
        let literals = end - anchor;
        if (d + literals + 8 + literals/255 > limit) return 0;
        dst[d++] = Math.min(literals, 15) << 4;
        if (literals >= 15) writeLength(literals - 15);
        for (let i=anchor; i<end; ++i) dst[d++] = src[i];
        return d - first;
    }

    const scratch = { shuffled: new Uint8Array(0), out: new Uint8Array(0) };

    /** Wrap data in a Blosc container, with shuffling and LZ4. Returns null if it would not get any smaller. */
    function encodeBlosc(src, typesize)
    {
        let size = src.length;
        if (size < 128) return null;
        if (scratch.shuffled.length < size) { scratch.shuffled = new Uint8Array(size); scratch.out = new Uint8Array(2*size + 64); }
        let {shuffled, out} = scratch;
        let count = size/typesize;
        for (let b=0; b<typesize; ++b)
            for (let i=0, q=b; i<count; ++i, q+=typesize) shuffled[b*count + i] = src[q];

        let split = (typesize <= 16 && count >= 128);
        let streams = split ? typesize : 1;
        let each = size/streams;
        let view = new DataView(out.buffer);
        let p = 20;
        for (let i=0; i<streams; ++i)
        {
            let compressed = encodeLZ4(shuffled, i*each, each, out, p + 4, p + 4 + each);
            if (!compressed)
            {
                out.set(shuffled.subarray(i*each, (i + 1)*each), p + 4);
                compressed = each;
            }
            view.setInt32(p, compressed, true);
            p += 4 + compressed;
        }
        if (p >= size) return null;
        out[0] = 2;                                 // format version
        out[1] = 1;                                 // version of the codec's format
        out[2] = 1 | (split ? 0 : 0x10) | (1 << 5); // shuffled, LZ4
        out[3] = typesize;
        view.setUint32(4, size, true);
        view.setUint32(8, size, true);              // (as a single block)
        view.setUint32(12, p, true);
        view.setUint32(16, 20, true);
        return out.slice(0, p);
    }

    ///////////////////////////////////////////////////
    // Reading
    ///////////////////////////////////////////////////

    function Reader(buffer)
    {
        this.view = new DataView(buffer);
        this.bytes = new Uint8Array(buffer);
        this.p = 0;
    }

    Reader.prototype.u8     = function() { return this.bytes[this.p++]; }
    Reader.prototype.i32    = function() { this.p += 4; return this.view.getInt32(this.p - 4, true); }
    Reader.prototype.u32    = function() { this.p += 4; return this.view.getUint32(this.p - 4, true); }
    Reader.prototype.i64    = function() { this.p += 8; return Number(this.view.getBigInt64(this.p - 8, true)); }
    Reader.prototype.f64    = function() { this.p += 8; return this.view.getFloat64(this.p - 8, true); }
    Reader.prototype.take   = function(n)
    {
        if (n < 0 || this.p + n > this.bytes.length) throw new Error('the file is truncated or corrupt');
        this.p += n;
        return this.bytes.subarray(this.p - n, this.p);
    }
    Reader.prototype.string = function() { return new TextDecoder().decode(this.take(this.u32())); }

    Reader.prototype.metadata = function()
    {
        let result = {};
        let count = this.u32();
        for (let n=0; n<count; ++n)
        {
            let name = this.string();
            let type = this.string();
            let size = this.u32();
            let data = this.take(size);
            let view = new DataView(data.buffer, data.byteOffset, data.byteLength);
            let info = VALUE_TYPES[type];
            if (type == 'string')    result[name] = new TextDecoder().decode(data);
            else if (type == 'bool') result[name] = (data[0] != 0);
            else if (info)
            {
                let values = Array.from({length: info.components}, (_, i) => info.read(view, i*info.bytes));
                result[name] = (info.components == 1) ? values[0] : values;
            }
        }
        return result;
    }

    // Returns the matrix (as rows) which maps from index to world space
    Reader.prototype.transform = function()
    {
        let type = this.string();
        let vec = () => [this.f64(), this.f64(), this.f64()];
        let t = [0, 0, 0], s = [1, 1, 1];
        switch (type)
        {
            case 'UniformScaleMap':
            case 'ScaleMap':
                s = vec();
                for (let n=0; n<4; ++n) vec();
                break;
            case 'UniformScaleTranslateMap':
            case 'ScaleTranslateMap':
                t = vec();
                s = vec();
                for (let n=0; n<4; ++n) vec();
                break;
            case 'TranslationMap':
                t = vec();
                break;
            case 'AffineMap':
            case 'UnitaryMap':
            {
                let m = Array.from({length: 16}, () => this.f64()); // (acts on row vectors, from the right)
                return [[m[0], m[4], m[8], m[12]], [m[1], m[5], m[9], m[13]], [m[2], m[6], m[10], m[14]]];
            }
            default: throw new Error('grids with a transform of type ' + type + ' are not supported');
        }
        return [[s[0], 0, 0, t[0]], [0, s[1], 0, t[1]], [0, 0, s[2], t[2]]];
    }

    function GridReader(reader, version, type, half, compression)
    {
        this.reader = reader;
        this.version = version;
        this.type = type;
        this.components = type.components;
        this.stored = half ? VALUE_TYPES.half : type; // how the values are stored
        this.half = half;
        this.compression = compression;
        this.leaves = [];
        this.tiles = [];
    }

    GridReader.prototype.value = function()
    {
        let v = [];
        for (let c=0; c<this.components; ++c)
        {
            v.push(this.type.read(this.reader.view, this.reader.p));
            this.reader.p += this.type.bytes;
        }
        return v;
    }

    // Read an array of the given number of values, as floats
    GridReader.prototype.array = function(count)
    {
        let R = this.reader;
        let out = new Float32Array(count*this.components);
        if (this.half && count < 1) return out;
        let size = count*this.components*this.stored.bytes;
        let data;
        if (this.compression & (BLOSC | ZIP))
        {
            let n = R.i64();
            if (n <= 0) data = R.take(-n);
            else data = (this.compression & BLOSC) ? decodeBlosc(R.take(n)) : inflate(R.take(n), size);
        }
        else data = R.take(size);
        if (data.length < size) throw new Error('the file is truncated or corrupt');
        let view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        if (this.half)
            for (let i=0; i<out.length; ++i) out[i] = halfTable[data[2*i] | (data[2*i+1] << 8)];
        else
            for (let i=0; i<out.length; ++i) out[i] = this.stored.read(view, i*this.stored.bytes);
        return out;
    }

    // Read the values of a node or leaf
    GridReader.prototype.values = function(count, mask)
    {
        let R = this.reader;
        let scheme = (this.version >= NODE_MASK_COMPRESSION) ? R.u8() : 6;
        let inactive1 = this.background;
        let inactive0 = (scheme == 0) ? this.background : this.background.map(x => -x);
        if (scheme == 2 || scheme == 4 || scheme == 5) inactive0 = this.value();
        if (scheme == 5) inactive1 = this.value();
        let selection = (scheme == 3 || scheme == 4 || scheme == 5) ? R.take(count/8) : null;

        let masked = (this.compression & ACTIVE_MASK) && scheme != 6 && this.version >= NODE_MASK_COMPRESSION;
        if (!masked) return this.array(count);

        // Only the active values are stored
        let active = this.array(countBits(mask));
        let C = this.components;
        let out = new Float32Array(count*C);
        for (let i=0, a=0; i<count; ++i)
        {
            if (mask[i >> 3] & (1 << (i & 7)))
                for (let c=0; c<C; ++c) out[i*C + c] = active[a++];
            else
            {
                let v = (selection && (selection[i >> 3] & (1 << (i & 7)))) ? inactive1 : inactive0;
                for (let c=0; c<C; ++c) out[i*C + c] = v[c];
            }
        }
        return out;
    }

    const bitCounts = Uint8Array.from({length: 256}, (_, i) => { let n = 0; while (i) { n += i & 1; i >>= 1; } return n; });
    function countBits(mask)
    {
        let n = 0;
        for (let i=0; i<mask.length; ++i) n += bitCounts[mask[i]];
        return n;
    }

    // Read the structure of the tree below a node, whose children have the given log2 dimensions
    GridReader.prototype.topology = function(origin, levels)
    {
        let R = this.reader;
        let log2 = levels[0];
        if (levels.length == 1)
        {
            this.leaves.push({ origin: origin, mask: R.take((1 << 3*log2)/8) });
            return;
        }
        let count = 1 << 3*log2;
        let childMask = R.take(count/8);
        let valueMask = R.take(count/8);
        let below = levels.slice(1).reduce((a, b) => a + b, 0); // log2 of the size of each child in voxels
        let childless = count - countBits(childMask);
        let values;
        if (this.version >= NODE_MASK_COMPRESSION) values = this.values(count, valueMask);
        else
        {
            // older files leave out the entries with children
            let packed = this.values(childless, valueMask);
            values = new Float32Array(count*this.components);
            for (let i=0, q=0; i<count; ++i)
                if (!(childMask[i >> 3] & (1 << (i & 7))))
                    for (let c=0; c<this.components; ++c) values[i*this.components + c] = packed[q++];
        }
        let isBackground = v => this.background.every((b, c) => v[c] == b);
        let position = i => [origin[0] + ((i >> 2*log2) << below),
                             origin[1] + (((i >> log2) & ((1 << log2) - 1)) << below),
                             origin[2] + ((i & ((1 << log2) - 1)) << below)];
        for (let i=0; i<count; ++i)
        {
            let bit = 1 << (i & 7);
            if (childMask[i >> 3] & bit) continue;
            let active = (valueMask[i >> 3] & bit) != 0;
            let value = Array.from(values.subarray(i*this.components, (i + 1)*this.components));
            if (active || !isBackground(value)) this.tiles.push({ origin: position(i), size: 1 << below, value: value, active: active });
        }
        for (let i=0; i<count; ++i)
            if (childMask[i >> 3] & (1 << (i & 7))) this.topology(position(i), levels.slice(1));
    }

    GridReader.prototype.read = function(levels)
    {
        let R = this.reader;
        R.i32(); // number of buffers (always 1)
        this.background = this.value();
        let tiles = R.u32();
        let children = R.u32();
        let size = 1 << levels.reduce((a, b) => a + b, 0);
        for (let n=0; n<tiles; ++n)
        {
            let origin = [R.i32(), R.i32(), R.i32()];
            let value = this.value();
            this.tiles.push({ origin: origin, size: size, value: value, active: R.u8() != 0 });
        }
        for (let n=0; n<children; ++n)
            this.topology([R.i32(), R.i32(), R.i32()], levels);

        // The values of the leaves follow separately, in the same order
        let log2 = levels[levels.length - 1];
        for (const leaf of this.leaves)
        {
            leaf.mask = R.take((1 << 3*log2)/8);
            let buffers = 1;
            if (this.version < NODE_MASK_COMPRESSION)
            {
                R.take(12);
                buffers = R.u8();
            }
            leaf.values = this.values(1 << 3*log2, leaf.mask);
            for (let n=1; n<buffers; ++n) this.array(1 << 3*log2);
        }
    }

    /**
    * Parse a .vdb file.
    *
    * Each grid of the result has:
    *   name, type ('float', 'vec3s', ...), components (values per voxel), half (was it stored in half precision?), metadata,
    *   transform (3 rows of 4, mapping index to world space), background (list of components),
    *   leaves: [{ origin: index of the lowest corner, mask: bit mask of active voxels, values: Float32Array }]
    *   tiles:  [{ origin, size, value, active }], larger cubes with constant value
    *
    * The voxel (i, j, k) of a leaf has index ((i*8 + j)*8 + k) in the mask and values.
    *
    * @memberof VDB
    * @param {ArrayBuffer} buffer
    * @param {function} [filter] - called with the { name, type } of each grid, to decide whether to read it
    * @returns {object} { version, metadata, grids, skipped: names of any grids which could not be read }
    */
    VDB.read = function(buffer, filter=()=>true)
    {
        let R = new Reader(buffer);
        if (buffer.byteLength < 64 || R.u32() != MAGIC) throw new Error('this is not an OpenVDB file');
        R.u32();
        let version = R.u32();
        if (version < OLDEST_SUPPORTED) throw new Error('this file was written by a very old version of OpenVDB (format ' + version + ')');
        R.u32(); R.u32(); // library version
        let seekable = R.u8();
        let compression = ACTIVE_MASK | BLOSC;
        if (version >= SELECTIVE_COMPRESSION && version < NODE_MASK_COMPRESSION) compression = R.u8() ? ZIP : 0;
        R.take(36); // unique identifier
        let result = { version: version, metadata: R.metadata(), grids: [], skipped: [] };

        let count = R.i32();
        for (let n=0; n<count; ++n)
        {
            let name = R.string().split('\x1e')[0];
            let fullType = R.string();
            let parent = R.string(); // (set if this grid shares the tree of another one)
            let start = R.i64();
            R.i64();
            let end = R.i64();
            if (seekable) R.p = start;
            if (version >= NODE_MASK_COMPRESSION) compression = R.u32();

            let m = /^Tree_([a-z0-9]+)((?:_\d+)+?)(_HalfFloat)?$/.exec(fullType);
            let type = m && VALUE_TYPES[m[1]];
            try
            {
                if (!type || parent) throw new Error('unsupported type of grid: ' + fullType);
                if (filter({ name: name, type: m[1] }))
                {
                    let metadata = R.metadata();
                    let transform = R.transform();
                    let grid = new GridReader(R, version, type, !!m[3], compression);
                    grid.read(m[2].split('_').slice(1).map(Number));
                    result.grids.push({ name: name, type: m[1], components: type.components, half: !!m[3], metadata: metadata, transform: transform,
                                        background: grid.background, leaves: grid.leaves, tiles: grid.tiles });
                }
            }
            catch (e)
            {
                if (!seekable) throw e;
                result.skipped.push({ name: name, reason: e.message });
            }
            if (seekable) R.p = end;
        }
        return result;
    }

    /** Index space bounds of the active voxels of a grid, to the nearest leaf: { min, max } with max exclusive, or null if it is empty
    * @memberof VDB */
    VDB.bounds = function(grid)
    {
        let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        let add = (origin, size) => {
            for (let a=0; a<3; ++a)
            {
                min[a] = Math.min(min[a], origin[a]);
                max[a] = Math.max(max[a], origin[a] + size);
            }
        };
        for (const leaf of grid.leaves) if (countBits(leaf.mask)) add(leaf.origin, 8);
        for (const tile of grid.tiles) if (tile.active) add(tile.origin, tile.size);
        return (min[0] < max[0]) ? { min: min, max: max } : null;
    }

    /**
    * Fast access to the values of a grid returned by VDB.read, at any point in world space.
    * @memberof VDB
    * @constructor
    */
    VDB.Sampler = function(grid)
    {
        this.components = grid.components;
        this.background = grid.background;

        // A table of which leaf (or tile) covers each block of 8^3 voxels within the bounds of the grid
        let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        let include = (origin, size) => {
            for (let a=0; a<3; ++a) { min[a] = Math.min(min[a], origin[a]); max[a] = Math.max(max[a], origin[a] + size); }
        };
        grid.leaves.forEach(leaf => include(leaf.origin, 8));
        grid.tiles.forEach(tile => { if (tile.active) include(tile.origin, tile.size); });
        if (min[0] > max[0]) min = max = [0, 0, 0];
        this.min = min;
        this.size = min.map((x, a) => (max[a] - x)/8);
        let [nx, ny, nz] = this.size;
        this.table = new Int32Array(nx*ny*nz).fill(-1);
        this.blocks = [];
        for (const tile of grid.tiles)
        {
            let lo = tile.origin.map((x, a) => Math.max(0, (x - min[a])/8));
            let hi = tile.origin.map((x, a) => Math.min(this.size[a], (x - min[a] + tile.size)/8));
            if (lo.some((x, a) => x >= hi[a])) continue;
            let values = new Float32Array(512*this.components).map((_, i) => tile.value[i % this.components]);
            this.blocks.push(values);
            for (let i=lo[0]; i<hi[0]; ++i)
                for (let j=lo[1]; j<hi[1]; ++j)
                    this.table.fill(this.blocks.length - 1, (i*ny + j)*nz + lo[2], (i*ny + j)*nz + hi[2]);
        }
        for (const leaf of grid.leaves)
        {
            let [i, j, k] = leaf.origin.map((x, a) => (x - min[a])/8);
            this.blocks.push(leaf.values);
            this.table[(i*ny + j)*nz + k] = this.blocks.length - 1;
        }

        // The mapping from world to index space
        let [a, b, c] = grid.transform;
        let cross = (u, v) => [u[1]*v[2] - u[2]*v[1], u[2]*v[0] - u[0]*v[2], u[0]*v[1] - u[1]*v[0]];
        let columns = [cross(b, c), cross(c, a), cross(a, b)];
        let det = a[0]*columns[0][0] + a[1]*columns[0][1] + a[2]*columns[0][2];
        this.inverse = [0, 1, 2].map(row => {
            let m = columns.map(column => column[row]/det);
            return [m[0], m[1], m[2], -(m[0]*a[3] + m[1]*b[3] + m[2]*c[3])];
        });
    }

    /** One component of the value of a voxel, given its index
    * @memberof VDB */
    VDB.Sampler.prototype.get = function(i, j, k, component)
    {
        let x = i - this.min[0], y = j - this.min[1], z = k - this.min[2];
        let [nx, ny, nz] = this.size;
        if (x < 0 || y < 0 || z < 0 || x >= 8*nx || y >= 8*ny || z >= 8*nz) return this.background[component];
        let block = this.table[((x >> 3)*ny + (y >> 3))*nz + (z >> 3)];
        if (block < 0) return this.background[component];
        return this.blocks[block][((((x & 7) << 6) | ((y & 7) << 3) | (z & 7)))*this.components + component];
    }

    /** Is there any data near the given point?
    * @memberof VDB */
    VDB.Sampler.prototype.covers = function(x, y, z)
    {
        let I = this.inverse.map((m, a) => Math.round(m[0]*x + m[1]*y + m[2]*z + m[3]) - this.min[a]);
        if (I.some((n, a) => n < 0 || n >= 8*this.size[a])) return false;
        return this.table[((I[0] >> 3)*this.size[1] + (I[1] >> 3))*this.size[2] + (I[2] >> 3)] >= 0;
    }

    /** Interpolated value at a point in world space
    * @memberof VDB */
    VDB.Sampler.prototype.sample = function(x, y, z, component=0)
    {
        let [a, b, c] = this.inverse;
        let u = a[0]*x + a[1]*y + a[2]*z + a[3];
        let v = b[0]*x + b[1]*y + b[2]*z + b[3];
        let w = c[0]*x + c[1]*y + c[2]*z + c[3];
        let i = Math.floor(u + 1.0e-3), j = Math.floor(v + 1.0e-3), k = Math.floor(w + 1.0e-3);
        u -= i; v -= j; w -= k;
        if (Math.abs(u) + Math.abs(v) + Math.abs(w) < 4.0e-3) return this.get(i, j, k, component);
        let sum = 0.0;
        for (let n=0; n<8; ++n)
        {
            let weight = ((n & 4) ? u : 1.0 - u)*((n & 2) ? v : 1.0 - v)*((n & 1) ? w : 1.0 - w);
            if (weight > 1.0e-6) sum += weight*this.get(i + (n >> 2), j + ((n >> 1) & 1), k + (n & 1), component);
        }
        return sum;
    }

    ///////////////////////////////////////////////////
    // Writing
    ///////////////////////////////////////////////////

    // Accumulates data as a list of chunks, to avoid ever needing one huge array
    function Writer()
    {
        this.chunks = [];
        this.chunk = new Uint8Array(1 << 20);
        this.view = new DataView(this.chunk.buffer);
        this.p = 0;     // position within the current chunk
        this.base = 0;  // position of the current chunk
        this.fixups = [];
    }

    Writer.prototype.reserve = function(n)
    {
        if (this.p + n <= this.chunk.length) return;
        this.flush();
        if (n > this.chunk.length || this.chunks.length) this.chunk = new Uint8Array(Math.max(n, 1 << 20));
        this.view = new DataView(this.chunk.buffer);
    }

    Writer.prototype.flush = function()
    {
        if (this.p) this.chunks.push(this.chunk.subarray(0, this.p));
        this.base += this.p;
        this.p = 0;
        this.chunk = new Uint8Array(1 << 20);
        this.view = new DataView(this.chunk.buffer);
    }

    Writer.prototype.position = function() { return this.base + this.p; }
    Writer.prototype.u8    = function(x) { this.reserve(1); this.chunk[this.p++] = x; }
    Writer.prototype.i32   = function(x) { this.reserve(4); this.view.setInt32(this.p, x, true); this.p += 4; }
    Writer.prototype.f32   = function(x) { this.reserve(4); this.view.setFloat32(this.p, x, true); this.p += 4; }
    Writer.prototype.f64   = function(x) { this.reserve(8); this.view.setFloat64(this.p, x, true); this.p += 8; }
    Writer.prototype.i64   = function(x) { this.reserve(8); this.view.setBigInt64(this.p, BigInt(x), true); this.p += 8; }
    Writer.prototype.raw   = function(bytes) { this.reserve(bytes.length); this.chunk.set(bytes, this.p); this.p += bytes.length; }
    Writer.prototype.zeros = function(n) { this.reserve(n); this.chunk.fill(0, this.p, this.p + n); this.p += n; }
    Writer.prototype.string = function(s) { let b = new TextEncoder().encode(s); this.i32(b.length); this.raw(b); }

    // A 64 bit number to be filled in later
    Writer.prototype.placeholder = function()
    {
        this.reserve(8);
        let chunk = this.chunk, p = this.p;
        this.zeros(8);
        return x => new DataView(chunk.buffer).setBigInt64(p, BigInt(x), true);
    }

    Writer.prototype.metadata = function(items)
    {
        this.i32(items.length);
        for (const [name, type, value] of items)
        {
            this.string(name);
            this.string(type);
            switch (type)
            {
                case 'string': this.string(value); break;
                case 'bool':   this.i32(1); this.u8(value ? 1 : 0); break;
                case 'int64':  this.i32(8); this.i64(value); break;
                case 'float':  this.i32(4); this.f32(value); break;
                case 'vec3i':  this.i32(12); value.forEach(x => this.i32(x)); break;
                default: throw new Error('unsupported type of metadata ' + type);
            }
        }
    }

    /**
    * A grid which is to be written to a .vdb file, built up a leaf at a time. Each leaf is compressed as soon as it is added, so
    * that even enormous grids take little memory.
    *
    * @memberof VDB
    * @constructor
    * @param {object} description - containing:
    *   name:       e.g. 'density'
    *   type:       'float' or 'vec3s'
    *   transform:  3 rows of 4 numbers, mapping index to world space
    *   threshold:  voxels with no component of greater magnitude than this are left inactive, and zero (default 0)
    *   air:        if given, the values are converted from lightness to kelvin. It contains the temperature of the undisturbed air as a function of
    *               height: { start, slope (per voxel), least }
    *   gridClass:  e.g. 'fog volume' (default 'unknown')
    *   vectorType: e.g. 'contravariant relative' (optional)
    *   metadata:   list of further [name, type, value] (optional)
    *   half:       store in half precision (default true)
    *   compress:   use Blosc compression (default true)
    */
    VDB.Grid = function(description)
    {
        Object.assign(this, { threshold: 0.0, air: null, gridClass: 'unknown', metadata: [], half: true, compress: true }, description);
        if (this.type != 'float' && this.type != 'vec3s') throw new Error('writing grids of type ' + this.type + ' is not supported');
        this.components = VALUE_TYPES[this.type].components;
        this.valueBytes = this.half ? 2 : 4;
        this.buffer = new Uint8Array(512*this.components*this.valueBytes);
        this.numbers = this.half ? new Uint16Array(this.buffer.buffer) : new Float32Array(this.buffer.buffer);
        this.leaves = [];
        this.voxels = 0;
        this.min = [Infinity, Infinity, Infinity];
        this.max = [-Infinity, -Infinity, -Infinity];
    }

    /**
    * Add a leaf of 8^3 voxels to the grid (unless it has no active voxels).
    * @param {number[]} origin - index of the lowest corner (multiples of 8)
    * @param {Float32Array} values - its values, with z varying fastest, and the components of vectors together
    */
    VDB.Grid.prototype.add = function(origin, values)
    {
        let {components: C, numbers, threshold, air} = this;
        let mask = new Uint8Array(64);
        let n = 0;
        for (let i=0, v=0; i<512; ++i, v+=C)
        {
            let on = false;
            for (let c=0; c<C; ++c) on = on || Math.abs(values[v + c]) > threshold;
            if (!on) continue;
            mask[i >> 3] |= 1 << (i & 7);
            for (let c=0; c<C; ++c)
            {
                let value = values[v + c];
                if (air) value = Math.max(air.start + air.slope*(origin[1] + ((i >> 3) & 7)), air.least)/Math.max(0.002, 1.0 - value);
                numbers[n++] = this.half ? floatToHalf(value) : value;
            }
        }
        if (!n) return;

        let data = this.buffer.subarray(0, n*this.valueBytes);
        let packed = this.compress ? encodeBlosc(data, C*this.valueBytes) : null;
        this.addPacked(origin, mask, packed || data.slice(), !!packed, n/C);
    }

    /** Add a leaf whose data is already in the form in which it will be stored */
    VDB.Grid.prototype.addPacked = function(origin, mask, data, packed, active)
    {
        this.leaves.push({ origin: origin, mask: mask, data: data, packed: packed });
        this.voxels += active;
        for (let a=0; a<3; ++a)
        {
            this.min[a] = Math.min(this.min[a], origin[a]);
            this.max[a] = Math.max(this.max[a], origin[a] + 7);
        }
    }

    /**
    * Create a .vdb file.
    * @memberof VDB
    * @param {VDB.Grid[]} grids
    * @param {object[]} [metadata] - describing the file, as a list of [name, type, value]
    * @returns {Uint8Array[]} the contents, suitable for passing to new Blob()
    */
    VDB.write = function(grids, metadata=[])
    {
        let W = new Writer();
        W.i32(MAGIC); W.i32(0);
        W.i32(224);             // file format version
        W.i32(9); W.i32(0);     // library version
        W.u8(1);                // has grid offsets
        W.raw(new TextEncoder().encode(uuid()));
        W.metadata(metadata);
        W.i32(grids.length);
        for (const grid of grids) writeGrid(W, grid);
        W.flush();
        return W.chunks;
    }

    function uuid()
    {
        let hex = Array.from({length: 32}, () => Math.floor(16*Math.random()).toString(16));
        hex[12] = '4';
        hex[16] = '89ab'[Math.floor(4*Math.random())];
        let s = hex.join('');
        return [s.slice(0, 8), s.slice(8, 12), s.slice(12, 16), s.slice(16, 20), s.slice(20)].join('-');
    }

    function writeTransform(W, m)
    {
        let diagonal = [m[0][0], m[1][1], m[2][2]];
        let sheared = [m[0][1], m[0][2], m[1][0], m[1][2], m[2][0], m[2][1]].some(x => x != 0);
        if (!sheared && diagonal[0] == diagonal[1] && diagonal[1] == diagonal[2] && diagonal[0] > 0)
        {
            W.string('UniformScaleTranslateMap');
            [m[0][3], m[1][3], m[2][3]].forEach(x => W.f64(x));
            for (const f of [x => x, x => Math.abs(x), x => 1/x, x => 1/(x*x), x => 0.5/x]) diagonal.forEach(x => W.f64(f(x)));
        }
        else
        {
            W.string('AffineMap');
            for (let column=0; column<4; ++column)
                for (let row=0; row<4; ++row) W.f64((row < 3) ? m[row][column] : (column == 3) ? 1 : 0);
        }
    }

    // Build a tree from a list of leaves, as nested maps which are sorted in the order in which the file stores them
    function buildTree(leaves)
    {
        let root = new Map();
        for (const leaf of leaves)
        {
            let [x, y, z] = leaf.origin;
            let key = [x >> 12, y >> 12, z >> 12].join();
            if (!root.has(key)) root.set(key, { origin: [x >> 12 << 12, y >> 12 << 12, z >> 12 << 12], children: new Map() });
            let node2 = root.get(key);
            let i2 = (((x >> 7) & 31) << 10) | (((y >> 7) & 31) << 5) | ((z >> 7) & 31);
            if (!node2.children.has(i2)) node2.children.set(i2, { children: new Map() });
            let node1 = node2.children.get(i2);
            node1.children.set((((x >> 3) & 15) << 8) | (((y >> 3) & 15) << 4) | ((z >> 3) & 15), leaf);
        }
        let sortChildren = node => { node.sorted = [...node.children.entries()].sort((a, b) => a[0] - b[0]); };
        let nodes = [...root.values()].sort((a, b) => (a.origin[0] - b.origin[0]) || (a.origin[1] - b.origin[1]) || (a.origin[2] - b.origin[2]));
        for (const node2 of nodes)
        {
            sortChildren(node2);
            node2.sorted.forEach(([i, node1]) => sortChildren(node1));
        }
        return nodes;
    }

    function writeGrid(W, grid)
    {
        let root = buildTree(grid.leaves);
        let compression = ACTIVE_MASK | (grid.compress ? BLOSC : 0);

        W.string(grid.name);
        W.string('Tree_' + grid.type + '_5_4_3' + (grid.half ? '_HalfFloat' : ''));
        W.string(''); // not an instance
        let setStart = W.placeholder(), setBlocks = W.placeholder(), setEnd = W.placeholder();
        setStart(W.position());
        W.i32(compression);

        let items = [['class', 'string', grid.gridClass],
                     ['is_saved_as_half_float', 'bool', grid.half],
                     ['name', 'string', grid.name],
                     ['file_compression', 'string', grid.compress ? 'blosc + active values' : 'active values'],
                     ['file_voxel_count', 'int64', grid.voxels]];
        if (grid.voxels) items.push(['file_bbox_min', 'vec3i', grid.min], ['file_bbox_max', 'vec3i', grid.max]);
        if (grid.vectorType) items.push(['vector_type', 'string', grid.vectorType]);
        W.metadata(items.concat(grid.metadata));
        writeTransform(W, grid.transform);

        // The structure of the tree
        W.i32(1);
        for (let c=0; c<grid.components; ++c) W.f32(0.0);   // background
        W.i32(0);                                           // number of tiles at the root
        W.i32(root.length);
        let writeNode = (node, log2) => {
            let bytes = (1 << 3*log2)/8;
            let childMask = new Uint8Array(bytes);
            for (const [i] of node.sorted) childMask[i >> 3] |= 1 << (i & 7);
            W.raw(childMask);
            W.zeros(bytes);                                 // no active tiles
            W.u8(0);                                        // all other values are background, so there are none to store
            if (!grid.half && grid.compress) W.i64(0);
        };
        for (const node2 of root)
        {
            node2.origin.forEach(x => W.i32(x));
            writeNode(node2, 5);
            for (const [i, node1] of node2.sorted)
            {
                writeNode(node1, 4);
                for (const [j, leaf] of node1.sorted) W.raw(leaf.mask);
            }
        }

        // The values
        setBlocks(W.position());
        for (const node2 of root) for (const [i, node1] of node2.sorted) for (const [j, leaf] of node1.sorted)
        {
            W.raw(leaf.mask);
            W.u8(0);
            if (grid.compress) W.i64(leaf.packed ? leaf.data.length : -leaf.data.length);
            W.raw(leaf.data);
        }
        setEnd(W.position());
    }

    // (exposed for testing)
    VDB.inflate = inflate;
    VDB.internals = { decodeLZ4, encodeLZ4, decodeBlosc, encodeBlosc, inflate, floatToHalf, halfToFloat };

}).apply();

if (typeof module !== 'undefined') module.exports = VDB;
