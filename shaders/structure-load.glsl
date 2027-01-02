// How hard the gas presses on the buildings of a city. Shared by the kernels which find out where something could happen, and what does

uniform sampler3D V_sampler;      // velocity of the gas
uniform floatSampler3D U0_sampler;     // state of the gas during the blast
uniform floatSampler3D U1_sampler;
uniform ivec3 uBlastN;            // size of the grid which that is stored on
uniform bool  uBlasting;
uniform float uPeak;              // the peak of the shock wave, relative to what the grid can resolve
uniform vec3  uShock;             // beyond the domain of the gas: where the shock wave starts and ends this step, and its pressure
uniform vec3  uFlash;             // position of the center of the fireball
uniform vec2  uFlashEnergy;       // thermal energy which it radiated, as joules over 4 pi, during this step, and during the last few (see structure-busy.glsl)

// Position relative to the center of the floor, in meters
vec3 groundPosition(in ivec3 X) { return (vec3(X) + 0.5 - vec3(0.5, 0.0, 0.5)*vec3(uStructureN))*uStructureH; }

// Position within the domain of the gas, in voxel units
vec3 gasPosition(in ivec3 X) { return inVoxels(groundPosition(X)/uDL); }

bool inGas(in vec3 x) { return all(greaterThan(x, vec3(0.0))) && all(lessThan(x, vec3(uN))); }

// The pressure on the building at some point, and for how long it has been acting
float pressureAt(in ivec3 X, in vec3 x, out float acting)
{
    acting = uDt;
    float distance = length(groundPosition(X).xz);
    if (distance > uShock.x && distance <= uShock.y)
    {
        acting = max(uDt, 0.5);
        return uShock.z;
    }
    if (!inGas(x)) return 0.0;
    vec3 v = sampleVelocity(V_sampler, x);
    if (!uBlasting) return 0.6*dot(v, v);
    vec4 a, b;
    ivec3 G = clamp(ivec3(x*vec3(uBlastN)/vec3(uN)), ivec3(0), uBlastN - 1);
    toPrimitive(fetchFloat(U0_sampler, G), fetchFloat(U1_sampler, G), a, b);
    return uPeak*(abs(b.x - airPressure(heightAt(x.y))) + 0.5*a.x*dot(v, v));
}

// Energy of the flash which falls on each square meter of a surface facing it, per unit of uFlashEnergy
float exposureAt(in vec3 X)
{
    vec3 ray = uFlash - X - 0.5;
    return 1.0/(dot(ray, ray)*uStructureH*uStructureH);
}

const float LEAST_LOAD = 1.0e3;      // pressures below this do nothing, in Pascals
const float LEAST_EXPOSURE = 1.0e4;  // neither does less energy than this
