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
    vec3 wsP = worldPosition(uvw*vec3(uN));
    vec4 T = unpackFields(stored, wsP.y);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
#ifdef HAS_MEDIUM
    vec3 s = textureLod(scattering_sampler, uvw, 0.0).rgb;
    medium = textureLod(absorption_sampler, uvw, 0.0).rgb + s;
    mediumAlbedo = s/max(medium, vec3(1.0e-7));
#endif
#ifdef HAS_MEDIUM_FROM_FIELDS
    mediumFromFields(wsP, uTime, uL, uDL, T, medium, mediumAlbedo);
#endif
    mediumRemap(medium, mediumAlbedo);
    extinction = uExtinctionScale*max(medium, vec3(0.0));
    scattering = extinction*clamp(mediumAlbedo, 0.0, 1.0);
    emission = max(temperatureToEmission(T), vec3(0.0));
#ifdef HAS_EMISSION_AT
    emission += max(emissionAt(wsP, uTime, uL, uDL, T), vec3(0.0));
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

// The same as evaluateCoarse, but at the highest resolution available. Edges of the smoke can be sharper than that, which would look like stairs in a
// table with one value for each voxel. So if the last argument is more than zero, this returns the average of what is on either side of the point at
// that distance (in voxels of the coarse grid), in the direction out of the surface
void evaluateMedium(in vec3 uvw, out vec3 extinction, out vec3 scattering, out vec3 emission, in float spread)
{
#ifdef HAS_BILLOWS
    float near;
    vec3 outwards;
    vec3 shift = billows(uvw, crevice, near, outwards);
    bool twice = (near > 0.0 && spread > 0.0);
    extinction = vec3(0.0);
    scattering = vec3(0.0);
    emission = vec3(0.0);
    float here = (near > 0.0) ? fineFields(uvw).x : 0.0;
    for (int n=ZERO; n<(twice ? 2 : 1); ++n)
    {
        vec4 stored = fineFields(uvw + shift + (twice ? (n == 0) ? spread : -spread : 0.0)*outwards/vec3(uN));
        if (near > 0.0)
        {
            // What is cut is the smoke, and not its temperature. So creases which get through the cool crust of a fireball let the fire show.
            // They are also sheltered, while whatever sticks out cools faster
            stored.x = here;
        #ifdef SI_UNITS
            float cooler = mix(1.0 - uBillowContrast*near, 1.0, smoothstep(0.15, 0.6, crevice));
            stored.x = max(min(stored.x, 0.0), 1.0 - (1.0 - stored.x)/cooler);
        #endif
        }
        vec3 a, b, c;
        evaluateFields(uvw, stored, a, b, c);
        extinction += a;
        scattering += b;
        emission += c;
    }
    if (twice) { extinction *= 0.5; scattering *= 0.5; emission *= 0.5; }
#else
    evaluateFields(uvw, fineFields(uvw), extinction, scattering, emission);
#endif
}

void evaluateMedium(in vec3 uvw, out vec3 extinction, out vec3 scattering, out vec3 emission) { evaluateMedium(uvw, extinction, scattering, emission, 0.0); }
