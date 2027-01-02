// Apply the user's sources to the velocity field

uniform sampler3D V_sampler;
uniform sampler3D T_sampler;

vec3 injected(in vec3 x)
{
    vec3 wsP = worldPosition(x);
    vec3 v = sampleVelocity(V_sampler, x);
    if (collisionSDF(wsP, uTime, uL, uDL) < 0.0) return v;
    vec4 T = unpackFields(textureLod(T_sampler, x/vec3(uN), 0.0), wsP.y);
    vec3 vInflow      = vec3(0.0);
    vec4 Tinflow      = vec4(0.0);
    vec3 mediumInflow = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.5);
    inject(wsP, uTime, uL, uDL, v, vInflow, T, Tinflow, mediumInflow, mediumAlbedo);
    return v + uDt*vInflow;
}

void kernel(in ivec3 X, out vec4 V_out)
{
    V_out = toHalf(vec4(injected(vec3(X) + vec3(0.0, 0.5, 0.5)).x,
                 injected(vec3(X) + vec3(0.5, 0.0, 0.5)).y,
                 injected(vec3(X) + vec3(0.5, 0.5, 0.0)).z, 0.0));
}
