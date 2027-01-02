//////////////////////////////////////////////////////////////////////////////////////////////////////
// Follow the flow through each voxel center, both backwards and forwards in time over one timestep.
// The resulting displacements (in voxel units) are then used to advect every field.
//
// The domain may expand during the step, about the center of its floor. This just changes the mapping between a voxel
// of the new grid and its position in the old one, so it costs nothing extra: like a comoving grid in cosmology.
//
// This is compiled in two versions: for the regular grid, and for the tiles in which the flow is refined (see js/flow.js).
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D V_sampler;  // velocity at the start of the step
uniform float uDLold;         // voxel size at the start of the step

// Trajectories can leave through open sides (by at most a few voxels), but not through walls
vec3 confine(in vec3 x)
{
    return clamp(x, -8.0*vec3(uOpenLo), vec3(uN) + 8.0*vec3(uOpenHi));
}

#ifdef REFINED
uniform sampler3D flow_sampler;
uniform usampler3D flow_table_sampler;
vec3 speed(in vec3 x) { return (sampleVelocity(V_sampler, x) + sampleDetail(flow_sampler, flow_table_sampler, x))/voxelSize(x); }
#else
vec3 speed(in vec3 x) { return sampleVelocity(V_sampler, x)/voxelSize(x); }
#endif

// Third order Runge-Kutta (Ralston)
vec3 trace(in vec3 x, in float c)
{
    vec3 k1 = speed(x);
    vec3 k2 = speed(x + 0.50*c*k1);
    vec3 k3 = speed(x + 0.75*c*k2);
    return confine(x + c*(2.0*k1 + 3.0*k2 + 4.0*k3)/9.0);
}

void kernel(in ivec3 X, out vec4 back_out, out vec4 forward_out)
{
    vec3 x = vec3(X) + 0.5;
#ifdef REFINED
    x *= 0.5;
#endif
    float c = uDt/uDLold;
    float expanded = uDL/uDLold;
    back_out    = toHalf(vec4(trace(inVoxels(trueScale(x)*expanded), -c) - x, 0.0));
    forward_out = toHalf(vec4(inVoxels(trueScale(trace(x, c))/expanded) - x, 0.0));
}
