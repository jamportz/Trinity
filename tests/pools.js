/**
* Which way of storing the bricks of the sparse grid is the fastest to access? Compares a 3D texture with a 2D one, in which the layers of each brick are side by side.
* To run this from the console:  await import('./tests/pools.js'); await comparePools();
*/
window.comparePools = async function(tiles=[22, 22, 12], repeats=3)
{
    const TILE = 18;
    let timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    let count = tiles[0]*tiles[1]*tiles[2];
    let size3 = tiles.map(n => n*TILE);
    let across = Math.floor(16384/(TILE*TILE));
    let size2 = [across*TILE*TILE, Math.ceil(count/across)*TILE];
    let pools3 = [0, 1].map(() => new GLU.Texture3D(size3, 'rgba16f', {linear: true}));
    let pools2 = [0, 1].map(() => new GLU.Texture(size2, 'rgba16f', {linear: true}));
    let results = [`${count} tiles, ${size3.join('x')} or ${size2.join('x')}`];

    let time = async (label, work) => {
        work();
        gl.finish();
        let query = gl.createQuery();
        gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
        for (let n=0; n<repeats; ++n) work();
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        gl.flush();
        while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) await new Promise(resolve => setTimeout(resolve, 2));
        results.push(`${label}: ${(gl.getQueryParameter(query, gl.QUERY_RESULT)/1.0e6/repeats).toFixed(2)}`);
    };

    const access = `
const ivec3 TILES = ivec3(${tiles.join()});
const int ACROSS = ${across};
uniform highp sampler3D pool3;
uniform highp sampler2D pool2;
#ifdef FLAT
vec4 samplePool(in int tile, in vec3 x)   // x in texels, from 0.5 to 17.5
{
    vec2 corner = vec2(float((tile % ACROSS)*324), float((tile/ACROSS)*18));
    float z = x.z - 0.5;
    float k = floor(z);
    vec2 p = corner + x.xy + vec2(18.0*k, 0.0);
    return mix(textureLod(pool2, p/vec2(${size2.join('.0,')}.0), 0.0), textureLod(pool2, (p + vec2(18.0, 0.0))/vec2(${size2.join('.0,')}.0), 0.0), z - k);
}
#else
vec4 samplePool(in int tile, in vec3 x)
{
    ivec3 t = ivec3(tile % TILES.x, (tile/TILES.x) % TILES.y, tile/(TILES.x*TILES.y));
    return textureLod(pool3, (vec3(t*18) + x)/vec3(${size3.join('.0,')}.0), 0.0);
}
#endif
`;

    // Update every tile, with a number of samples for each voxel
    for (const samples of [1, 4, 12])
    {
        let body = `
    vec4 sum = vec4(0.001);
    for (int n=0; n<${samples}; ++n) sum += samplePool(tile, clamp(x + 0.37*vec3(n & 1, (n >> 1) & 1, (n >> 2) & 1) + 0.01*sum.xyz, 0.5, 17.5));
    result = 0.1*sum;`;
        let layered = new GLU.Kernel('layered', access + `
void kernel(in ivec3 X, out vec4 result)
{
    ivec3 t = X/18;
    int tile = t.x + TILES.x*(t.y + TILES.y*t.z);
    vec3 x = vec3(X - 18*t) + 0.5;${body}
}`, { slab: 6 });
        layered.program.finish();
        await time(`3D, ${samples} samples`, () => layered.run([pools3[1]], { pool3: pools3[0] }));
        layered.dispose();

        let flat = new GLU.Program('flat', '#define FLAT\n' + access + `
layout(location = 0) out vec4 result;
void main()
{
    ivec2 ij = ivec2(gl_FragCoord.xy);
    int tile = ij.x/324 + ACROSS*(ij.y/18);
    vec3 x = vec3(ivec3(ij.x % 18, ij.y % 18, (ij.x % 324)/18)) + 0.5;${body}
}`);
        flat.finish();
        let target = new GLU.RenderTarget([pools2[1]]);
        await time(`2D, ${samples} samples`, () => { target.bind(); flat.bind().set({ pool2: pools2[0] }); GLU.drawFullscreen(); });
        gl.deleteFramebuffer(target.fbo);
        flat.dispose();
    }

    // March rays through a cube of 16^3 bricks, each stored in a random tile
    let image = new GLU.RenderTarget([new GLU.Texture([800, 600], 'rgba16f')]);
    for (const flat of [false, true])
    {
        let march = new GLU.Program('march', (flat ? '#define FLAT\n' : '') + access + `
layout(location = 0) out vec4 result;
void main()
{
    vec3 pos = vec3(gl_FragCoord.xy/vec2(800.0, 600.0)*200.0 + 20.0, 10.0);
    vec3 dir = normalize(vec3(0.2, 0.1, 1.0));
    vec4 sum = vec4(0.0);
    for (int n=0; n<200; ++n)
    {
        ivec3 brick = ivec3(pos)/16;
        int tile = ((brick.x + 16*(brick.y + 16*brick.z))*7919) % ${count};
        sum += samplePool(tile, pos - vec3(16*brick) + 1.0);
        pos += dir;
    }
    result = 0.01*sum;
}`);
        march.finish();
        await time(`${flat ? '2D' : '3D'}, marching 200 steps for 800x600 pixels`, () => { image.bind(); march.bind().set({ pool2: pools2[0], pool3: pools3[0] }); GLU.drawFullscreen(); });
        march.dispose();
    }
    image.dispose();
    pools2.concat(pools3).forEach(t => t.dispose());
    return results.join(' | ');
}
