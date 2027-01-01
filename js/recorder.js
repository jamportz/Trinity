
/**
* Records a simulation from start to finish, as a video, a sequence of VDB files, or a sheet of sprites.
*
* The simulation waits for each frame to be saved before carrying on, so the result plays smoothly however long it took to compute.
*
* @constructor
*/
var Recorder = function()
{
    this.active = false;
    this.settings = {
        interval: 0.05,         // simulated time between frames
        size: 'window',         // of videos, in pixels
        frame_rate: 30,
        samples: 6,             // samples per pixel
        caption: true,          // include the time and scale in videos
        sprite_size: 256,       // size of each sprite, in pixels
        sprite_grid: [8, 8]     // number of sprites across and down
    };
}

Recorder.sizes = [['Same as window', 'window'], ['1920 × 1080', [1920, 1080]], ['1080 × 1920', [1080, 1920]], ['3840 × 2160', [3840, 2160]]];

/** Start the simulation again, and record it. The kind is 'video', 'vdb' or 'sprites' */
Recorder.prototype.start = async function(kind)
{
    if (this.active) return;
    let S = this.settings;
    let size = null;
    try
    {
        if (kind == 'video')
        {
            let even = x => 2*Math.floor(x/2);
            size = (S.size == 'window') ? [even(trinity.render_canvas.width), even(trinity.render_canvas.height)] : S.size;
            this.sink = await Recorder.videoSink(size, S.frame_rate);
        }
        else if (kind == 'vdb') this.sink = await Recorder.fileSink(trinity.io.scene_slug());
        else
        {
            size = [S.sprite_size, S.sprite_size];
            this.sink = Recorder.spriteSink(S.sprite_size, S.sprite_grid);
        }
    }
    catch (e)
    {
        if (e.name != 'AbortError') trinity.notify(e.message, true);
        return;
    }
    this.kind = kind;
    this.frames = 0;
    this.bytes = 0;
    this.saved_exposure = trinity.renderer.settings.adaptation;
    trinity.set_fixed_size(size);
    trinity.renderer.transparent = (kind == 'sprites');
    trinity.solver.output_interval = S.interval;
    trinity.solver.paused = false;
    trinity.restartSim();
    this.active = true;
    trinity.notify('Recording from the start');
}

/** Is the current state one of the frames to record? */
Recorder.prototype.isDue = function()
{
    if (!this.active || this.waiting || trinity.solver.frame == 0) return false;
    let n = trinity.solver.time/this.settings.interval;
    return Math.round(n) > 0 && Math.abs(n - Math.round(n)) < 1.0e-2;
}

/** Number of samples per pixel to take before showing a frame */
Recorder.prototype.samplesWanted = function()
{
    return (this.isDue() && this.kind != 'vdb') ? this.settings.samples : 1;
}

/** Called each time the simulation has advanced and been drawn */
Recorder.prototype.onFrame = function()
{
    if (!this.isDue()) return;
    this.waiting = true;
    let over = trinity.solver.isOver();

    // (Capture the canvas right away, before anything else is drawn)
    let data = (this.kind == 'video') ? this.sink.capture() : (this.kind == 'sprites') ? this.sink.capture() : null;
    trinity.io.exclusive(async () => {
        if (this.kind == 'vdb')
            data = await trinity.io.createVDB({ density: true, temperature: trinity.io.settings.temperature, velocity: trinity.io.settings.velocity, resume: false });
        this.bytes += (await this.sink.add(data)) || 0;
        this.frames++;
        if (over || this.sink.full) await this.finish();
    }).finally(() => { this.waiting = false; });
}

/** Finish early, and save what there is */
Recorder.prototype.stop = function()
{
    if (!this.active || this.stopping) return;
    this.stopping = true;
    let wait = () => { if (this.waiting) setTimeout(wait, 50); else if (this.active) this.finish(); };
    wait();
}

Recorder.prototype.finish = async function()
{
    this.active = false;
    this.stopping = false;
    trinity.solver.output_interval = 0.0;
    trinity.solver.paused = true;
    trinity.renderer.transparent = false;
    trinity.set_fixed_size(null);
    try
    {
        if (!this.frames) { trinity.notify('Nothing was recorded'); return; }
        let message = await this.sink.finish(trinity.io.scene_slug());
        trinity.notify(message);
    }
    catch (e)
    {
        console.error(e);
        trinity.notify(e.message, true);
    }
    finally { trinity.gui.updateExport(); }
}

