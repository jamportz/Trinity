// The stored fields, at the finest level of the sparse grid

uniform sampler3D pool_sampler;
uniform usampler3D table_sampler;
uniform sampler3D T_sampler;

void kernel(in ivec3 X, out vec4 fields_out)
{
    fields_out = sampleBricks(pool_sampler, table_sampler, T_sampler, (vec3(X) + 0.5)/float(uScale));
}
