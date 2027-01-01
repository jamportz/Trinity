// Average the residual error of the finer level, to form the right hand side of the next coarser level.
// (Here the mg-common.glsl uniforms describe the finer level).

uniform floatSampler3D P_sampler;
uniform sampler3D C_sampler;
uniform floatSampler3D R_sampler;
uniform ivec3 uRatio;

float residual(in ivec3 X)
{
    if (any(greaterThanEqual(X, uN)) || isOutside(X)) return 0.0;
    vec3 lo, hi;
    stencil(C_sampler, X, lo, hi);
    float diagonal = dot(lo + hi, vec3(1.0));
    if (diagonal < 1.0e-6) return 0.0;
    diagonal += uLeak;
    return fetchFloat(R_sampler, X).x - (neighborSum(P_sampler, X, lo, hi) - diagonal*fetchFloat(P_sampler, X).x);
}

void kernel(in ivec3 X, out vec4 R_out)
{
    ivec3 F = X*uRatio;
    float sum = 0.0;
    for (int k=0; k<uRatio.z; ++k)
    for (int j=0; j<uRatio.y; ++j)
    for (int i=0; i<uRatio.x; ++i)
        sum += residual(F + ivec3(i, j, k));
    R_out = vec4(sum/float(uRatio.x*uRatio.y*uRatio.z));
}
