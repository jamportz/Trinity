// The optical properties of the gas in each voxel, in the form in which they are usually stored in files

void kernel(in ivec3 X, out vec4 medium_out)
{
    vec3 extinction, scattering, emission;
    evaluateMedium((vec3(X) + 0.5)/vec3(uN*uExportScale), extinction, scattering, emission);
    float density = dot(extinction, vec3(1.0/3.0));
    medium_out = vec4(density, scattering/max(extinction, vec3(1.0e-9)));
}
