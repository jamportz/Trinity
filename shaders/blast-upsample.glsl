// The fields found by blast-fields, at the resolution of the main solver. Both grids cover the same domain, so the texture coordinates are the same

uniform sampler3D blast_velocity_sampler;
uniform sampler3D blast_scalars_sampler;

void kernel(in ivec3 X, out vec4 V_out, out vec4 T_out)
{
    const vec2 e = vec2(0.5, 0.0);
    vec3 n = 1.0/vec3(uN);
    vec3 x = vec3(X) + 0.5;
    V_out = textureLod(blast_velocity_sampler, x*n, 0.0);
    V_out.xyz = vec3(textureLod(blast_velocity_sampler, (x - e.xyy)*n, 0.0).x, textureLod(blast_velocity_sampler, (x - e.yxy)*n, 0.0).y, textureLod(blast_velocity_sampler, (x - e.yyx)*n, 0.0).z);
    V_out.xyz *= vec3(greaterThan(X + uOpenLo, ivec3(0))); // no flow through walls
    T_out = textureLod(blast_scalars_sampler, x*n, 0.0);
    V_out = toHalf(V_out);
    T_out = toHalf(T_out);
}
