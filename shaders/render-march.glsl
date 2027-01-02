//////////////////////////////////////////////////////////////////////////////////////////////////////
// Draws the gas while it is moving: march a ray for each pixel through the table of what it looks like (see render-look.glsl), in front of what was
// drawn by render-scene. This gives nearly the same result as render-volume, many times faster.
//////////////////////////////////////////////////////////////////////////////////////////////////////

layout(location = 0) out vec4 radiance_out;

uniform sampler2D scene_sampler;   // the radiance of whatever is behind the gas, and its distance
uniform sampler3D look_sampler;
uniform float uLookUnit;
uniform float uLookGain;
uniform sampler3D motion_sampler;  // (see render-volume.glsl)
uniform float uBehind;
uniform float uVoxel;              // size of the finest voxels
uniform float uStepSize;           // in units of that
uniform float uAnisotropy;

void main()
{
    init();
    vec3 dir = cameraRay();
    vec3 pos = uCamPos;
    vec4 behind = texelFetch(scene_sampler, ivec2(gl_FragCoord.xy), 0);

    vec3 L = vec3(0.0);
    vec3 Tr = vec3(1.0);
    float meanDepth = 0.0;
    float meanWeight = 0.0;
    float t0, t1;
    bool hit = intersectBox(pos, dir, uVolMin, uVolMax, t0, t1);
    t0 = max(t0, 0.0);
    t1 = min(t1, behind.a);
    if (hit && t1 > t0)
    {
        float phase = phaseFunction(dot(dir, uSunDir), uAnisotropy);
        float pixel = uTanHalfFov/uResolution.y;
        float h = max(uStepSize*uVoxel*sizeAlong(toVolume(pos + t0*dir), dir), pixel*t0);
        float hLight = uDL*float(uN.x)/float(uLightN.x); // (this and uVoxel are for the smallest voxels)
        float offset = dither();
        float t = t0;                                                   // the last point to be looked up,
        vec3 lastExtinction = vec3(0.0), lastSource = vec3(0.0);        // and what was there
        float dt = h*offset;
        vec3 poolSize = vec3(textureSize(look_sampler, 0));
        for (int n=ZERO; n<1024; ++n)
        {
            if (t >= t1) break;

            // Take large steps through empty space
            vec3 uvw = toVolume(pos + t*dir);
            float size = sizeAlong(uvw, dir);
            if (textureLod(extinction_sampler, uvw, 3.0).a < 1.0e-5)
            {
                t += 3.0*hLight*size;
                h = max(uStepSize*uVoxel*size, pixel*t);
                dt = h*offset;
                lastExtinction = lastSource = vec3(0.0);
                continue;
            }

            // and fairly large ones through the thin gas inside a fireball, as long as its crust is not too close
            vec3 around = textureLod(extinction_sampler, uvw, 1.0).rgb;
            dt *= clamp(0.03/max(1.0e-6, max(around.x, max(around.y, around.z))*h), 1.0, 3.0);
            dt = min(dt, t1 - t);

            // Where is the gas which is now at the next point in the current state?
            uvw = toVolume(pos + (t + dt)*dir);
            vec3 x = uvw*vec3(uN);
            if (uBehind > 0.0) x -= uBehind*textureLod(motion_sampler, uvw, 0.0).xyz;
            vec3 P = clamp(x, vec3(0.0), vec3(uN))*float(uScale);
            ivec3 brick = min(ivec3(P)/BRICK, uN*uScale/BRICK - 1);
            uvec4 tile = findBrick(table_sampler, brick);
            vec3 extinction, source;
            if (tile.a != 0u)
            {
                // (the table contains the average over the three colors, whose ratios vary slowly enough to take from the coarse grid)
                vec4 look = textureLod(look_sampler, (vec3(ivec3(tile.xyz)*TILE + 1 - brick*BRICK) + P)/poolSize, 0.0);
                float mean = dot(around, vec3(1.0/3.0));
                extinction = look.a/uLookUnit*((mean > 0.0) ? around/mean : vec3(1.0));
                source = look.rgb/(uLookUnit*uLookGain);
            }
            else
            {
                vec3 scattering, emission;
                uvw = x/vec3(uN);
                evaluateCoarse(uvw, extinction, scattering, emission);
                source = emission;
                if (dot(scattering, vec3(1.0)) > 0.0)
                    source += 0.7*scattering*(phase*uSunLight*exp(-textureLod(shadow_sampler, uvw, 0.0).rgb) + uMultipleScattering*textureLod(fluence_sampler, uvw, 0.0).rgb/(4.0*PI_));
            }
            float density = max(extinction.x, max(extinction.y, extinction.z));

            // Assume that both vary linearly between the two points. (Otherwise thin sheets of smoke would be full of noise)
            vec3 k = 0.5*(lastExtinction + extinction);
            vec3 j = 0.5*(lastSource + source);
            lastExtinction = extinction;
            lastSource = source;
            if (dot(k + j, vec3(1.0)) > 0.0)
            {
                vec3 dTr = exp(-k*dt);
                L += Tr*j*mix((1.0 - dTr)/max(k, vec3(1.0e-12)), vec3(dt), lessThan(k*dt, vec3(1.0e-4)));
                float w = dot(Tr*(1.0 - dTr), vec3(1.0)) + 1.0e-6;
                meanDepth += w*t;
                meanWeight += w;
                Tr *= dTr;
                if (max(Tr.x, max(Tr.y, Tr.z)) < 0.005) { Tr = vec3(0.0); break; }
            }
            t += dt;
            h = max(uStepSize*uVoxel*size, pixel*t);

            // Take smaller steps through dense regions to resolve their surfaces, and larger ones once most of the light is blocked
            dt = h*clamp(0.8/max(1.0e-6, density*h), 0.5, 1.0)*mix(2.0, 1.0, max(Tr.x, max(Tr.y, Tr.z)));
        }
    }

    // Haze between the camera and the gas
    vec3 opacity = 1.0 - Tr;
    if (meanWeight > 0.0)
    {
        vec3 clear = airTransmittance(pos, dir, meanDepth/meanWeight);
        L = L*clear + (1.0 - clear)*opacity*horizonRadiance(dir);
    }
    L += Tr*behind.rgb;
    L = clamp(L, vec3(0.0), vec3(6.0e4));
    if (any(isnan(L))) L = vec3(0.0);

    // The distance is needed by render-upsample.glsl
    radiance_out = vec4(L, (meanWeight > 0.0 && dot(opacity, vec3(1.0/3.0)) > 0.4) ? -min(meanDepth/meanWeight, 6.0e4) : min(behind.a, 6.0e4));
}