/** Fraction of the simulation completed */
Recorder.prototype.progress = function()
{
    let solver = trinity.solver, S = solver.settings;
    let done = S.max_time > 0.0 ? solver.time/S.max_time : solver.frame/S.max_timesteps;
    if (this.sink && this.sink.length) done = Math.max(done, this.frames/this.sink.length);
    return Math.min(1.0, done);
}

Recorder.prototype.describe = function()
{
    let size = this.bytes ? `, ${(this.bytes/1.0e6).toFixed(0)} MB` : '';
    return `${this.frames} ${this.frames == 1 ? 'frame' : 'frames'} so far${size}. Keep this page open.`;
}

///////////////////////////////////////////////////////////////
// Videos
///////////////////////////////////////////////////////////////

// In order of preference. H.264 plays everywhere, but not every browser can write it
Recorder.codecs = ['avc1.640033', 'avc1.64002a', 'avc1.4d402a', 'avc1.42e02a', 'av01.0.12M.08', 'vp09.00.51.08'];

Recorder.videoSink = async function(size, frameRate)
{
    if (!window.VideoEncoder) throw new Error('This browser can not record videos. Recent versions of Chrome, Edge, Safari and Firefox can');
    let config = null;
    for (const codec of Recorder.codecs)
    {
        let candidate = { codec: codec, width: size[0], height: size[1], framerate: frameRate, bitrate: Math.round(0.28*size[0]*size[1]*frameRate) };
        if (codec.startsWith('avc1')) candidate.avc = { format: 'avc' };
        let result = await VideoEncoder.isConfigSupported(candidate).catch(() => null);
        if (result && result.supported) { config = candidate; break; }
    }
    if (!config) throw new Error(`This browser can not record videos of ${size[0]} × ${size[1]}`);

    let samples = [];
    let description = null;
    let failure = null;
    let encoder = new VideoEncoder({
        output: (chunk, metadata) => {
            if (metadata && metadata.decoderConfig && metadata.decoderConfig.description) description = new Uint8Array(metadata.decoderConfig.description.slice(0));
            let data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            samples.push({ data: data, key: chunk.type == 'key' });
        },
        error: e => { failure = e; }
    });
    encoder.configure(config);

    let canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = size;
    let context = canvas.getContext('2d');
    let count = 0;
    return {
        capture: function()
        {
            context.drawImage(trinity.render_canvas, 0, 0, size[0], size[1]);
            if (trinity.recorder.settings.caption || trinity.solver.settings.always_label) Recorder.drawCaption(context, size);
            return new VideoFrame(canvas, { timestamp: Math.round(1.0e6*count/frameRate), duration: Math.round(1.0e6/frameRate) });
        },
        add: async function(frame)
        {
            let before = samples.length;
            encoder.encode(frame, { keyFrame: count++ % (2*frameRate) == 0 });
            frame.close();
            while (encoder.encodeQueueSize > 2 && !failure) await new Promise(resolve => setTimeout(resolve, 5));
            if (failure) throw failure;
            return samples.slice(before).reduce((sum, s) => sum + s.data.length, 0);
        },
        finish: async function(name)
        {
            await encoder.flush();
            encoder.close();
            let blob = new Blob(MP4.write({ size: size, frameRate: frameRate, codec: config.codec, description: description, samples: samples }), { type: 'video/mp4' });
            Trinity.download(blob, `${name}.mp4`);
            return `Saved ${name}.mp4 (${samples.length} frames, ${(blob.size/1.0e6).toFixed(1)} MB)`;
        }
    };
}

/** Write the same caption as on the page onto a video frame, along with the word "simulation" */
Recorder.drawCaption = function(context, size)
{
    let caption = GUI.caption();
    let u = Math.min(size[0], size[1])/1080;
    let margin = 44*u;
    context.save();
    context.fillStyle = context.strokeStyle = '#fff';
    context.shadowColor = 'rgba(0, 0, 0, 0.65)';
    context.shadowBlur = 8*u;
    context.textBaseline = 'alphabetic';
    let y = size[1] - margin;
    if (caption.pixels)
    {
        context.font = `${26*u}px "Routed Gothic", sans-serif`;
        context.fillText(caption.scale, margin, y);
        y -= 36*u;
        context.lineWidth = 3*u;
        context.beginPath();
        context.moveTo(margin, y - 11*u);
        context.lineTo(margin, y);
        context.lineTo(margin + caption.pixels, y);
        context.lineTo(margin + caption.pixels, y - 11*u);
        context.stroke();
        y -= 34*u;
    }
    context.font = `${52*u}px "Routed Gothic", sans-serif`;
    context.fillText(caption.time, margin, y);
    context.font = `${26*u}px "Routed Gothic", sans-serif`;
    context.textAlign = 'right';
    context.fillText('SIMULATION', size[0] - margin, size[1] - margin);
    let city = trinity.solver.settings.structure;
    if (city && City.isReal(city))
    {
        context.font = `${18*u}px "Routed Gothic", sans-serif`;
        context.fillText(`${City.title(city)}. Map data © OpenStreetMap contributors`, size[0] - margin, size[1] - margin - 32*u);
    }
    context.restore();
}

