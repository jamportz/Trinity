//////////////////////////////////////////////////////////////////////////////////////////////////////
// Remove the remaining divergence of the refined flow. That is a local problem, since the coarse grid has dealt with everything larger than its voxels. So a few sweeps of
// Jacobi iteration are enough. Where there is no refined flow next to a tile, there is no pressure.
//
// The channels are the pressure, the divergence, and the specific volume (see flow-detail.glsl). This is compiled twice: the first sweep also calculates the divergence.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D flow_sampler;         // the result of flow-detail.glsl, or of the last sweep
uniform usampler3D flow_table_sampler;
uniform float uOmega;

// The value in the next voxel along, in the same tile or another one
vec3 fetchNext(in ivec3 X, in ivec3 offset, in float volume)
{
    ivec3 local = flowLocal + offset;
    if (all(greaterThan(local, ivec3(0))) && all(lessThan(local, ivec3(FLOW_TILE - 1)))) return texelFetch(flow_sampler, flowOrigin + local, 0).xyz;
    ivec3 Y = X + offset;
    if (any(lessThan(Y, ivec3(0))) || any(greaterThanEqual(Y, 2*uN))) return vec3(0.0);
    ivec3 brick = Y/FLOW_BRICK;
    uvec4 tile = texelFetch(flow_table_sampler, brick, 0);
    if (tile.a == 0u) return vec3(0.0, 0.0, volume);
    return texelFetch(flow_sampler, ivec3(tile.xyz)*FLOW_TILE + 1 - brick*FLOW_BRICK + Y, 0).xyz;
}

// Conductance of the face between two voxels, for gas of the given specific volumes
float conductance(in float a, in float b) { return 2.0*a*b/max(1.0e-6, a + b); }

void kernel(in ivec3 X, out vec4 pressure_out)
{
    findTile(X);
    vec3 size = voxelSize(0.5*(vec3(X) + 0.5));
    vec3 area = size.yzx*size.zxy;
#ifdef FIRST_SWEEP
    vec4 here = fetchOwn(flow_sampler, ivec3(0));
    float volume = here.w;
#else
    vec3 here = fetchNext(X, ivec3(0), 0.0);
    float volume = here.z;
#endif
    float divergence = 0.0, diagonal = 0.0, sum = 0.0;
    for (int axis=ZERO; axis<3; ++axis)
    {
        ivec3 e = ivec3(axis == 0, axis == 1, axis == 2);
#ifdef FIRST_SWEEP
        vec4 next = fetchOwn(flow_sampler, e);
        float lower = conductance(volume, fetchOwn(flow_sampler, -e).w), upper = conductance(volume, next.w);
        divergence += area[axis]*((upper > 0.0 ? next[axis] : 0.0) - (lower > 0.0 ? here[axis] : 0.0));
#else
        vec3 before = fetchNext(X, -e, volume), after = fetchNext(X, e, volume);
        float lower = conductance(volume, before.z), upper = conductance(volume, after.z);
        sum += area[axis]/size[axis]*(lower*before.x + upper*after.x);
#endif
        diagonal += area[axis]/size[axis]*(lower + upper);
    }
    pressure_out = vec4(0.0, 0.0, volume, 0.0);
    if (diagonal <= 0.0) return;
#ifdef FIRST_SWEEP
    pressure_out.xy = vec2(-uOmega*divergence/diagonal, divergence);
#else
    pressure_out.xy = vec2(mix(here.x, (sum - here.y)/diagonal, uOmega), here.y);
#endif
    pressure_out = toHalf(pressure_out);
}
