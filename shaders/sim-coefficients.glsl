//////////////////////////////////////////////////////////////////////////////////////////////////////
// Coefficients of the pressure equation, on the lower faces of each voxel:
//
//   aperture:     fraction of the face which is not covered by a collider, estimated from the SDF. Allowing this to vary
//                 continuously gives smooth colliders rather than staircases, see "A Fast Variational Framework for
//                 Accurate Solid-Fluid Coupling", Batty, Bertails & Bridson (2007).
//   coefficient:  aperture/density. Hot gas is much lighter than cold, so the same pressure gradient accelerates it more. This also includes the area
//                 of the face, divided by the distance between the voxels on either side, both relative to those of the smallest voxels.
//
// In SI units this also allows for rising gas to expand as the pressure of the atmosphere falls. What is conserved is then its volume
// times airCompression(height), and the coefficient includes further factors which keep the equation symmetric (and energy conserved):
//   "Energy Conservation and Gravity Waves in Sound-proof Treatments of Stellar Interiors", Brown, Vasil & Zweibel (2012)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D T_sampler;
#ifdef HAS_MEDIUM
uniform sampler3D absorption_sampler;
uniform sampler3D scattering_sampler;
#endif

// Distance from the nearest solid obstacle, or the ground
float solidSDF(in vec3 wsP)
{
    float distance = collisionSDF(wsP, uTime, uL, uDL);
#ifdef HAS_STRUCTURE
    distance = min(distance, 0.9*(wsP.y - groundLevel(wsP.xz - 0.5*uL.xz)));
#endif
    return distance;
}

float aperture(in vec3 x)
{
    float a = clamp(0.5 + solidSDF(worldPosition(x))/(uDL*voxelSize(x).y), 0.0, 1.0);
    return (a < 0.05) ? 0.0 : floor(a*255.0 + 0.5)/255.0; // (exactly as it will be stored)
}

float gasDensity(in vec3 x)
{
#ifdef HAS_DENSITY
    x = clamp(x, vec3(0.5), vec3(uN) - 0.5);
    vec3 wsP = worldPosition(x);
    vec4 T = unpackFields(textureLod(T_sampler, x/vec3(uN), 0.0), wsP.y);
    #ifdef HAS_MEDIUM
    vec3 medium = textureLod(absorption_sampler, x/vec3(uN), 0.0).rgb + textureLod(scattering_sampler, x/vec3(uN), 0.0).rgb;
    #else
    vec3 medium = vec3(0.0);
    #endif
    return max(1.0e-2, fluidDensity(wsP, uTime, uL, uDL, T, medium));
#else
    return 1.0;
#endif
}

float stratification(in float height)
{
#ifdef SI_UNITS
    // i.e. the square of airCompression, over the density relative to that at the ground
    return pow(airPressure(height)/uAirPressure, 3.0/7.0)*airTemperature(height)/uAirTemperature;
#else
    return 1.0;
#endif
}

void kernel(in ivec3 X, out vec4 coefficient_out, out vec4 aperture_out)
{
    vec3 c = vec3(X) + 0.5;
    vec3 a = vec3(aperture(c - vec3(0.5, 0.0, 0.0)),
                  aperture(c - vec3(0.0, 0.5, 0.0)),
                  aperture(c - vec3(0.0, 0.0, 0.5)));

    // Obstacles which reach the edge of the domain also keep out the gas beyond it (however small the gap above a thin floor)
    vec3 first = vec3(equal(X, uOpenLo))*vec3(uOpenLo);
    vec3 last = vec3(equal(X, uN - uOpenHi))*vec3(uOpenHi);
    if (dot(first + last, vec3(1.0)) > 0.0)
    {
        vec3 outside = vec3(solidSDF(worldPosition(c - vec3(1.0, 0.0, 0.0))), solidSDF(worldPosition(c - vec3(0.0, 1.0, 0.0))), solidSDF(worldPosition(c - vec3(0.0, 0.0, 1.0))));
        a *= 1.0 - first*vec3(lessThan(outside, vec3(0.0)));
        if (solidSDF(worldPosition(c)) < 0.0) a *= 1.0 - last;
    }

    float rho = gasDensity(c);
    vec3 rhoFace = 0.5*vec3(rho + gasDensity(c - vec3(1.0, 0.0, 0.0)),
                            rho + gasDensity(c - vec3(0.0, 1.0, 0.0)),
                            rho + gasDensity(c - vec3(0.0, 0.0, 1.0)));
    float s = stratification(heightAt(c.y));
    vec3 size = voxelSize(c);
    vec3 shape = size.yzx*size.zxy/voxelSize(vec3(X));
    coefficient_out = vec4(a*shape*vec3(s, stratification(heightAt(float(X.y))), s)/rhoFace, 0.0);
    aperture_out = vec4(a, solidSDF(worldPosition(c)) < 0.0 ? 0.0 : 1.0);
}
