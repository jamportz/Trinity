//////////////////////////////////////////////////////////////////////////////////////////////////////
// Subtract the pressure gradient, which leaves the velocity field with the required divergence.
//
// The second output is the field to advect in the next step. Simply advecting the velocity, then projecting, is only first
// order accurate in time, and steadily drains energy from the flow. Instead, part of the force and pressure gradient is applied
// at the start of each step, and the rest at the end (at the other end of the trajectory). If they are split equally this
// is second order accurate, i.e. Crank-Nicolson, and amounts to advecting the velocity "reflected" by the projection:
//   "An Advection-Reflection Solver for Detail-Preserving Fluid Simulation", Zehnder, Narain & Thomaszewski (2018)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D V_sampler;
uniform floatSampler3D P_sampler;
uniform sampler3D coefficient_sampler;
uniform sampler3D aperture_sampler;
uniform sampler3D impulse_sampler;  // force applied at the end of the last step
uniform float uReflect;             // ratio of the impulse to apply at the start of the next step to this

void kernel(in ivec3 X, out vec4 V_out, out vec4 advected_out)
{
    // On open sides, extrapolate outwards from the nearest solved-for face
    ivec3 lo = uOpenLo;
    ivec3 hi = uN - 1 - uOpenHi;
    ivec3 Fx = ivec3(max(X.x, lo.x), clamp(X.yz, lo.yz, hi.yz));
    ivec3 Fy = ivec3(clamp(X.x, lo.x, hi.x), max(X.y, lo.y), clamp(X.z, lo.z, hi.z));
    ivec3 Fz = ivec3(clamp(X.xy, lo.xy, hi.xy), max(X.z, lo.z));

    vec3 v = vec3(texelFetch(V_sampler, Fx, 0).x, texelFetch(V_sampler, Fy, 0).y, texelFetch(V_sampler, Fz, 0).z);
    vec3 a = vec3(texelFetch(aperture_sampler, Fx, 0).x, texelFetch(aperture_sampler, Fy, 0).y, texelFetch(aperture_sampler, Fz, 0).z);
    vec3 b = vec3(texelFetch(coefficient_sampler, Fx, 0).x, texelFetch(coefficient_sampler, Fy, 0).y, texelFetch(coefficient_sampler, Fz, 0).z);

    const ivec2 e = ivec2(1, 0);
    vec3 dp = vec3(fetchFloat(P_sampler, Fx).x - fetchFloat(P_sampler, max(Fx - e.xyy, 0)).x,
                   fetchFloat(P_sampler, Fy).x - fetchFloat(P_sampler, max(Fy - e.yxy, 0)).x,
                   fetchFloat(P_sampler, Fz).x - fetchFloat(P_sampler, max(Fz - e.yyx, 0)).x);

    // There is no flow through walls or colliders
    vec3 flows = vec3(greaterThan(a, vec3(0.0))) * vec3(notEqual(ivec3(Fx.x, Fy.y, Fz.z), ivec3(0)));
    vec3 gradp = dp*b/max(a, vec3(1.0e-3));
#ifdef STRETCHED
    vec3 sx = voxelSize(vec3(Fx) + 0.5), sy = voxelSize(vec3(Fy) + 0.5), sz = voxelSize(vec3(Fz) + 0.5);
    gradp /= vec3(sx.y*sx.z, sy.x*sy.z, sz.x*sz.y); // (see sim-coefficients.glsl)
#endif
#ifdef SI_UNITS
    float compression = airCompression(heightAt(float(Fx.y) + 0.5));
    gradp /= vec3(compression, airCompression(heightAt(float(Fy.y))), compression); // (the same)
#endif
    V_out = toHalf(vec4(flows*(v - gradp), 0.0));

    vec3 impulse = vec3(texelFetch(impulse_sampler, Fx, 0).x, texelFetch(impulse_sampler, Fy, 0).y, texelFetch(impulse_sampler, Fz, 0).z);
    advected_out = toHalf(vec4(V_out.xyz + uReflect*flows*(impulse - gradp), 0.0));
}
