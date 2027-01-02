// A tiling pattern of rounded bumps with creases between them, like the surface of a cauliflower. This is the height of a crowd of
// overlapping balls of various sizes, which have been squashed and bent out of shape, at three scales: with 8, 16 and 32 of them across the texture.
// See billows.glsl for its use.

uvec3 random(in ivec3 cell, in int count, in int seed)
{
    uvec3 q = uvec3((cell % count + count) % count) + uvec3(seed*131 + 17, seed*57 + 5, seed*23 + 11);
    // PCG3D, see "Hash Functions for GPU Rendering", Jarzynski & Olano (2020)
    q = q*1664525u + 1013904223u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    q ^= q >> 16u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    return q;
}

vec3 smoothNoise(in vec3 p, in int count, in int seed)
{
    ivec3 i = ivec3(floor(p));
    vec3 f = p - vec3(i);
    f = f*f*(3.0 - 2.0*f);
    vec3 sum = vec3(0.0);
    for (int n=0; n<8; ++n)
    {
        ivec3 o = ivec3(n & 1, (n >> 1) & 1, n >> 2);
        vec3 w = mix(1.0 - f, f, vec3(o));
        sum += w.x*w.y*w.z*vec3(random(i + o, count, seed) >> 8u)/8388608.0;
    }
    return sum - 1.0;
}

float height(in vec3 uvw, in int count, in int seed)
{
    vec3 p = uvw*float(count);
    p += 0.35*smoothNoise(p, count, seed + 40) + 0.5*smoothNoise(0.5*p, count/2, seed + 50);
    ivec3 i = ivec3(floor(p));
    float highest = 0.0;
    for (int k=-1; k<=1; ++k)
    for (int j=-1; j<=1; ++j)
    for (int i0=-1; i0<=1; ++i0)
    {
        ivec3 cell = i + ivec3(i0, j, k);
        uvec3 q = random(cell, count, seed);
        vec3 d = p - vec3(cell) - vec3(q >> 8u)/16777216.0;
        float radius = 0.35 + 0.65*pow(float((q.x ^ q.y) & 255u)/255.0, 0.7);
        highest = max(highest, radius*radius - dot(d, d));
    }
    return sqrt(highest);
}

void kernel(in ivec3 X, out vec4 billows_out)
{
    vec3 uvw = (vec3(X) + 0.5)/128.0;
    billows_out = vec4(height(uvw, 8, 1), height(uvw, 16, 2), height(uvw, 32, 3), 1.0);
}
