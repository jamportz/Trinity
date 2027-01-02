// Convert the state of the gas into the velocity and scalar fields, which are used for rendering,
// and by the main solver when it takes over (see blast-upsample.glsl). The last channel of the velocity is the factor by which the gas is hotter than it
// would be if it expanded (or was compressed) until its pressure was that of the undisturbed air.

uniform floatSampler3D U0_sampler;
uniform floatSampler3D U1_sampler;
uniform bool uRemoveSound;   // give the state the gas would have once its pressure relaxed to that of the air

// Velocity averaged over the surrounding voxels, which removes any ripples at the scale of the grid
vec3 smoothVelocity(in ivec3 X)
{
    vec4 sum = vec4(0.0);
    for (int k=-1; k<=1; ++k)
    for (int j=-1; j<=1; ++j)
    for (int i=-1; i<=1; ++i)
    {
        ivec3 Y = X + ivec3(i, j, k);
        if (any(lessThan(Y, ivec3(0))) || any(greaterThanEqual(Y, uN))) continue;
        sum += (2.0 - abs(float(i)))*(2.0 - abs(float(j)))*(2.0 - abs(float(k)))*fetchFloat(U0_sampler, Y);
    }
    return sum.yzw/max(sum.x, 1.0e-4);
}

void kernel(in ivec3 X, out vec4 V_out, out vec4 T_out)
{
    vec4 a, b;
    toPrimitive(fetchFloat(U0_sampler, X), fetchFloat(U1_sampler, X), a, b);
    vec3 v = uRemoveSound ? smoothVelocity(X) : a.yzw;

    float height = heightAt(float(X.y) + 0.5);
    float temperature = b.x/(GAS_CONSTANT*a.x);
    float squeezed = pow(b.x/airPressure(height), (GAMMA - 1.0)/GAMMA);
    if (uRemoveSound) { temperature /= squeezed; squeezed = 1.0; }
    V_out = toHalf(vec4(v, squeezed));
    T_out = toHalf(packFields(vec4(temperature - airTemperature(height), b.yzw), height));
}