///////////////////////////////////////////////////////////////
// Sequences of files
///////////////////////////////////////////////////////////////

/** Somewhere to put a numbered sequence of files: a folder chosen by the user if the browser allows that, or otherwise a ZIP file */
Recorder.fileSink = async function(name)
{
    let count = 0;
    let next = () => `${name}.${String(++count).padStart(4, '0')}.vdb`;
    if (window.showDirectoryPicker)
    {
        let folder = await window.showDirectoryPicker({ id: 'trinity', mode: 'readwrite' });
        return {
            add: async function(blob)
            {
                let file = await folder.getFileHandle(next(), { create: true });
                let stream = await file.createWritable();
                await stream.write(blob);
                await stream.close();
                return blob.size;
            },
            finish: async () => `Saved ${count} VDB files in the folder "${folder.name}"`
        };
    }

    let files = [];
    return {
        add: async function(blob)
        {
            files.push({ name: next(), blob: blob, crc: Zip.crc(new Uint8Array(await blob.arrayBuffer())) });
            return blob.size;
        },
        finish: async function()
        {
            // (ZIP files are limited to 4 GB)
            let parts = [[]];
            let size = 0;
            for (const file of files)
            {
                if (size + file.blob.size > 3.9e9) { parts.push([]); size = 0; }
                parts[parts.length - 1].push(file);
                size += file.blob.size;
            }
            parts.forEach((part, n) => Trinity.download(Zip.write(part), `${name}${parts.length > 1 ? `-${n + 1}` : ''}.zip`));
            return `Saved ${files.length} VDB files in ${name}.zip`;
        }
    };
}

///////////////////////////////////////////////////////////////
// Sprites
///////////////////////////////////////////////////////////////

/** A grid of pictures with transparent backgrounds, of the sort used for explosions in games */
Recorder.spriteSink = function(size, grid)
{
    let canvas = document.createElement('canvas');
    canvas.width = size*grid[0];
    canvas.height = size*grid[1];
    let context = canvas.getContext('2d');
    let count = 0;
    return {
        length: grid[0]*grid[1],
        full: false,
        capture: () => trinity.renderer.readTransparent(),
        add: async function(pixels)
        {
            context.putImageData(pixels, size*(count % grid[0]), size*Math.floor(count/grid[0]));
            count++;
            this.full = (count == this.length);
        },
        finish: async function(name)
        {
            let blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
            Trinity.download(blob, `${name}-sprites-${grid[0]}x${grid[1]}.png`);
            return `Saved a sheet of ${count} sprites`;
        }
    };
}

///////////////////////////////////////////////////////////////
// File formats
///////////////////////////////////////////////////////////////

/** A minimal writer of ZIP files (without compression) @namespace */
var Zip = {};

Zip.table = Uint32Array.from({length: 256}, (_, n) => { for (let k=0; k<8; ++k) n = (n & 1) ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });

