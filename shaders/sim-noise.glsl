// A tiling, random, divergence-free vector field, used to synthesize turbulence below the scale of the grid.
// It is the curl of a vector potential made of gradient noise, scaled to have unit variance.

const int PERIOD = 16;    // number of noise cells across the texture
const float TEXELS = 4.0; // texels per noise cell

vec3 gradient(in ivec3 cell, in int seed)
{
    uvec3 q = uvec3((cell % PERIOD + PERIOD) % PERIOD) + uvec3(seed*131 + 17, seed*57 + 5, seed*23 + 11);
    // PCG3D, see "Hash Functions for GPU Rendering", Jarzynski & Olano (2020)
    q = q*1664525u + 1013904223u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    q ^= q >> 16u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    return 2.0*vec3(q >> 8u)/16777216.0 - 1.0;
}

float gradientNoise(in vec3 p, in int seed)
{
    vec3 i = floor(p);
    vec3 f = p - i;
    vec3 u = f*f*f*(f*(f*6.0 - 15.0) + 10.0);
    float sum = 0.0;
    for (int n=ZERO; n<8; ++n)
    {
        ivec3 o = ivec3(n & 1, (n >> 1) & 1, (n >> 2) & 1);
        vec3 w = mix(1.0 - u, u, vec3(o));
        sum += w.x*w.y*w.z*dot(gradient(ivec3(i) + o, seed), f - vec3(o));
    }
    return sum;
}

vec3 potential(in vec3 p)
{
    return vec3(gradientNoise(p, 1), gradientNoise(p, 2), gradientNoise(p, 3));
}

void kernel(in ivec3 X, out vec4 noise_out)
{
    vec3 p = (vec3(X) + 0.5)/TEXELS;
    const vec2 e = vec2(0.02, 0.0);
    vec3 dx = (potential(p + e.xyy) - potential(p - e.xyy))/(2.0*e.x);
    vec3 dy = (potential(p + e.yxy) - potential(p - e.yxy))/(2.0*e.x);
    vec3 dz = (potential(p + e.yyx) - potential(p - e.yyx))/(2.0*e.x);
    noise_out = vec4(1.1*vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x), 0.0);
}
