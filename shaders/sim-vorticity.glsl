// Vorticity at voxel centers (xyz), and its magnitude (w)

uniform sampler3D V_sampler;

void kernel(in ivec3 X, out vec4 W_out)
{
    vec3 x = vec3(X) + 0.5;
    vec3 ddx = sampleVelocity(V_sampler, x + vec3(1.0, 0.0, 0.0)) - sampleVelocity(V_sampler, x - vec3(1.0, 0.0, 0.0));
    vec3 ddy = sampleVelocity(V_sampler, x + vec3(0.0, 1.0, 0.0)) - sampleVelocity(V_sampler, x - vec3(0.0, 1.0, 0.0));
    vec3 ddz = sampleVelocity(V_sampler, x + vec3(0.0, 0.0, 1.0)) - sampleVelocity(V_sampler, x - vec3(0.0, 0.0, 1.0));
    vec3 size = voxelSize(x);
    ddx /= size.x;
    ddy /= size.y;
    ddz /= size.z;
    vec3 curl = vec3(ddy.z - ddz.y, ddz.x - ddx.z, ddx.y - ddy.x) * 0.5/uDL;
    W_out = vec4(curl, length(curl));
}
