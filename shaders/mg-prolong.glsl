// Add the (trilinearly interpolated) solution of the next coarser level as a correction to this one

uniform floatSampler3D P_sampler;        // current solution of this level
uniform sampler3D C_sampler;
uniform floatSampler3D coarse_sampler;   // solution of the coarser level
uniform ivec3 uCoarseN;
uniform sampler2D map_sampler;           // where each voxel is relative to the coarser ones (see Multigrid.combine)

void kernel(in ivec3 X, out vec4 P_out)
{
    P_out = vec4(0.0);
    if (isOutside(X)) return;
    vec3 lo, hi;
    stencil(C_sampler, X, lo, hi);
    if (dot(lo + hi, vec3(1.0)) < 1.0e-6) return;

    vec2 x = texelFetch(map_sampler, ivec2(X.x, 3), 0).xy, y = texelFetch(map_sampler, ivec2(X.y, 4), 0).xy, z = texelFetch(map_sampler, ivec2(X.z, 5), 0).xy;
    ivec3 a = ivec3(x.x, y.x, z.x);
    vec3 f = vec3(x.y, y.y, z.y);
    float sum = 0.0;
    for (int n=0; n<8; ++n)
    {
        ivec3 o = ivec3(n & 1, (n >> 1) & 1, (n >> 2) & 1);
        vec3 w = mix(1.0 - f, f, vec3(o));
        sum += w.x*w.y*w.z*fetchFloat(coarse_sampler, min(a + o, uCoarseN - 1)).x;
    }
    P_out = vec4(fetchFloat(P_sampler, X).x + sum);
}
