// Apply the user's "inject" program to the gas (e.g. loss of heat by radiation, and dust lifted from the ground), and buoyancy.

uniform floatSampler3D U0_sampler;
uniform floatSampler3D U1_sampler;

void kernel(in ivec3 X, out vec4 U0_out, out vec4 U1_out)
{
    vec4 a, b;
    toPrimitive(fetchFloat(U0_sampler, X), fetchFloat(U1_sampler, X), a, b);
    vec3 wsP = worldPosition(vec3(X) + 0.5);
    if (collisionSDF(wsP, uTime, uL, uDL) >= 0.0)
    {
        float ambient = airTemperature(wsP.y);
        pressure_ratio = b.x/airPressure(wsP.y);
        float temperature = b.x/(GAS_CONSTANT*a.x);
        vec3 v = a.yzw;
        vec4 T = vec4(temperature - ambient, b.yzw);
        vec3 vInflow      = vec3(0.0);
        vec4 Tinflow      = vec4(0.0);
        vec3 mediumInflow = vec3(0.0);
        vec3 mediumAlbedo = vec3(0.5);
        inject(wsP, uTime, uL, uDL, v, vInflow, T, Tinflow, mediumInflow, mediumAlbedo);
        v += uDt*vInflow;
        T += uDt*Tinflow;

        // (relative to the undisturbed air, whose weight is supported by its pressure gradient)
        v.y += uDt*uGravity*(airDensity(wsP.y)/a.x - 1.0);

        a.yzw = v;
        b.x = a.x*GAS_CONSTANT*max(0.25*ambient, T.r + ambient);
        b.yzw = max(T.gba, vec3(0.0));
    }
    toConserved(a, b, U0_out, U1_out);
}
