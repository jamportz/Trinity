#ifdef SI_UNITS
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The undisturbed atmosphere, in scenes which use SI units. It cools steadily with height up to the stratosphere, and its pressure and
// density fall by about a factor of three over each 9 km. These functions can also be used by the user's programs.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform float uAirPressure;        // at the ground
uniform float uAirTemperature;     // at the ground
uniform float uLapseRate;          // the rate at which it cools with height
uniform float uGravity;

const float GAS_CONSTANT = 287.0;  // of air, in J/(kg K)
const float HEAT_CAPACITY = 1004.5; // of air at constant pressure, in J/(kg K)
const float STRATOSPHERE = 216.65; // temperature

float airTemperature(in float height)
{
    return max(uAirTemperature - uLapseRate*height, min(uAirTemperature, STRATOSPHERE));
}

float airPressure(in float height)
{
    float top = max(0.0, uAirTemperature - STRATOSPHERE)/max(1.0e-9, uLapseRate);
    float pressure = uAirPressure*pow(airTemperature(min(height, top))/uAirTemperature, uGravity/(GAS_CONSTANT*max(1.0e-9, uLapseRate)));
    return pressure*exp(-uGravity*max(0.0, height - top)/(GAS_CONSTANT*STRATOSPHERE));
}

float airDensity(in float height)
{
    return airPressure(height)/(GAS_CONSTANT*airTemperature(height));
}

// Gas which rises (without exchanging any heat) expands as the pressure falls, by one over this factor
float airCompression(in float height)
{
    return pow(airPressure(height)/uAirPressure, 1.0/1.4);
}

// Rate at which rising gas cools as it expands, relative to the undisturbed air around it, per meter.
// The gas is hotter than the air by the given amount.
float risingCools(in float height, in float excess)
{
    float ambient = airTemperature(height);
    return uGravity/HEAT_CAPACITY*(1.0 + excess/ambient) - ((ambient > STRATOSPHERE) ? uLapseRate : 0.0);
}

// Where gases mix, it is their density which averages out, rather than their temperature (so a little cold air is enough to quench hot gas, which
// contains much less heat than the same volume of anything cooler). So instead of its temperature, what is stored for each voxel is its lightness,
// i.e. 1 - density/(density of the air at the same height). These convert the fields to and from the form which the user's programs work with.
vec4 unpackFields(in vec4 q, in float height)
{
    q.x = airTemperature(height)*q.x/max(1.0 - q.x, 0.002);
    return q;
}

vec4 packFields(in vec4 T, in float height)
{
    T.x = T.x/max(1.0, airTemperature(height) + T.x);
    return T;
}

#else
vec4 unpackFields(in vec4 q, in float height) { return q; }
vec4 packFields(in vec4 T, in float height) { return T; }
#endif
