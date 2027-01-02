// State of the gas at the start of the blast, according to the user's "initial" program

void kernel(in ivec3 X, out vec4 U0_out, out vec4 U1_out)
{
    vec3 wsP = worldPosition(vec3(X) + 0.5);
    vec3 v = vec3(0.0);
    vec4 T = vec4(0.0);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
    initial_conditions(wsP, uL, uDL, v, T, medium, mediumAlbedo);
    float pressure = airPressure(wsP.y);
    float density = airDensity(wsP.y);
    initial_blast(wsP, uL, uDL, pressure, density, v, T);
    toConserved(vec4(density, v), vec4(pressure, T.gba), U0_out, U1_out);
}
