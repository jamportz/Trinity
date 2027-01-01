//////////////////////////////////////////////////////////////////////////////////////////////////////
// Shared by the multigrid kernels, which solve for the pressure p in
//
//      sum over faces f of  C_f (p_neighbor - p)  =  r
//
// where C_f are the coefficients on the voxel faces (see sim-coefficients.glsl), and r is the divergence.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform ivec3 uN;            // resolution of this level
uniform vec3  uWeight;       // geometric weight of the interior faces of this level, per axis: (h_finest/h)^2
uniform vec3  uWeightLo;     // the same for the faces on the sides of the domain (zero for walls)
uniform vec3  uWeightHi;
uniform ivec3 uOutsideLo;    // number of layers of voxels on each side which represent the outside, where p = 0
uniform ivec3 uOutsideHi;    // (this is one on the open sides of the finest level)
uniform float uLeak;         // tiny extra diagonal term, which makes the problem well-posed in a sealed box

bool isOutside(in ivec3 X)
{
    return any(lessThan(X, uOutsideLo)) || any(greaterThanEqual(X, uN - uOutsideHi));
}

// Coefficients coupling voxel X to its six neighbors
void stencil(in sampler3D C, in ivec3 X, out vec3 lo, out vec3 hi)
{
    const ivec2 e = ivec2(1, 0);
    bvec3 first = equal(X, ivec3(0));
    bvec3 last  = equal(X, uN - 1);
    vec3 c = texelFetch(C, X, 0).xyz;
    lo = c*mix(uWeight, uWeightLo, first);
    hi = vec3(last.x ? c.x*uWeightHi.x : texelFetch(C, X + e.xyy, 0).x*uWeight.x,
              last.y ? c.y*uWeightHi.y : texelFetch(C, X + e.yxy, 0).y*uWeight.y,
              last.z ? c.z*uWeightHi.z : texelFetch(C, X + e.yyx, 0).z*uWeight.z);
}

// Sum over faces of C_f p_neighbor (with p = 0 beyond the sides of the domain)
float neighborSum(in sampler3D P, in ivec3 X, in vec3 lo, in vec3 hi)
{
    const ivec2 e = ivec2(1, 0);
    float s = 0.0;
    if (X.x > 0)      s += lo.x*texelFetch(P, X - e.xyy, 0).x;
    if (X.y > 0)      s += lo.y*texelFetch(P, X - e.yxy, 0).x;
    if (X.z > 0)      s += lo.z*texelFetch(P, X - e.yyx, 0).x;
    if (X.x < uN.x-1) s += hi.x*texelFetch(P, X + e.xyy, 0).x;
    if (X.y < uN.y-1) s += hi.y*texelFetch(P, X + e.yxy, 0).x;
    if (X.z < uN.z-1) s += hi.z*texelFetch(P, X + e.yyx, 0).x;
    return s;
}
