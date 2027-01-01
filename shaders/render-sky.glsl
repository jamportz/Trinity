//////////////////////////////////////////////////////////////////////////////////////////////////////
// Tabulates the radiance of a clear sky, for unit irradiance from the sun at the top of the atmosphere.
//
// This integrates single scattering by air molecules (Rayleigh), haze (Mie), and absorption by ozone, along each line of sight.
// Higher orders of scattering are approximated by repeating this with progressively weaker and more
// isotropic scattering and extinction, as in "Oz: The Great and Volumetric", Wrenninge et al. (2013).
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform float uSunElevation;
uniform float uTurbidity;    // amount of haze, relative to clear air
uniform float uHeight;       // of the camera, in meters

in vec2 vTexCoord;
layout(location = 0) out vec4 sky_out;

const float PI_ = 3.141592653589793;
const float EARTH_RADIUS      = 6.360e6;
const float ATMOSPHERE_RADIUS = 6.460e6;
const vec3 RAYLEIGH = vec3(5.802, 13.558, 33.100)*1.0e-6;
const vec3 OZONE    = vec3(0.650,  1.881,  0.085)*1.0e-6;
const float MIE_SCATTERING = 3.996e-6;
const float MIE_EXTINCTION = 4.440e-6;

// Relative densities of air, haze and ozone
vec3 densities(in float altitude)
{
    return vec3(exp(-altitude/8.0e3), uTurbidity*exp(-altitude/1.2e3), max(0.0, 1.0 - abs(altitude - 25.0e3)/15.0e3));
}

vec3 extinction(in vec3 d) { return d.x*RAYLEIGH + d.y*MIE_EXTINCTION + d.z*OZONE; }

// Distance to a sphere centered on the origin, or a negative number
float intersectSphere(in vec3 p, in vec3 dir, in float radius, in bool inside)
{
    float b = dot(p, dir);
    float c = dot(p, p) - radius*radius;
    float d = b*b - c;
    if (d < 0.0) return -1.0;
    return inside ? -b + sqrt(d) : -b - sqrt(d);
}

vec3 opticalDepth(in vec3 p, in vec3 dir)
{
    float dt = intersectSphere(p, dir, ATMOSPHERE_RADIUS, true)/20.0;
    vec3 depth = vec3(0.0);
    for (int n=0; n<20; ++n)
        depth += dt*extinction(densities(length(p + (float(n) + 0.5)*dt*dir) - EARTH_RADIUS));
    return depth;
}

void main()
{
    float azimuth = PI_*vTexCoord.x;
    float elevation = 0.5*PI_*vTexCoord.y*vTexCoord.y;
    vec3 dir = vec3(cos(elevation)*cos(azimuth), sin(elevation), cos(elevation)*sin(azimuth));
    vec3 sun = vec3(cos(uSunElevation), sin(uSunElevation), 0.0);
    float mu = dot(dir, sun);

    vec3 eye = vec3(0.0, EARTH_RADIUS + uHeight, 0.0);
    float tmax = intersectSphere(eye, dir, ATMOSPHERE_RADIUS, true);
    vec3 L = vec3(0.0);
    vec3 depth = vec3(0.0);
    const int STEPS = 40;
    float t = 0.0;
    for (int n=ZERO; n<STEPS; ++n)
    {
        float s = float(n + 1)/float(STEPS);
        float tnext = tmax*s*s;
        float dt = tnext - t;
        vec3 p = eye + (t + 0.5*dt)*dir;
        vec3 d = densities(length(p) - EARTH_RADIUS);
        vec3 sigma = extinction(d);
        vec3 pathDepth = depth + 0.5*dt*sigma;
        float ground = intersectSphere(p, sun, EARTH_RADIUS, false);
        vec3 sunDepth = (ground > 0.0) ? vec3(1.0e3) : opticalDepth(p, sun);

        float strength = 1.0;
        for (int order=0; order<4; ++order)
        {
            float g = 0.8*strength;
            float mie = (1.0 - g*g)/(4.0*PI_*pow(1.0 + g*g - 2.0*g*mu, 1.5));
            float rayleigh = mix(1.0/(4.0*PI_), 3.0*(1.0 + mu*mu)/(16.0*PI_), strength);
            L += strength*dt*(d.x*RAYLEIGH*rayleigh + d.y*MIE_SCATTERING*mie)*exp(-strength*(sunDepth + pathDepth));
            strength *= 0.5;
        }
        depth += dt*sigma;
        t = tnext;
    }
    sky_out = vec4(L, 1.0);
}
