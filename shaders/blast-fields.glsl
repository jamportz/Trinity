// Convert the state of the gas into the velocity and scalar fields, which are used for rendering,
// and by the main solver when it takes over.

uniform sampler3D U0_sampler;
uniform sampler3D U1_sampler;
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
        sum += (2.0 - abs(float(i)))*(2.0 - abs(float(j)))*(2.0 - abs(float(k)))*texelFetch(U0_sampler, Y, 0);
    }
    return sum.yzw/max(sum.x, 1.0e-4);
}

void kernel(in ivec3 X, out vec4 V_out, out vec4 T_out)
{
    const ivec2 e = ivec2(1, 0);
    vec4 a, b;
    vec4 U0 = texelFetch(U0_sampler, X, 0);
    toPrimitive(U0, texelFetch(U1_sampler, X, 0), a, b);
    vec4 x0 = texelFetch(U0_sampler, max(X - e.xyy, 0), 0);
    vec4 y0 = texelFetch(U0_sampler, max(X - e.yxy, 0), 0);
    vec4 z0 = texelFetch(U0_sampler, max(X - e.yyx, 0), 0);
    vec3 v = 0.5*(a.yzw + vec3(x0.y/x0.x, y0.z/y0.x, z0.w/z0.x));
    if (uRemoveSound)
    {
        vec3 c = smoothVelocity(X);
        v = 0.5*(c + vec3(smoothVelocity(X - e.xyy).x, smoothVelocity(X - e.yxy).y, smoothVelocity(X - e.yyx).z));
    }
    v *= vec3(greaterThan(X + uOpenLo, ivec3(0))); // no flow through walls
    V_out = toHalf(vec4(v, 0.0));

    float height = (float(X.y) + 0.5)*uDL;
    float temperature = b.x/(GAS_CONSTANT*a.x);
    if (uRemoveSound) temperature *= pow(airPressure(height)/b.x, (GAMMA - 1.0)/GAMMA);
    T_out = toHalf(packFields(vec4(temperature - airTemperature(height), b.yzw), height));
}
