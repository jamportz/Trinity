//////////////////////////////////////////////////////////////////////////////////////////////////////
// Shared by the multigrid kernels, which solve for the pressure p in
//
//      sum over faces f of  C_f (p_neighbor - p)  =  r
//
// where C_f are the coefficients on the voxel faces (see sim-coefficients.glsl), and r is the divergence.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform ivec3 uN;            // resolution of this level
uniform ivec3 uOutsideLo;    // number of layers of voxels on each side which represent the outside, where p = 0
uniform ivec3 uOutsideHi;    // (this is one on the open sides)
uniform float uLeak;         // tiny extra diagonal term, which makes the problem well-posed in a sealed box

bool isOutside(in ivec3 X)
{
    return any(lessThan(X, uOutsideLo)) || any(greaterThanEqual(X, uN - uOutsideHi));
}

// Coefficients coupling voxel X to its six neighbors (or zero on the sides of the domain)
void stencil(in sampler3D C, in ivec3 X, out vec3 lo, out vec3 hi)
{
    const ivec2 e = ivec2(1, 0);
    lo = texelFetch(C, X, 0).xyz*vec3(greaterThan(X, ivec3(0)));
    hi = vec3(0.0);
    if (X.x < uN.x-1) hi.x = texelFetch(C, X + e.xyy, 0).x;
    if (X.y < uN.y-1) hi.y = texelFetch(C, X + e.yxy, 0).y;
    if (X.z < uN.z-1) hi.z = texelFetch(C, X + e.yyx, 0).z;
}

// Sum over faces of C_f p_neighbor
float neighborSum(in floatSampler3D P, in ivec3 X, in vec3 lo, in vec3 hi)
{
    const ivec2 e = ivec2(1, 0);
    float s = 0.0;
    if (X.x > 0)      s += lo.x*fetchFloat(P, X - e.xyy).x;
    if (X.y > 0)      s += lo.y*fetchFloat(P, X - e.yxy).x;
    if (X.z > 0)      s += lo.z*fetchFloat(P, X - e.yyx).x;
    if (X.x < uN.x-1) s += hi.x*fetchFloat(P, X + e.xyy).x;
    if (X.y < uN.y-1) s += hi.y*fetchFloat(P, X + e.yxy).x;
    if (X.z < uN.z-1) s += hi.z*fetchFloat(P, X + e.yyx).x;
    return s;
}
