// Update the map of the indirect irradiance of the ground: light from the sky, hot gas, and sunlight scattered by the gas.

uniform vec4 uRandom;
uniform float uBlend;

in vec2 vTexCoord;
layout(location = 0) out vec4 irradiance_out;

void main()
{
    vec2 xz = mapToGround(vTexCoord);
    vec3 pos = vec3(xz.x, uVolMin.y + 1.0e-3*uL.y, xz.y);
    vec3 axis;
    float covers, apart;
    vec3 irradiance = fireballLight(pos, axis, covers, apart)*max(0.0, axis.y);

    // Unless this is right below the cloud, divide up the sky: a screen standing in the middle of the volume and facing this point
    // covers most of the cloud, which is often far brighter than anything else
    vec2 away = pos.xz - 0.5*(uVolMin.xz + uVolMax.xz);
    float distance = length(away);
    vec2 facing = away/max(1.0e-6, distance);
    vec2 side = vec2(-facing.y, facing.x);
    bool screen = (distance > 0.3*uL.x);
    if (screen)
    {
        const int WIDE = 6, HIGH = 4;
        for (int j=0; j<HIGH; ++j)
        for (int i=0; i<WIDE; ++i)
        {
            // (more closely spaced towards the middle)
            float u = 2.0*(float(i) + uRandom.x)/float(WIDE) - 1.0;
            vec2 q = vec2(0.5*u*sqrt(abs(u))*uL.x, (float(j) + uRandom.y)/float(HIGH)*uL.y);
            float area = (0.75*sqrt(abs(u))*uL.x*2.0/float(WIDE))*(uL.y/float(HIGH));
            vec2 to = q.x*side - away;
            vec3 dir = vec3(to.x, q.y, to.y);
            float d2 = dot(dir, dir);
            dir /= sqrt(d2);
            float solidAngle = area*abs(dot(dir.xz, facing))/d2;
            irradiance += solidAngle*dir.y*coneRadiance(pos, dir, 0.5*sqrt(area/d2), 0.5, 1.0 - apart);
        }
    }

    // The rest: cosine weighted directions, in a spiral
    const int COUNT = 16;
    for (int n=0; n<COUNT; ++n)
    {
        float u = (float(n) + uRandom.z)/float(COUNT);
        float phi = 2.399963*float(n) + 2.0*PI_*uRandom.w;
        vec3 dir = vec3(sqrt(u)*cos(phi), sqrt(max(1.0e-4, 1.0 - u)), sqrt(u)*sin(phi));
        if (screen)
        {
            float t = -distance/min(-1.0e-6, dot(dir.xz, facing));
            bool covered = dot(dir.xz, facing) < 0.0 && t*dir.y < uL.y && t*abs(dot(dir.xz, side)) < 0.5*uL.x;
            if (covered) continue;
        }
        irradiance += PI_/float(COUNT)*coneRadiance(pos, dir, 0.4, 0.5, 1.0 - apart);
    }

    vec3 previous = texture(ground_sampler, vTexCoord).rgb;
    irradiance_out = vec4(clamp(mix(previous, irradiance, uBlend), vec3(0.0), vec3(6.0e4)), 1.0);
}
