// Add up the residual error of the voxels of the finer level, to form the right hand side of the next coarser level.
// (Here the mg-common.glsl uniforms describe the finer level).

uniform floatSampler3D P_sampler;
uniform sampler3D C_sampler;
uniform floatSampler3D R_sampler;
uniform sampler2D map_sampler;  // which voxels are combined (see Multigrid.combine)

float residual(in ivec3 X)
{
    if (isOutside(X)) return 0.0;
    vec3 lo, hi;
    stencil(C_sampler, X, lo, hi);
    float diagonal = dot(lo + hi, vec3(1.0));
    if (diagonal < 1.0e-6) return 0.0;
    diagonal += uLeak;
    return fetchFloat(R_sampler, X).x - (neighborSum(P_sampler, X, lo, hi) - diagonal*fetchFloat(P_sampler, X).x);
}

void kernel(in ivec3 X, out vec4 R_out)
{
    vec2 x = texelFetch(map_sampler, ivec2(X.x, 0), 0).xy, y = texelFetch(map_sampler, ivec2(X.y, 1), 0).xy, z = texelFetch(map_sampler, ivec2(X.z, 2), 0).xy;
    ivec3 F = ivec3(x.x, y.x, z.x);
    ivec3 count = ivec3(x.y, y.y, z.y);
    float sum = 0.0;
    for (int k=0; k<count.z; ++k)
    for (int j=0; j<count.y; ++j)
    for (int i=0; i<count.x; ++i)
        sum += residual(F + ivec3(i, j, k));
    R_out = vec4(0.5*sum); // (see mg-coarsen.glsl)
}
