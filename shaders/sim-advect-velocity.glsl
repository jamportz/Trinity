// First stage of velocity advection: semi-Lagrangian, i.e. look up the velocity where the flow came from.

uniform sampler3D V_sampler;     // velocity at the start of the step
uniform sampler3D back_sampler;  // backward displacements

void kernel(in ivec3 X, out vec4 V_out)
{
    vec3 invN = 1.0/vec3(uN);
    vec3 xu = vec3(X) + vec3(0.0, 0.5, 0.5);
    vec3 xv = vec3(X) + vec3(0.5, 0.0, 0.5);
    vec3 xw = vec3(X) + vec3(0.5, 0.5, 0.0);
    vec3 pu = xu + textureLod(back_sampler, xu*invN, 0.0).xyz;
    vec3 pv = xv + textureLod(back_sampler, xv*invN, 0.0).xyz;
    vec3 pw = xw + textureLod(back_sampler, xw*invN, 0.0).xyz;
    V_out = toHalf(vec4(textureLod(V_sampler, (pu + vec3(0.5, 0.0, 0.0))*invN, 0.0).x,
                 textureLod(V_sampler, (pv + vec3(0.0, 0.5, 0.0))*invN, 0.0).y,
                 textureLod(V_sampler, (pw + vec3(0.0, 0.0, 0.5))*invN, 0.0).z, 0.0));
}
