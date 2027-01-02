// First stage of advection of the refined flow: look up the detail where the flow came from (see sim-advect-velocity.glsl)

uniform sampler3D flow_sampler;         // the detail which is to be advected, at the start of the step,
uniform usampler3D flow_table_sampler;  // and where to find it
uniform sampler3D back_sampler;         // backward displacements (in the new tiles)

void kernel(in ivec3 X, out vec4 flow_out)
{
    findTile(X);
    flow_out = vec4(0.0);
    for (int axis=ZERO; axis<3; ++axis)
    {
        vec3 face = vec3(X) + 0.5 - 0.5*axisVector(axis);
        flow_out[axis] = sampleDetail(flow_sampler, flow_table_sampler, 0.5*face + sampleOwn(back_sampler, face), axis);
    }
    flow_out = toHalf(flow_out);
}
