//////////////////////////////////////////////////////////////////////////////////////////////////////
// What does the gas look like, in each voxel of the sparse grid? This works out the light which it sends towards the camera, and how much it absorbs, once
// for each timestep. Then drawing a picture only takes one lookup at each point along a ray (see render-march.glsl).
//
// This accounts for the billows (see billows.glsl), and the shadows which they cast on each other. The latter are found by stepping through the
// same table for the previous state, which is moved along with the gas.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D look_sampler;            // the previous version of this, and
uniform usampler3D previous_table_sampler; // where to find each brick in it
uniform bool  uHasLook;
uniform sampler3D back_sampler;            // where the gas was then, in voxels, relative to where it is now
uniform float uLookUnit;                   // the table contains optical depths over this distance
uniform float uLookGain;                   // scale of the brightness
uniform vec3  uCamPos;
uniform int   uShadowSteps;
uniform float uAnisotropy;
uniform ivec3 uFluenceN;

// Optical depth of a voxel of the fine grid in the previous state, given a position in voxels of the coarse grid. What can be seen of a very dense voxel
// is only the surface, which is not shaded by the gas below it. So there is an upper limit to this
const float THICKEST = 1.0;

float thickness(in vec3 x, in float voxel)
{
    if (uHasLook)
    {
        vec3 P = clamp(x, vec3(0.0), vec3(uN))*float(uScale);
        ivec3 brick = min(ivec3(P)/BRICK, uN*uScale/BRICK - 1);
        uvec4 tile = findBrick(previous_table_sampler, brick);
        if (tile.a != 0u) return min(THICKEST, voxel/uLookUnit*textureLod(look_sampler, (vec3(ivec3(tile.xyz)*TILE + 1 - brick*BRICK) + P)/vec3(textureSize(look_sampler, 0)), 0.0).a);
    }
    return min(THICKEST, voxel*dot(textureLod(extinction_sampler, x/vec3(uN), 0.0).rgb, vec3(1.0/3.0)));
}

// Optical depth over the first part of the way from a point in some direction. The steps are given in voxels, and get longer with distance by the given factor
float depthTowards(in vec3 x, in vec3 dir, in int steps, in float first, in float growth, out float range)
{
    vec3 through = dir/voxelSize(x);
    float voxel = 1.0/length(through);
    through *= voxel/float(uScale);
    voxel *= uDL/float(uScale);
    float depth = 0.0;
    float t = 0.0;
    float dt = first;
    for (int n=ZERO; n<steps; ++n)
    {
        depth += dt*thickness(x + (t + 0.5*dt)*through, voxel);
        t += dt;
        dt *= growth;
    }
    range = t*voxel;
    return depth;
}

float brightness(in vec3 uvw) { return dot(textureLod(fluence_sampler, uvw, 0.0).rgb, vec3(1.0/3.0)); }

// Indirect light reaching a point, relative to that in the table. The table is too coarse to contain the shading of small features, so look for
// whatever is in the way close by, in the direction from which most of the light comes
float shelter(in vec3 uvw, in vec3 x)
{
    vec2 e = vec2(1.0, 0.0);
    vec3 n = 1.0/vec3(uFluenceN);
    float mean = brightness(uvw);
    vec3 change = vec3(brightness(uvw + e.xyy*n) - brightness(uvw - e.xyy*n), brightness(uvw + e.yxy*n) - brightness(uvw - e.yxy*n), brightness(uvw + e.yyx*n) - brightness(uvw - e.yyx*n));
    float steepness = length(change);
    float directed = smoothstep(0.05, 0.6, steepness/max(1.0e-9, mean));
    if (directed < 0.02) return 1.0;
    float range;
    float depth = depthTowards(x, normalize(change/voxelSize(x)), 4, 1.2, 2.0, range);
    return mix(1.0, 0.15 + 1.6*exp(-0.35*depth), 0.8*directed);
}

void kernel(in ivec3 X, out vec4 look_out)
{
    look_out = vec4(0.0);
    vec3 x = (vec3(X) + 0.5)/float(uScale);
    vec3 uvw = x/vec3(uN);
    if (textureLod(extinction_sampler, uvw, 2.0).a <= 0.0) return; // (there is nothing anywhere near here)

    // Is this hidden from the camera by the rest of the cloud? Then there is no need for all the detail
    vec3 pos = fromVolume(uvw);
    vec3 view = normalize(uCamPos - pos);
    float h = lightVoxel(uvw);
    float cover = 0.0;
    for (int n=ZERO; n<3; ++n)
    {
        float size = exp2(float(n));
        cover += h*size*dot(textureLod(extinction_sampler, toVolume(pos + h*(1.5*size - 0.25)*view), float(n)).rgb, vec3(1.0/3.0));
    }
    bool hidden = (cover > 7.0);

    vec3 extinction, scattering, emission;
    if (hidden) evaluateFields(uvw, fineFields(uvw), extinction, scattering, emission);
    else evaluateMedium(uvw, extinction, scattering, emission, 0.35/float(uScale));
    if (dot(extinction + emission, vec3(1.0)) <= 0.0) return;

    vec3 source = emission;
    if (dot(scattering, vec3(1.0)) > 0.0)
    {
        vec3 before = x + textureLod(back_sampler, uvw, 0.0).xyz;
        vec3 sunlight = uSunLight*sunTransmittance(pos);
        vec3 fluence = uMultipleScattering*textureLod(fluence_sampler, uvw, 0.0).rgb;
        if (!hidden)
        {
            if (dot(sunlight, vec3(1.0)) > 0.01*dot(fluence, vec3(1.0)))
            {
                float range;
                float depth = depthTowards(before, uSunDir, uShadowSteps, 0.75, 1.8, range);
                sunlight = uSunLight*exp(-depth)*sunTransmittance(pos + range*uSunDir);
            }
            fluence *= exp(-1.5*crevice)*shelter(uvw, before);
        }
        source += scattering*(phaseFunction(-dot(view, uSunDir), uAnisotropy)*sunlight + fluence/(4.0*PI_));
    }
    look_out = vec4(min(uLookGain*uLookUnit*source, vec3(6.0e4)), min(uLookUnit*dot(extinction, vec3(1.0/3.0)), 6.0e4));
}
