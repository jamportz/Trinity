// First stage of velocity advection: semi-Lagrangian, i.e. look up the velocity where the flow came from.

uniform sampler3D V_sampler;     // velocity at the start of the step
uniform sampler3D back_sampler;  // backward displacements

#ifdef AMBIENT_INFLOW
// Gas which came in through an open side has the momentum of the undisturbed air, and not that of the gas which was already there. Otherwise a draft through
// one of the sides could feed on itself, until it has blown everything out of the domain
float fetchAmbient(in vec3 p, in int axis, in float v)
{
    vec3 beyond = max(-p, p - vec3(uN));
    float entered = clamp(max(beyond.x, max(beyond.y, beyond.z)), 0.0, 1.0);
    if (entered <= 0.0) return v;
    vec3 wind = vec3(0.0);
    vec4 T = vec4(0.0);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
    initial_conditions(worldPosition(p), uL, uDL, wind, T, medium, mediumAlbedo);
    return mix(v, wind[axis], entered);
}
#endif

void kernel(in ivec3 X, out vec4 V_out)
{
    vec3 invN = 1.0/vec3(uN);
    vec3 xu = vec3(X) + vec3(0.0, 0.5, 0.5);
    vec3 xv = vec3(X) + vec3(0.5, 0.0, 0.5);
    vec3 xw = vec3(X) + vec3(0.5, 0.5, 0.0);
    vec3 pu = xu + textureLod(back_sampler, xu*invN, 0.0).xyz;
    vec3 pv = xv + textureLod(back_sampler, xv*invN, 0.0).xyz;
    vec3 pw = xw + textureLod(back_sampler, xw*invN, 0.0).xyz;
    vec3 v = vec3(textureLod(V_sampler, (pu + vec3(0.5, 0.0, 0.0))*invN, 0.0).x,
                  textureLod(V_sampler, (pv + vec3(0.0, 0.5, 0.0))*invN, 0.0).y,
                  textureLod(V_sampler, (pw + vec3(0.0, 0.0, 0.5))*invN, 0.0).z);
#ifdef AMBIENT_INFLOW
    v = vec3(fetchAmbient(pu, 0, v.x), fetchAmbient(pv, 1, v.y), fetchAmbient(pw, 2, v.z));
#endif
    V_out = toHalf(vec4(v, 0.0));
}
