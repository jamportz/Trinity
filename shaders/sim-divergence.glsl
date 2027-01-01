// Right hand side of the pressure equation: the excess of outflow from each voxel over any expansion of the fluid in it

uniform sampler3D V_sampler;
uniform sampler3D aperture_sampler;
uniform sampler3D T_sampler;
uniform float uExpansion;
#ifdef SI_UNITS
uniform sampler3D heating_sampler;
uniform float uHeating;
#endif

void kernel(in ivec3 X, out vec4 div_out)
{
    // The outermost layer of voxels on open sides represents the outside, where the pressure is fixed
    if (any(lessThan(X, uOpenLo)) || any(greaterThanEqual(X, uN - uOpenHi)))
    {
        div_out = vec4(0.0);
        return;
    }

    vec4 aLo = texelFetch(aperture_sampler, X, 0);
    vec3 flowLo = aLo.xyz*texelFetch(V_sampler, X, 0).xyz*vec3(notEqual(X, ivec3(0)));
    vec3 flowHi = vec3(0.0);
    const ivec2 e = ivec2(1, 0);
    if (X.x < uN.x-1) flowHi.x = texelFetch(aperture_sampler, X + e.xyy, 0).x * texelFetch(V_sampler, X + e.xyy, 0).x;
    if (X.y < uN.y-1) flowHi.y = texelFetch(aperture_sampler, X + e.yxy, 0).y * texelFetch(V_sampler, X + e.yxy, 0).y;
    if (X.z < uN.z-1) flowHi.z = texelFetch(aperture_sampler, X + e.yyx, 0).z * texelFetch(V_sampler, X + e.yyx, 0).z;
#ifdef SI_UNITS
    // (see sim-coefficients.glsl)
    float compression = airCompression((float(X.y) + 0.5)*uDL);
    flowLo *= vec3(compression, airCompression(float(X.y)*uDL), compression);
    flowHi *= vec3(compression, airCompression((float(X.y) + 1.0)*uDL), compression);
#endif
    float div = dot(flowHi - flowLo, vec3(1.0));

    if (aLo.w > 0.0)
    {
        vec3 x = vec3(X) + 0.5;
        vec4 T = unpackFields(textureLod(T_sampler, x/vec3(uN), 0.0), x.y*uDL);
        float expansion = uExpansion*T.x;
#ifdef HAS_EXPANSION
        expansion += expansionRate(x*uDL, uTime, uL, uDL, T);
#endif
#ifdef SI_UNITS
        expansion = compression*(expansion + uHeating*texelFetch(heating_sampler, X, 0).x);
#endif
        div -= uDL*expansion;
    }
    div_out = vec4(div);
}
