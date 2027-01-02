// Tabulate the optical properties of the gas on the light grid. The mip chains of these textures then give
// the average properties over larger regions, for use in the lighting calculations (see also render-opacity.glsl).

uniform ivec3 uLightN;

void kernel(in ivec3 X, out vec4 extinction_out, out vec4 scattering_out)
{
    vec3 uvw = (vec3(X) + 0.5)/vec3(uLightN);
    vec3 extinction, scattering, emission;
    evaluateCoarse(uvw, extinction, scattering, emission);

    // The last channel is only zero where there is nothing to see, which lets rays skip over empty space
    float visible = uDL*sizeAt(uvw)*(dot(extinction, vec3(1.0)) + dot(emission, vec3(1.0))/(1.0e-6 + dot(uSunLight + uSkyColor, vec3(1.0))));
    extinction_out = vec4(extinction, min(visible, 1.0e3));
    scattering_out = vec4(scattering, dot(extinction, vec3(1.0/3.0)));
}