Zip.crc = function(data)
{
    let c = 0xffffffff;
    for (let i=0; i<data.length; ++i) c = Zip.table[(c ^ data[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

/** @param {object[]} files - each { name, blob, crc } */
Zip.write = function(files)
{
    let parts = [], directory = [], offset = 0;
    for (const {name, blob, crc} of files)
    {
        let text = new TextEncoder().encode(name);
        let fields = [20, 0, 0, 0, 0x21];                                                       // version, flags, method, time, date
        let common = new DataView(new ArrayBuffer(26));
        fields.forEach((x, i) => common.setUint16(2*i, x, true));
        common.setUint32(10, crc, true);
        common.setUint32(14, blob.size, true);
        common.setUint32(18, blob.size, true);
        common.setUint16(22, text.length, true);
        let header = Uint8Array.of(0x50, 0x4b, 3, 4);
        parts.push(header, common.buffer, text, blob);
        let tail = new DataView(new ArrayBuffer(14));
        tail.setUint32(10, offset, true);
        directory.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), common.buffer, tail.buffer, text);
        offset += 30 + text.length + blob.size;
    }
    let size = directory.reduce((sum, part) => sum + part.byteLength, 0);
    let end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    return new Blob(parts.concat(directory, [end.buffer]), { type: 'application/zip' });
}

/** A minimal writer of MP4 files, containing one video track @namespace */
var MP4 = {};

/** @param {object} video - { size, frameRate, codec, description, samples: [{ data, key }] }
*   @returns {Uint8Array[]} */
MP4.write = function(video)
{
    let {size: [width, height], frameRate, codec, description, samples} = video;
    let bytes = (...items) => {
        let list = [];
        for (const item of items)
        {
            if (typeof item == 'string') for (const c of item) list.push(c.charCodeAt(0));
            else if (typeof item == 'number') list.push(item);
            else for (const x of item) list.push(x);
        }
        return list;
    };
    let u16 = x => [(x >> 8) & 255, x & 255];
    let u32 = x => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255];
    let u64 = x => [...u32(Math.floor(x/4294967296)), ...u32(x % 4294967296)];
    let zeros = n => new Array(n).fill(0);
    let box = (type, ...content) => { let body = bytes(...content); return [...u32(body.length + 8), ...bytes(type), ...body]; };
    let matrix = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap(u32);

    let delta = 1000;                   // duration of each frame, in the units below
    let timescale = frameRate*delta;    // per second
    let duration = samples.length*delta;
    let configuration = codec.startsWith('avc1') ? box('avcC', description) :
                        codec.startsWith('av01') ? box('av1C', description || [0x81, 0x0c, 0x0c, 0x00]) :
                                                   box('vpcC', [1, 0, 0, 0, 0, 51, 0x82, 2, 2, 2, 0, 0]);
    let entry = box(codec.slice(0, 4), zeros(6), u16(1), zeros(16), u16(width), u16(height), u32(0x480000), u32(0x480000), zeros(4), u16(1), zeros(32), u16(24), u16(0xffff),
                    configuration, box('colr', 'nclx', u16(1), u16(1), u16(1), 0));
    let keys = samples.flatMap((s, n) => s.key ? [n + 1] : []);
    let build = offset => box('moov',
        box('mvhd', zeros(12), u32(timescale), u32(duration), u32(0x10000), u16(0x100), zeros(10), matrix, zeros(24), u32(2)),
        box('trak',
            box('tkhd', [0, 0, 0, 3], zeros(8), u32(1), zeros(4), u32(duration), zeros(8), u16(0), u16(0), u16(0), u16(0), matrix, u32(width*65536), u32(height*65536)),
            box('mdia',
                box('mdhd', zeros(12), u32(timescale), u32(duration), u16(0x55c4), u16(0)),
                box('hdlr', zeros(8), 'vide', zeros(12), 'Trinity', 0),
                box('minf',
                    box('vmhd', [0, 0, 0, 1], zeros(8)),
                    box('dinf', box('dref', zeros(4), u32(1), box('url ', [0, 0, 0, 1]))),
                    box('stbl',
                        box('stsd', zeros(4), u32(1), entry),
                        box('stts', zeros(4), u32(1), u32(samples.length), u32(delta)),
                        box('stss', zeros(4), u32(keys.length), keys.flatMap(u32)),
                        box('stsc', zeros(4), u32(1), u32(1), u32(samples.length), u32(1)),
                        box('stsz', zeros(4), u32(0), u32(samples.length), samples.flatMap(s => u32(s.data.length))),
                        box('co64', zeros(4), u32(1), u64(offset)))))));
    let start = Uint8Array.from(box('ftyp', 'isom', u32(512), 'isom', 'iso2', codec.startsWith('avc1') ? 'avc1' : 'iso6', 'mp41'));
    let total = samples.reduce((sum, s) => sum + s.data.length, 0);
    let header = Uint8Array.from([...u32(1), ...bytes('mdat'), ...u64(total + 16)]);
    let index = Uint8Array.from(build(start.length + build(0).length + header.length));
    return [start, index, header, ...samples.map(s => s.data)];
}
