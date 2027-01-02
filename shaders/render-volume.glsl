//////////////////////////////////////////////////////////////////////////////////////////////////////
// Draws the gas: march a ray through the volume for each pixel, in front of what was drawn by render-scene.
//////////////////////////////////////////////////////////////////////////////////////////////////////

layout(location = 0) out vec4 radiance_out;

uniform float uBlend;              // weight of this sample relative to those accumulated so far
uniform bool  uStoreDistance;      // in the last channel (see render-upsample.glsl)
uniform sampler3D motion_sampler;  // where the gas was one timestep ago, in voxels, relative to where it is in the current state,
uniform float uBehind;             // and how long before that to draw it, as a fraction of the timestep
uniform sampler2D radiance_sampler;
uniform sampler2D scene_sampler;   // the radiance of whatever is behind the gas, and its distance

uniform float uVoxel;              // size of the finest voxels, where they are smallest
uniform float uStepSize;           // in units of that
uniform int   uShadowSteps;        // number of extra samples towards the sun at full resolution
uniform float uAnisotropy;
uniform ivec3 uFluenceN;           // resolution of the table of indirect light

// Where the gas which is now at some point will have got to in the current state, as an offset in texture coordinates
vec3 drift(in vec3 uvw)
{
    vec3 offset = -uBehind*textureLod(motion_sampler, uvw, 0.0).xyz/vec3(uN);
    return -uBehind*textureLod(motion_sampler, uvw + offset, 0.0).xyz/vec3(uN);
}

// The table of sunlight is too coarse to contain the shadows which small features cast on each other. So the first part of the way from each point towards
// the sun is done at full resolution instead. This is the length of that part,
float nearby(in vec3 uvw)
{
    return 0.75*uVoxel*sizeAlong(uvw, uSunDir)*(pow(1.8, float(uShadowSteps)) - 1.0)/0.8;
}

// and the fraction of the light which gets through it
vec3 selfShadow(in vec3 pos, in float xi)
{
    vec3 depth = vec3(0.0);
    float t = 0.0;
    float dt = 0.75*uVoxel*sizeAlong(toVolume(pos), uSunDir);
    for (int n=0; n<uShadowSteps; ++n)
    {
        vec3 extinction, scattering, emission;
        evaluateMedium(toVolume(pos + (t + xi*dt)*uSunDir), extinction, scattering, emission);
        depth += dt*extinction;
        t += dt;
        dt *= 1.8;
    }
    return exp(-depth);
}

float meanFluence(in vec3 uvw) { return dot(textureLod(fluence_sampler, uvw, 0.0).rgb, vec3(1.0/3.0)); }

