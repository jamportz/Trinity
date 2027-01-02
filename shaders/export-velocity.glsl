// Velocity at the center of each voxel

uniform sampler3D V_sampler;

void kernel(in ivec3 X, out vec4 V_out)
{
    V_out = vec4(sampleVelocity(V_sampler, vec3(X) + 0.5), 0.0);
}
