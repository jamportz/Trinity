/**
* Which way of storing the bricks of the sparse grid is the fastest to access? Compares a 3D texture with 2D ones, in which the layers of each brick are laid out
* side by side. The outermost voxels of each brick are looked up in other bricks, which could be anywhere.
* To run this from the console:  await import('./tests/profile.js'); await import('./tests/pools.js'); await comparePools();
*/
window.comparePools = async function(tiles=[22, 22, 12], rounds=4)
{
    const TILE = 18;
    let count = tiles[0]*tiles[1]*tiles[2];
    let size3 = tiles.map(n => n*TILE);
    let pools3 = [0, 1, 2].map(() => new GLU.Texture3D(size3, 'rgba16f', {linear: true}));
    let work = {}, results = [], garbage = pools3.slice();

    // Each layout puts "columns" layers of a tile in a row
    let access = (columns) => {
        let w = columns*TILE, h = (TILE/columns)*TILE;
        let across = Math.floor(8192/w);
        return { w: w, h: h, across: across, size: [across*w, Math.ceil(count/across)*h], code: `
const ivec3 TILES = ivec3(${tiles.join()});
uniform highp sampler3D poolA3, poolB3;
uniform highp sampler2D poolA2, poolB2;
vec4 flatSample(in highp sampler2D pool, in int tile, in vec3 x)   // x in texels, from 0.5 to 17.5
{
    vec2 corner = vec2(float((tile % ${across})*${w}), float((tile/${across})*${h}));
    float z = x.z - 0.5;
    int k = int(z);
    vec2 size = vec2(${across*w}.0, ${Math.ceil(count/across)*h}.0);
    vec2 a = corner + x.xy + 18.0*vec2(float(k % ${columns}), float(k/${columns}));
    k++;
    vec2 b = corner + x.xy + 18.0*vec2(float(k % ${columns}), float(k/${columns}));
    return mix(textureLod(pool, a/size, 0.0), textureLod(pool, b/size, 0.0), z - float(k - 1));
}
vec4 deepSample(in highp sampler3D pool, in int tile, in vec3 x)
{
    ivec3 t = ivec3(tile % TILES.x, (tile/TILES.x) % TILES.y, tile/(TILES.x*TILES.y));
    return textureLod(pool, (vec3(t*18) + x)/vec3(${size3.join('.0,')}.0), 0.0);
}
// The tile next to another one, in some direction
int neighbor(in int tile, in ivec3 d)
{
    int n = d.x + 3*d.y + 9*d.z;
    return (n == 0) ? tile : (tile + 977*n + ${count}*16) % ${count};
}
` };
    };
    let body = (a, b, samples) => `
    ivec3 d = ivec3(greaterThan(x, vec3(17.0))) - ivec3(lessThan(x, vec3(1.0)));
    vec4 sum = vec4(0.001);
    for (int n=0; n<${samples}; ++n)
    {
        vec3 p = x + 0.37*vec3(n & 1, (n >> 1) & 1, (n >> 2) & 1) + 0.01*sum.xyz;
        #ifdef NEIGHBORS
        int t = neighbor(tile, d);
        p -= 16.0*vec3(d);
        #else
        int t = tile;
        #endif
        p = clamp(p, 0.5, 17.5);
        sum += ((n & 1) == 0) ? ${a}, t, p) : ${b}, t, p);
    }
    result = 0.1*sum;`;
    for (const neighbors of [false, true])
    {
        let samples = 4;
        let name = `${samples} samples${neighbors ? ', neighbors' : ''}`;
        let define = neighbors ? '#define NEIGHBORS\n' : '';
        let layered = new GLU.Kernel('layered', define + access(18).code + `
void kernel(in ivec3 X, out vec4 result)
{
    ivec3 t = X/18;
    int tile = t.x + TILES.x*(t.y + TILES.y*t.z);
    vec3 x = vec3(X - 18*t) + 0.5;${body('deepSample(poolA3', 'deepSample(poolB3', samples)}
}`, { slab: 6 });
        layered.program.finish();
        work[`3D, ${name}`] = () => layered.run([pools3[2]], { poolA3: pools3[0], poolB3: pools3[1] });
        garbage.push(layered);

        for (const columns of [18, 6])
        {
            let layout = access(columns);
            let flat = new GLU.Program('flat', define + layout.code + `
layout(location = 0) out vec4 result;
void main()
{
    ivec2 ij = ivec2(gl_FragCoord.xy);
    ivec2 t = ij/ivec2(${layout.w}, ${layout.h});
    int tile = t.x + ${layout.across}*t.y;
    ij -= t*ivec2(${layout.w}, ${layout.h});
    vec3 x = vec3(ij.x % 18, ij.y % 18, ij.x/18 + ${columns}*(ij.y/18)) + 0.5;${body('flatSample(poolA2', 'flatSample(poolB2', samples)}
}`);
            flat.finish();
            let pools2 = [0, 1, 2].map(() => new GLU.Texture(layout.size, 'rgba16f', {linear: true}));
            let target = new GLU.RenderTarget([pools2[2]]);
            work[`2D in rows of ${columns}, ${name}`] = () => { target.bind(); flat.bind().set({ poolA2: pools2[0], poolB2: pools2[1] }); GLU.drawFullscreen(); };
            garbage.push(flat, ...pools2);
        }
    }
    let result = await Profile.race(work, rounds);
    garbage.forEach(t => t.dispose());
    return `${count} tiles: ` + result;
}
