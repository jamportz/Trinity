//////////////////////////////////////////////////////////////////////////////////////////////////////
// Follow the flow through each voxel center, both backwards and forwards in time over one timestep.
// The resulting displacements (in voxel units) are then used to advect every field.
//
// The domain may expand during the step, about a fixed anchor point. This just changes the mapping between a voxel
// of the new grid and its position in the old one, so it costs nothing extra: like a comoving grid in cosmology.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D V_sampler;  // velocity at the start of the step
uniform float uDLold;         // voxel size at the start of the step
uniform vec3 uAnchor;         // fixed point of the domain expansion, as a fraction of its extents

// Trajectories can leave through open sides (by at most a few voxels), but not through walls
vec3 confine(in vec3 x)
{
    return clamp(x, -8.0*vec3(uOpenLo), vec3(uN) + 8.0*vec3(uOpenHi));
}

// Third order Runge-Kutta (Ralston)
vec3 trace(in vec3 x, in float c)
{
    vec3 k1 = sampleVelocity(V_sampler, x);
    vec3 k2 = sampleVelocity(V_sampler, x + 0.50*c*k1);
    vec3 k3 = sampleVelocity(V_sampler, x + 0.75*c*k2);
    return confine(x + c*(2.0*k1 + 3.0*k2 + 4.0*k3)/9.0);
}

void kernel(in ivec3 X, out vec4 back_out, out vec4 forward_out)
{
    vec3 x = vec3(X) + 0.5;
    float c = uDt/uDLold;
    float stretch = uDL/uDLold;
    vec3 a = uAnchor*vec3(uN);
    back_out    = toHalf(vec4(trace(a + (x - a)*stretch, -c) - x, 0.0));
    forward_out = toHalf(vec4(a + (trace(x, c) - a)/stretch - x, 0.0));
}