// Indirect light reaching a point, relative to that in the table. The table is too coarse to contain the shading of small features, so look for
// whatever is in the way close by, in the direction from which most of the light comes
float shelter(in vec3 pos, in float xi)
{
    vec3 uvw = toVolume(pos);
    float mean = meanFluence(uvw);
    vec2 e = vec2(1.0, 0.0);
    vec3 n = 1.0/vec3(uFluenceN);
    vec3 change = vec3(meanFluence(uvw + e.xyy*n) - meanFluence(uvw - e.xyy*n), meanFluence(uvw + e.yxy*n) - meanFluence(uvw - e.yxy*n), meanFluence(uvw + e.yyx*n) - meanFluence(uvw - e.yyx*n));
    float steepness = length(change);
    float directed = smoothstep(0.05, 0.6, steepness/max(1.0e-9, mean));
    if (directed < 0.02) return 1.0;
    vec3 dir = normalize(change/voxelSize(uvw*vec3(uN)));
    float depth = 0.0;
    float t = 0.0;
    float dt = 1.2*uVoxel*sizeAlong(uvw, dir);
    for (int i=ZERO; i<4; ++i)
    {
        vec3 extinction, scattering, emission;
        evaluateMedium(toVolume(pos + (t + xi*dt)*dir), extinction, scattering, emission);
        depth += dt*dot(extinction, vec3(1.0/3.0));
        t += dt;
        dt *= 2.0;
    }
    return mix(1.0, 0.15 + 1.6*exp(-0.35*depth), 0.8*directed);
}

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
        float pixel = 1.4*uTanHalfFov/uResolution.y; // (there is no point in steps which are much smaller than this, relative to the distance)
        float h = max(uStepSize*uVoxel*sizeAlong(toVolume(pos + t0*dir), dir), pixel*t0);
        float hLight = uDL*float(uN.x)/float(uLightN.x); // (where the voxels are smallest)
        bool building = (uJitter.x >= 0.0);
        vec2 random = building ? dithers() : vec2(rand(), rand());
        float offset = random.x;
        float t = t0;
        float dt = h*offset;

        // The light which the gas scatters towards us, before taking account of what is in the way close to each point. Finding that out takes much longer
        // than everything else, so it is only done for one point, chosen at random (in proportion to how much it contributes)
        vec3 sunlit = vec3(0.0), skylit = vec3(0.0), chosen = vec3(0.0);
        float total = 0.0;
        float dice = random.y;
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
                dt = h*(building ? offset : rand());
                continue;
            }

            // and fairly large ones through the thin gas inside a fireball, as long as its crust is not too close
            vec3 around = textureLod(extinction_sampler, uvw, 1.0).rgb;
            dt *= clamp(0.06/max(1.0e-6, max(around.x, max(around.y, around.z))*h), 1.0, 4.0);

            dt = min(dt, t1 - t);
            float xi = building ? offset : rand();
            vec3 p = pos + (t + xi*dt)*dir;
            uvw = toVolume(p);
            if (uBehind > 0.0)
            {
                uvw += drift(uvw);
                p = fromVolume(uvw);
            }
            vec3 extinction, scattering, emission;
            evaluateMedium(uvw, extinction, scattering, emission);
            float hidden = crevice;
            float density = max(extinction.x, max(extinction.y, extinction.z));
            if (density + dot(emission, vec3(1.0)) > 0.0)
            {
                vec3 dTr = exp(-extinction*dt);
                vec3 weight = Tr*mix((1.0 - dTr)/max(extinction, vec3(1.0e-12)), vec3(dt), lessThan(extinction*dt, vec3(1.0e-4)));
                L += weight*emission;
                if (max(scattering.x, max(scattering.y, scattering.z)) > 0.0)
                {
                    vec3 sun = weight*scattering*phase*uSunLight*sunTransmittance(p + nearby(uvw)*uSunDir);
                    vec3 sky = weight*scattering*uMultipleScattering*textureLod(fluence_sampler, uvw, 0.0).rgb*exp(-1.5*hidden)/(4.0*PI_);
                    sunlit += sun;
                    skylit += sky;
                    float share = dot(sun + sky, vec3(1.0));
                    total += share;
                    dice = fract(dice + 0.618034);
                    if (dice*total < share) chosen = p;
                }
                float w = dot(Tr*(1.0 - dTr), vec3(1.0)) + 1.0e-6;
                meanDepth += w*t;
                meanWeight += w;
                Tr *= dTr;
                if (max(Tr.x, max(Tr.y, Tr.z)) < 0.005) { Tr = vec3(0.0); break; }
            }
            t += dt;
            h = max(uStepSize*uVoxel*size, pixel*t);

            // Take smaller steps through dense regions to resolve their surfaces, and larger ones once most of the light is blocked
            dt = h*clamp(0.6/max(1.0e-6, density*h), 0.3, 1.0)*mix(3.0, 1.0, max(Tr.x, max(Tr.y, Tr.z)));
        }
        if (total > 1.0e-3*dot(L, vec3(1.0))) L += sunlit*selfShadow(chosen, offset) + skylit*((uShadowSteps > 2) ? shelter(chosen, offset) : 1.0);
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
    float alpha = (uTransparent && behind.a > 1.0e8) ? dot(opacity, vec3(1.0/3.0)) : 1.0;
    if (uStoreDistance) alpha = (meanWeight > 0.0 && dot(opacity, vec3(1.0/3.0)) > 0.4) ? -min(meanDepth/meanWeight, 6.0e4) : min(behind.a, 6.0e4);
    radiance_out = vec4(L, alpha);
    if (uBlend < 1.0) radiance_out = mix(texelFetch(radiance_sampler, ivec2(gl_FragCoord.xy), 0), radiance_out, uBlend);
}
