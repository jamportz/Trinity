// Add the (trilinearly interpolated) solution of the next coarser level as a correction to this one

uniform floatSampler3D P_sampler;        // current solution of this level
uniform sampler3D C_sampler;
uniform floatSampler3D coarse_sampler;   // solution of the coarser level
uniform ivec3 uCoarseN;
uniform ivec3 uRatio;
uniform vec3 uMirrorLo;             // factors which extrapolate the coarse solution past the sides of the domain:
uniform vec3 uMirrorHi;             // 1 at walls (zero gradient), negative at open sides (so p passes through zero)

void kernel(in ivec3 X, out vec4 P_out)
{
    P_out = vec4(0.0);
    if (isOutside(X)) return;
    vec3 lo, hi;
    stencil(C_sampler, X, lo, hi);
    if (dot(lo + hi, vec3(1.0)) < 1.0e-6) return;

    vec3 c = (vec3(X) + 0.5)/vec3(uRatio) - 0.5;
    ivec3 a = ivec3(floor(c));
    vec3 f = c - vec3(a);
    float sum = 0.0;
    for (int n=0; n<8; ++n)
    {
        ivec3 o = ivec3(n & 1, (n >> 1) & 1, (n >> 2) & 1);
        vec3 w = mix(1.0 - f, f, vec3(o));
        ivec3 q = a + o;
        vec3 m = mix(vec3(1.0), uMirrorLo, lessThan(q, ivec3(0))) * mix(vec3(1.0), uMirrorHi, greaterThanEqual(q, uCoarseN));
        sum += w.x*w.y*w.z * m.x*m.y*m.z * fetchFloat(coarse_sampler, clamp(q, ivec3(0), uCoarseN - 1)).x;
    }
    P_out = vec4(fetchFloat(P_sampler, X).x + sum);
}
