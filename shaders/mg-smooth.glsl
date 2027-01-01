// One relaxation sweep. This is Jacobi iteration, but over a cycle of sweeps the weight uOmega takes the values which
// make the overall error reduction a Chebyshev polynomial, optimal for damping the high frequency errors which
// the coarser levels cannot see. (On a GPU which can't update in place this beats red-black Gauss-Seidel).

uniform floatSampler3D P_sampler;
uniform sampler3D C_sampler;
uniform floatSampler3D R_sampler;
uniform float uOmega;
uniform float uGuess;  // scale applied to the current p (zero means start from scratch)

void kernel(in ivec3 X, out vec4 P_out)
{
    P_out = vec4(0.0);
    if (isOutside(X)) return;
    vec3 lo, hi;
    stencil(C_sampler, X, lo, hi);
    float diagonal = dot(lo + hi, vec3(1.0));
    if (diagonal < 1.0e-6) return; // (completely enclosed by solid)
    diagonal += uLeak;
    float r = fetchFloat(R_sampler, X).x;
    if (uGuess == 0.0)
        P_out = vec4(-uOmega*r/diagonal);
    else
    {
        float p = fetchFloat(P_sampler, X).x;
        float s = neighborSum(P_sampler, X, lo, hi);
        P_out = vec4(mix(uGuess*p, (uGuess*s - r)/diagonal, uOmega));
    }
}
