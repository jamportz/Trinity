// Initial temperature and medium, evaluated at the voxel centers

#ifdef HAS_MEDIUM
void kernel(in ivec3 X, out vec4 T_out, out vec4 absorption_out, out vec4 scattering_out)
#else
void kernel(in ivec3 X, out vec4 T_out)
#endif
{
    vec3 x = vec3(X) + 0.5;
    vec3 v = vec3(0.0);
    vec4 T = vec4(0.0);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
    vec3 wsP = worldPosition(x);
    initial_conditions(wsP, uL, uDL, v, T, medium, mediumAlbedo);
    T_out = packFields(T, wsP.y);
#ifdef HAS_MEDIUM
    vec3 scattering = medium*mediumAlbedo;
    absorption_out = vec4(medium - scattering, 0.0);
    scattering_out = vec4(scattering, 0.0);
#endif
}
