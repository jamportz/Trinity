// Initial velocity, evaluated at the voxel faces

vec3 initialVelocity(in vec3 x)
{
    vec3 v = vec3(0.0);
    vec4 T = vec4(0.0);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
    initial_conditions(worldPosition(x), uL, uDL, v, T, medium, mediumAlbedo);
    return v;
}

void kernel(in ivec3 X, out vec4 V_out)
{
    vec3 c = vec3(X);
    V_out = vec4(initialVelocity(c + vec3(0.0, 0.5, 0.5)).x,
                 initialVelocity(c + vec3(0.5, 0.0, 0.5)).y,
                 initialVelocity(c + vec3(0.5, 0.5, 0.0)).z, 0.0);
}
