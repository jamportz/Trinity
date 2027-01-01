//////////////////////////////////////////////////////////////////////////////////////////////////////
// Optical properties of the gas, as specified by the user's "render" program.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D T_sampler;
#ifdef HAS_BRICKS
uniform sampler3D pool_sampler;
uniform usampler3D table_sampler;
#endif
#ifdef HAS_MEDIUM
uniform sampler3D absorption_sampler;
uniform sampler3D scattering_sampler;
#endif
uniform float uExtinctionScale;
uniform float uEmissionScale;

// Evaluate the extinction, scattering and emission coefficients (per unit length), given the stored fields at a point with the given texture coordinates
void evaluateFields(in vec3 uvw, in vec4 stored, out vec3 extinction, out vec3 scattering, out vec3 emission)
{
    vec4 T = unpackFields(stored, uvw.y*uL.y);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
#ifdef HAS_MEDIUM
    vec3 s = textureLod(scattering_sampler, uvw, 0.0).rgb;
    medium = textureLod(absorption_sampler, uvw, 0.0).rgb + s;
    mediumAlbedo = s/max(medium, vec3(1.0e-7));
#endif
#ifdef HAS_MEDIUM_FROM_FIELDS
    mediumFromFields(uvw*uL, uTime, uL, uDL, T, medium, mediumAlbedo);
#endif
    mediumRemap(medium, mediumAlbedo);
    extinction = uExtinctionScale*max(medium, vec3(0.0));
    scattering = extinction*clamp(mediumAlbedo, 0.0, 1.0);
    emission = max(temperatureToEmission(T), vec3(0.0));
#ifdef HAS_EMISSION_AT
    emission += max(emissionAt(uvw*uL, uTime, uL, uDL, T), vec3(0.0));
#endif
    emission *= uEmissionScale;
}

// The same at the resolution of the flow
void evaluateCoarse(in vec3 uvw, out vec3 extinction, out vec3 scattering, out vec3 emission)
{
    evaluateFields(uvw, textureLod(T_sampler, uvw, 0.0), extinction, scattering, emission);
}

// The stored fields at the highest resolution available
vec4 fineFields(in vec3 uvw)
{
#ifdef NEARBY
    return sampleNearby(pool_sampler, table_sampler, T_sampler, uvw*vec3(uN));
#elif defined(HAS_BRICKS)
    return sampleBricks(pool_sampler, table_sampler, T_sampler, uvw*vec3(uN));
#else
    return textureLod(T_sampler, uvw, 0.0);
#endif
}

float crevice = 0.0;  // how deep the last point to be evaluated is within a crease of the surface, from zero to about one

// The same as evaluateCoarse, but at the highest resolution available
void evaluateMedium(in vec3 uvw, out vec3 extinction, out vec3 scattering, out vec3 emission)
{
#ifdef HAS_BILLOWS
    float near;
    vec3 shift = billows(uvw, crevice, near);
    vec4 stored = fineFields(uvw + shift);
    if (near > 0.0)
    {
        // What is cut is the smoke, and not its temperature. So creases which get through the cool crust of a fireball let the fire show.
        // They are also sheltered, while whatever sticks out cools faster
        stored.x = fineFields(uvw).x;
    #ifdef SI_UNITS
        float cooler = mix(1.0 - uBillowContrast*near, 1.0, smoothstep(0.15, 0.6, crevice));
        stored.x = max(min(stored.x, 0.0), 1.0 - (1.0 - stored.x)/cooler);
    #endif
    }
    evaluateFields(uvw, stored, extinction, scattering, emission);
#else
    evaluateFields(uvw, fineFields(uvw), extinction, scattering, emission);
#endif
}
