// For each row of voxels along z: the highest speed at which anything can travel, which limits the timestep, and the highest pressure relative
// to the undisturbed air. (This is written to a 2D image, to be read back by the CPU)

uniform floatSampler3D U0_sampler;
uniform floatSampler3D U1_sampler;
layout(location = 0) out vec4 speed_out;

void main()
{
    ivec2 ij = ivec2(gl_FragCoord.xy);
    float speed = 0.0;
    float pressure = 0.0;
    for (int k=0; k<uN.z; ++k)
    {
        vec4 a, b;
        toPrimitive(fetchFloat(U0_sampler, ivec3(ij, k)), fetchFloat(U1_sampler, ivec3(ij, k)), a, b);
        vec3 v = abs(a.yzw);
        speed = max(speed, max(v.x, max(v.y, v.z)) + sqrt(GAMMA*b.x/a.x));
        pressure = max(pressure, b.x);
    }
    speed_out = vec4(speed, pressure - airPressure((float(ij.y) + 0.5)*uDL), 0.0, 1.0);
}
