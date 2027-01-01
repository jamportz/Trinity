//////////////////////////////////////////////////////////////////////////////////////////////////////
// How bright the fireball looks from each direction, far away. It is often hidden by smoke, except for some cracks which are too narrow for
// the light grid to resolve, so look at it from outside at full resolution. The result is the average radiance of a disc around
// its center. Each pixel of this image is one ray. Those for the same direction are next to each other, and are averaged afterwards
// (see render-intensity-average.glsl).
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D shadow_sampler;    // (see render-indirect.glsl for these)
uniform sampler3D fluence_sampler;
uniform float uMultipleScattering;
uniform sampler2D fireball_sampler;  // (see render-fireball.glsl)
uniform vec4  uRandom;
uniform ivec2 uDirections;           // size of the table of directions
uniform ivec2 uRays;                 // number of rays for each of them
uniform float uVoxel;                // size of the finest voxels

layout(location = 0) out vec4 radiance_out;

void main()
{
    init();
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 direction = p/uRays;
    p -= direction*uRays;
    int n = p.x + uRays.x*p.y;
    int rays = uRays.x*uRays.y;

    vec4 fireball = texelFetch(fireball_sampler, ivec2(0), 0);
    float radius = FIREBALL_RADIUS*fireball.w;
    vec3 dir = mapToDirection((vec2(direction) + 0.5)/vec2(uDirections));
    vec3 u = normalize((abs(dir.y) > 0.9) ? vec3(0.0, -dir.z, dir.y) : vec3(dir.z, 0.0, -dir.x));
    vec3 v = cross(dir, u);

    // spread evenly over the disc
    float r = radius*sqrt((float(n) + uRandom.x)/float(rays));
    float phi = 2.399963*float(n) + 2.0*PI_*uRandom.y;
    vec3 pos = fireball.xyz + radius*dir + r*(cos(phi)*u + sin(phi)*v);
    float start = fract(uRandom.z + 0.618034*float(n));

    const int STEPS = 96;
    float dt = max(2.0*radius/float(STEPS), uVoxel);
    vec3 L = vec3(0.0);
    vec3 Tr = vec3(1.0);
    for (int i=ZERO; i<STEPS; ++i)
    {
        float t = (float(i) + start)*dt;
        if (t >= 2.0*radius) break;
        vec3 uvw = (pos - t*dir - uVolMin)/uL;
        if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) continue;
        vec3 extinction, scattering, emission;
        evaluateMedium(uvw, extinction, scattering, emission);
        vec3 dTr = exp(-extinction*dt);
        vec3 light = uSunLight*exp(-textureLod(shadow_sampler, uvw, 0.0).rgb) + uMultipleScattering*textureLod(fluence_sampler, uvw, 0.0).rgb;
        L += Tr*(emission + scattering*light/(4.0*PI_))*mix((1.0 - dTr)/max(extinction, vec3(1.0e-12)), vec3(dt), lessThan(extinction*dt, vec3(1.0e-4)));
        Tr *= dTr;
        if (max(Tr.x, max(Tr.y, Tr.z)) < 0.01) break;
    }
    radiance_out = vec4(clamp(L, vec3(0.0), vec3(6.0e4)), 1.0);
}
