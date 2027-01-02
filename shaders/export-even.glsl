// What is saved in scenes where the size of the voxels varies (see grid.glsl), but which has to consist of voxels of the same size: either the velocity, or the
// optical depth per meter and the temperature (in the same form as it is stored in the textures)

uniform float uEvenVoxel; // size of the voxels to save
uniform sampler3D V_sampler;

void kernel(in ivec3 X, out vec4 fields_out)
{
    vec3 x = inVoxels(((vec3(X) + 0.5)*uEvenVoxel - GRID_CENTER*uL)/uDL);
    fields_out = vec4(0.0);
    if (any(lessThan(x, vec3(0.0))) || any(greaterThan(x, vec3(uN)))) return;
#ifdef EXPORT_VELOCITY
    fields_out = vec4(sampleVelocity(V_sampler, x), 0.0);
#else
    vec3 extinction, scattering, emission;
    evaluateMedium(x/vec3(uN), extinction, scattering, emission);
    fields_out = vec4(dot(extinction, vec3(1.0/3.0)), fineFields(x/vec3(uN)).x, 0.0, 0.0);
#endif
}
