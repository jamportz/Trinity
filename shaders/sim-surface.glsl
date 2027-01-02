// Which way is out? Finds the direction in which the smoke gets thinner, in and around the surface of anything dense. This is smoothed over
// a few voxels, so that it is defined some way below the surface. The last channel is close to one wherever there is a surface. Also estimates the
// height above it (which is negative below it), in units of the smallest voxels. See billows.glsl

uniform sampler3D activity_sampler;
uniform ivec3 uSurfaceN;

// Fraction of light absorbed by a voxel of one of the coarser grids
float opacity(in vec3 uvw, in float lod)
{
    return 1.0 - exp(-exp2(lod)*textureLod(activity_sampler, uvw, lod).y);
}

void kernel(in ivec3 X, out vec4 surface_out, out vec4 height_out)
{
    vec3 uvw = (vec3(X) + 0.5)/vec3(uSurfaceN);
    vec3 outwards = vec3(0.0);
    float weight = 1.0;
    for (float lod=1.0; lod<4.0; ++lod)
    {
        vec3 e = exp2(lod)/vec3(uN);
        outwards -= weight*vec3(opacity(uvw + vec3(e.x, 0.0, 0.0), lod) - opacity(uvw - vec3(e.x, 0.0, 0.0), lod),
                                opacity(uvw + vec3(0.0, e.y, 0.0), lod) - opacity(uvw - vec3(0.0, e.y, 0.0), lod),
                                opacity(uvw + vec3(0.0, 0.0, e.z), lod) - opacity(uvw - vec3(0.0, 0.0, e.z), lod));
        weight *= 0.7;
    }
    float steepness = length(outwards);
    outwards /= max(steepness, 1.0e-6);

    // (but not if there is only a thin wisp)
    float thick = smoothstep(0.5, 0.95, opacity(uvw - 4.0*outwards/vec3(uN), 2.0));

    // So far this assumed that the voxels are cubes
    outwards /= voxelSize(uvw*vec3(uN));
    float scale = 1.0/max(length(outwards), 1.0e-6);
    surface_out = vec4(scale*outwards, thick*smoothstep(0.1, 0.5, steepness));

    // (each of the coarser grids blurs it over about twice the size of its voxels)
    float fine = 0.5 - opacity(uvw, 2.0);
    float coarse = 0.5 - opacity(uvw, 3.0);
    height_out = vec4(scale*mix(8.0*fine, 16.0*coarse, smoothstep(0.35, 0.5, abs(fine))));
}
