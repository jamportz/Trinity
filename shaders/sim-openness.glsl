//////////////////////////////////////////////////////////////////////////////////////////////////////
// Fraction of the thermal radiation emitted at each point which escapes from the gas, rather than being absorbed again nearby. This is
// close to zero inside a fireball, which therefore stays hot, and about a half at its surface, which cools quickly.
//
// The optical depth is found by stepping outwards in several directions, through coarser and coarser mips.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D activity_sampler;
uniform ivec3 uOpennessN;

float escape(in vec3 x, in vec3 dir)
{
    float depth = 0.0;
    float t = 0.0;
    for (int n=ZERO; n<9; ++n)
    {
        float dt = max(1.0, 0.7*t);
        vec3 uvw = (x + (t + 0.5*dt)*dir)/vec3(uN);
        if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) break;
        depth += dt*textureLod(activity_sampler, uvw, log2(dt)).y;
        if (depth > 8.0) break;
        t += dt;
    }
    return exp(-depth);
}

void kernel(in ivec3 X, out vec4 openness_out)
{
    vec3 x = (vec3(X) + 0.5)*vec3(uN)/vec3(uOpennessN);
    const float c = 0.57735;
    float sum = 0.0;
    for (int n=ZERO; n<14; ++n)
    {
        // towards the corners of a cube, then its faces
        vec3 dir = c*(2.0*vec3(ivec3(n, n >> 1, n >> 2) & 1) - 1.0);
        if (n >= 8) dir = vec3(equal(ivec3((n - 8) >> 1), ivec3(0, 1, 2)))*(((n & 1) == 0) ? 1.0 : -1.0);
        sum += escape(x, dir);
    }
    openness_out = vec4(sum/14.0);
}
