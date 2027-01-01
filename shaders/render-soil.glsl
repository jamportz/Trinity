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
    for (int n=0; n<7; ++n)
    {
        sum += amplitude*noise(uv*float(period), period, uint(n));
        amplitude *= 0.55;
        period = 2*period + 1;
    }
    return sum; // (about 1.1 at most)
}

// Scattered bushes. Returns how high this is above the ground, relative to the tallest
float bushes(in vec2 uv, in int period, in float common_, in uint seed)
{
    vec2 p = uv*float(period);
    ivec2 cell = ivec2(floor(p));
    float highest = 0.0;
    for (int j=-1; j<=1; ++j)
    for (int i=-1; i<=1; ++i)
    {
        ivec2 c = cell + ivec2(i, j);
        if (hash(c, period, seed) > common_) continue;
        vec2 center = vec2(c) + vec2(hash(c, period, seed + 1u), hash(c, period, seed + 2u));
        float radius = mix(0.10, 0.34, pow(hash(c, period, seed + 3u), 1.6));
        float ragged = 1.0 + 0.9*(noise(uv*float(period*9), period*9, seed + 4u) - 0.5) + 0.5*(noise(uv*float(period*23), period*23, seed + 5u) - 0.5);
        float r = length(p - center)/(radius*ragged);
        highest = max(highest, radius/0.34*sqrt(max(0.0, 1.0 - r*r)));
    }
    return highest;
}

float plants(in vec2 uv) { return max(bushes(uv, 17, 0.75, 20u), 0.7*bushes(uv, 29, 0.5, 30u)); }

void main()
{
    vec2 uv = vTexCoord;
    vec2 e = vec2(1.0/1024.0, 0.0);
    float height = bumps(uv);
    float plant = plants(uv);
    vec2 slope = 0.02*vec2(bumps(uv + e.xy) - height, bumps(uv + e.yx) - height)/e.x;
    if (plant > 0.0) slope = 0.035*vec2(plants(uv + e.xy) - plants(uv - e.xy), plants(uv + e.yx) - plants(uv - e.yx))/(2.0*e.x);
    float stones = smoothstep(0.80, 0.86, noise(uv*211.0, 211, 11u))*smoothstep(0.45, 0.6, noise(uv*13.0, 13, 12u));
    soil_out = vec4(clamp(height/1.1 + 0.25*stones, 0.0, 1.0), smoothstep(0.0, 0.25, plant), clamp(0.5 + 0.25*slope, 0.0, 1.0));
}
