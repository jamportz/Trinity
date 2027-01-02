//////////////////////////////////////////////////////////////////////////////////////////////////////
// A pattern for the surface of the ground, which repeats seamlessly: soil, stones and bushes. This is drawn once, then looked up at several
// scales (see groundSurface, in render-scene.glsl). Graphics cards can average it over the long thin area seen by a pixel close to the horizon.
//////////////////////////////////////////////////////////////////////////////////////////////////////

in vec2 vTexCoord;
layout(location = 0) out vec4 soil_out;  // lightness of the soil, fraction covered by bushes, and slope in each direction (all from 0 to 1)

float hash(in ivec2 cell, in int period, in uint seed)
{
    // PCG, see "Hash Functions for GPU Rendering", Jarzynski & Olano (2020)
    uvec2 q = uvec2((cell % period + period) % period);
    uint state = (q.x + 1024u*q.y + seed*1048576u)*747796405u + 2891336453u;
    uint w = ((state >> ((state >> 28u) + 4u)) ^ state)*277803737u;
    return float(((w >> 22u) ^ w) >> 8u)/16777216.0;
}

float noise(in vec2 p, in int period, in uint seed)
{
    ivec2 i = ivec2(floor(p));
    vec2 f = p - vec2(i);
    f = f*f*f*(f*(f*6.0 - 15.0) + 10.0);
    return mix(mix(hash(i, period, seed), hash(i + ivec2(1, 0), period, seed), f.x), mix(hash(i + ivec2(0, 1), period, seed), hash(i + ivec2(1, 1), period, seed), f.x), f.y);
}

float bumps(in vec2 uv)
{
    float sum = 0.0;
    float amplitude = 0.5;
    int period = 6;
    for (int n=ZERO; n<7; ++n)
    {
        sum += amplitude*noise(uv*float(period), period, uint(n));
        amplitude *= 0.55;
        period = 2*period + 1;
    }
    return sum; // (about 1.1 at most)
}

// Scattered bushes of two sizes. Returns how high this is above the ground, relative to the tallest
float plants(in vec2 uv)
{
    float ragged = 1.0 + 0.9*(noise(uv*179.0, 179, 24u) - 0.5) + 0.5*(noise(uv*431.0, 431, 25u) - 0.5);
    float highest = 0.0;
    for (int n=ZERO; n<18; ++n)
    {
        int period = (n < 9) ? 17 : 29;
        uint seed = (n < 9) ? 20u : 30u;
        vec2 p = uv*float(period);
        ivec2 cell = ivec2(floor(p)) + ivec2(n % 3, (n/3) % 3) - 1;
        if (hash(cell, period, seed) > ((n < 9) ? 0.75 : 0.5)) continue;
        float size = hash(cell, period, seed + 3u);
        float radius = mix(0.10, 0.34, size*sqrt(size));
        float r = length(p - vec2(cell) - vec2(hash(cell, period, seed + 1u), hash(cell, period, seed + 2u)))/(radius*ragged);
        highest = max(highest, ((n < 9) ? 1.0 : 0.7)*radius/0.34*sqrt(max(0.0, 1.0 - r*r)));
    }
    return highest;
}

void main()
{
    // (in one loop, since compilers write out everything again for each place which uses it)
    const float E = 1.0/1024.0;
    vec2 here = vec2(0.0), sideways = vec2(0.0), upwards = vec2(0.0);
    for (int n=ZERO; n<5; ++n)
    {
        vec2 offset = (n == 1) ? vec2(E, 0.0) : (n == 2) ? vec2(-E, 0.0) : (n == 3) ? vec2(0.0, E) : (n == 4) ? vec2(0.0, -E) : vec2(0.0);
        vec2 height = vec2(bumps(vTexCoord + offset), plants(vTexCoord + offset));
        if (n == 0) here = height;
        else if (n < 3) sideways += sign(offset.x)*height/(2.0*E);
        else upwards += sign(offset.y)*height/(2.0*E);
    }
    vec2 slope = (here.y > 0.0) ? 0.035*vec2(sideways.y, upwards.y) : 0.02*vec2(sideways.x, upwards.x);
    float stones = smoothstep(0.80, 0.86, noise(vTexCoord*211.0, 211, 11u))*smoothstep(0.45, 0.6, noise(vTexCoord*13.0, 13, 12u));
    soil_out = vec4(clamp(here.x/1.1 + 0.25*stones, 0.0, 1.0), smoothstep(0.0, 0.25, here.y), clamp(0.5 + 0.25*slope, 0.0, 1.0));
}
