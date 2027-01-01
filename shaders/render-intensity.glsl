//////////////////////////////////////////////////////////////////////////////////////////////////////
// How bright the fireball looks from each direction, far away. It is often hidden by smoke, except for some cracks which are too narrow for
// the light grid to resolve, so look at it from outside at full resolution. The result is the average radiance of a disc around
// its center, and is averaged over time.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler2D previous_sampler;
uniform sampler3D shadow_sampler;    // (see render-indirect.glsl for these)
uniform sampler3D fluence_sampler;
uniform float uMultipleScattering;
uniform sampler2D fireball_sampler;  // (see render-fireball.glsl)
uniform vec4  uRandom;
uniform float uBlend;

in vec2 vTexCoord;
layout(location = 0) out vec4 intensity_out;

void main()
{
    init();
    const int RAYS = 32, STEPS = 96;
    vec4 fireball = texelFetch(fireball_sampler, ivec2(0), 0);
    float radius = FIREBALL_RADIUS*fireball.w;
    vec3 dir = mapToDirection(vTexCoord);
    vec3 u = normalize((abs(dir.y) > 0.9) ? vec3(0.0, -dir.z, dir.y) : vec3(dir.z, 0.0, -dir.x));
    vec3 v = cross(dir, u);
    float dt = 2.0*radius/float(STEPS);
    vec3 L = vec3(0.0);
    for (int n=0; n<((radius > 0.0) ? RAYS : 0); ++n)
    {
        // spread evenly over the disc
        float r = radius*sqrt((float(n) + uRandom.x)/float(RAYS));
        float phi = 2.399963*float(n) + 2.0*PI_*uRandom.y;
        vec3 pos = fireball.xyz + radius*dir + r*(cos(phi)*u + sin(phi)*v);
        float start = fract(uRandom.z + 0.618034*float(n));
        vec3 Tr = vec3(1.0);
        for (int i=0; i<STEPS; ++i)
        {
            vec3 uvw = (pos - (float(i) + start)*dt*dir - uVolMin)/uL;
            if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) continue;
            vec3 extinction, scattering, emission;
            evaluateMedium(uvw, extinction, scattering, emission);
            vec3 dTr = exp(-extinction*dt);
            vec3 light = uSunLight*exp(-textureLod(shadow_sampler, uvw, 0.0).rgb) + uMultipleScattering*textureLod(fluence_sampler, uvw, 0.0).rgb;
            L += Tr*(emission + scattering*light/(4.0*PI_))*mix((1.0 - dTr)/max(extinction, vec3(1.0e-12)), vec3(dt), lessThan(extinction*dt, vec3(1.0e-4)));
            Tr *= dTr;
            if (max(Tr.x, max(Tr.y, Tr.z)) < 0.01) break;
        }
    }
    L /= float(RAYS);
    vec3 previous = texelFetch(previous_sampler, ivec2(gl_FragCoord.xy), 0).rgb;
    intensity_out = vec4(clamp(mix(previous, L, uBlend), vec3(0.0), vec3(6.0e4)), 1.0);
}
