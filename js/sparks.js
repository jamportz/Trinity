/**
* Points of light which are far too small for the grid: the stars of fireworks, the tips of burning fragments, and the sparks which these shed. They are drawn on top of the picture, at its full
* resolution, as streaks which are as long as the distance that they travel while the shutter of the camera is open.
*
* They do not have to be simulated, since the path of each fragment is known from the start (see js/fragments.js). These are stored in a table, and everything else about a spark follows from that,
* its number and the time (see shaders/render-sparks-vertex.glsl). So they can be drawn at any moment in between two timesteps, and there is nothing to keep up to date.
*
* @constructor
* @param {Fragments} fragments - with settings which include { points: what is different from Sparks.defaults }
*/
var Sparks = function(fragments)
{
    let S = this.settings = Object.assign({}, Sparks.defaults, fragments.settings.points);
    this.after = fragments.settings.after;
    let bounces = fragments.settings.bounces;
    let pieces = fragments.pieces;
    [].concat(S.more || []).forEach((more, n) => { // (smaller ones, which leave no trail on the grid)
        let others = Fragments.explosion(Object.assign({}, fragments.settings, more), Fragments.randomNumbers(fragments.settings.seed + 1 + n));
        for (const piece of others) Object.assign(piece, { sheds: 0, color: more.color, cools: more.cools });
        pieces = pieces.concat(others);
    });

    // Those which shed the same number of sparks are drawn together
    let groups = new Map();
    for (const piece of pieces)
    {
        let sheds = (piece.sheds === undefined) ? S.sheds : piece.sheds;
        if (!groups.has(sheds)) groups.set(sheds, []);
        groups.get(sheds).push(piece);
    }
    this.groups = [...groups].map(([sheds, list]) => {
        list.sort((a, b) => a.start - b.start);
        return { each: 1 + sheds, pieces: list, paths: this.tabulate(list, bounces), longest: Math.max(...list.map(piece => piece.life)) + (sheds ? S.lasts[1] : 0.0) };
    });
}

Sparks.defaults = {
    glow: 4.0,                      // brightness of the fragments themselves (white paper in the sun has a brightness of about 0.3)
    size: 0.3,                      // their radius, relative to that of the trail which they leave on the grid
    color: [1.0, 0.66, 0.34],       // their color, unless they have their own
    cools: 1.0,                     // how much redder they become before they go out
    more: null,                     // further ones which are too small to leave a trail on the grid: what is different about these (see Fragments.defaults), or a list of several kinds.
                                    // They can also have their own color, and a value for cools

    sheds: 24,                      // how many sparks each leaves behind
    spark_glow: 1.5,                // brightness of those
    spark_size: 0.3,                // their radius, relative to that of the fragments
    spark_color: [1.0, 0.55, 0.20],
    lasts: [0.3, 1.2],              // how long they glow for, in seconds (between these limits)
    speed: 3.0,                     // how fast they fly off in all directions, in m/s,
    keeps: 0.3,                     // and how much of the speed of the fragment they start with
    drag: 2.0,                      // rate at which the air slows them down, per second
    falls: 1.5,                     // how fast they fall after that, in m/s,
    drift: [1.0, 0.0, 0.0],         // and where the wind blows them to
    glitter: 0.0                    // how much they flicker
};

Sparks.SAMPLES = 24; // points along each path, and
Sparks.HEADER = 2;   // other values at the start of each row of the table (the same as in shaders/render-sparks-vertex.glsl)

/** Work out the path of each piece, as positions at times which are closer together at the start */
Sparks.prototype.tabulate = function(pieces, bounces)
{
    const WIDTH = Sparks.HEADER + Sparks.SAMPLES;
    let S = this.settings;
    let data = new Float32Array(4*WIDTH*pieces.length);
    pieces.forEach((piece, n) => {
        let row = 4*WIDTH*n;
        data.set([piece.start, piece.life, S.size*piece.width, 0.0, ...(piece.color || S.color), (piece.cools === undefined) ? S.cools : piece.cools], row);
        let body = Fragments.launch(piece);
        let time = 0.0;
        for (let i=0; i<Sparks.SAMPLES; ++i)
        {
            let next = piece.life*Math.pow(i/(Sparks.SAMPLES - 1), 2.0);
            while (time < next - 1.0e-9)
            {
                let dt = Math.min(Fragments.STEP, next - time);
                time += dt;
                Fragments.move(body, dt, time, bounces);
            }
            data.set([...body.p, body.strength], row + 4*(Sparks.HEADER + i));
        }
    });
    return new GLU.Texture([WIDTH, pieces.length], 'rgba32f', { data: data, sampled: true });
}

/** Draw all of those which are alight, given the speed of the wind, and the uniforms which describe the camera. Returns how many there could be */
Sparks.prototype.draw = function(program, time, wind, uniforms)
{
    let S = this.settings;
    let total = 0;
    program.bind().set(uniforms).set({
        uTime: time, uWind: S.drift.map(x => x*wind), uGlow: S.glow, uSparkGlow: S.spark_glow, uSparkSize: S.spark_size, uSparkColor: S.spark_color, uLasts: S.lasts, uSpeed: S.speed, uKeeps: S.keeps, uDrag: S.drag,
        uFalls: S.falls, uGlitter: S.glitter });
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    gl.bindVertexArray(GLU.emptyVAO);
    for (const { each, pieces, paths, longest } of this.groups)
    {
        // (they are in order of when they start)
        let first = pieces.findIndex(piece => piece.start > time - longest);
        let last = pieces.findIndex(piece => piece.start > time);
        if (first < 0) continue;
        if (last < 0) last = pieces.length;
        let count = each*(last - first);
        if (count <= 0) continue;
        program.set({ paths_sampler: paths, uFirst: first, uEach: each });
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        total += count;
    }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    return total;
}

Sparks.prototype.dispose = function()
{
    this.groups.forEach(group => group.paths.dispose());
    this.groups = [];
}
