
// The scene used for volumes opened from VDB files (see VolumeIO.importScene)

(function() {

const common = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Smoke and fire from a file. T.r is the temperature (in the units of the file), and T.g the density of the smoke
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform float density_scale;      // {"name":"density_scale",     "min":0.0,  "max":100.0,  "step":0.001, "default":1.0}
uniform vec3  smoke_color;        // {"name":"smoke_color",       "default":[0.95, 0.95, 0.95]}
uniform float glow;               // {"name":"glow",              "min":0.0,  "max":10.0,   "step":0.01,  "default":1.0}
uniform float temperature_scale;  // {"name":"temperature_scale", "min":0.0,  "max":5000.0, "step":0.001, "default":1.0}
uniform float buoyancy;           // {"name":"buoyancy",          "min":0.0,  "max":2.0,    "step":0.01,  "default":0.25}
uniform float cooling;            // {"name":"cooling",           "min":0.0,  "max":4.0,    "step":0.01,  "default":0.4}
uniform float fading;             // {"name":"fading",            "min":0.0,  "max":1.0,    "step":0.01,  "default":0.02}

void init() {}
`;

const initial = `
void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(0.0); // (then the contents of the file are added)
    T = vec4(0.0);
}
`;

const inject = `
void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo
{
    T.r *= exp(-cooling*timestep);
    T.g *= exp(-fading*timestep);
}
`;

const influence = `
vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density at current voxel
{
    float heat = T.r*temperature_scale/1500.0 + min(1.0, 0.1*density_scale*T.g*L.y);
    return vec3(0.0, buoyancy*L.y*heat, 0.0);
}
`;

const collide = `
float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    return 1.0e6;
}
`;

const render = `
// Radiance of a black body relative to that at 2000 K, from Planck's law
vec3 blackbody(in float kelvin)
{
    // h c/(k lambda), for wavelengths of 669, 550 and 425 nm (which give the best match to the color on a screen)
    const vec3 x = vec3(21500.0, 26160.0, 33820.0);
    return (exp(x.r/2000.0) - 1.0)*pow(x/x.r, vec3(3.0))/(exp(min(x/max(1.0, kelvin), vec3(80.0))) - 1.0);
}

vec3 temperatureToEmission(in vec4 T)
{
    float kelvin = T.r*temperature_scale;
    return 40.0*glow*blackbody(kelvin)/uL.y;
}

// Specify the medium density (extinction) and albedo in terms of the advected fields (optional function)
void mediumFromFields(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T,
                      inout vec3 medium, inout vec3 mediumAlbedo)
{
    medium = vec3(density_scale*max(0.0, T.g));
    mediumAlbedo = smoke_color;
}

void mediumRemap(inout vec3 medium, inout vec3 mediumAlbedo) {}

// Specify phase function of medium
float phaseFunction(float mu,         // cosine of angle between incident and scattered ray
                    float anisotropy) // anisotropy coefficient
{
    const float pi = 3.141592653589793;
    float g = anisotropy;
    return (1.0/(4.0*pi))*(1.0 - g*g)/pow(1.0 + g*g - 2.0*g*mu, 1.5);
}
`;

Presets.add('Imported volume', {
    hidden: true,
    solver: {
        Nx: 64, Ny: 64, Nz: 64, voxel_size: 1.0,
        timestep: 1.0/24.0, max_timesteps: 1000000,
        detail: 4, turbulence: 0.3, vorticity_scale: 0.0, pressure_cycles: 2,
        use_medium: false, ambient_inflow: true,
        channels: ['temperature', 'density_raw', null, null]
    },
    renderer: {
        extinctionScale: 0.0, emissionScale: 0.0, anisotropy: 0.3,
        sky: 'atmosphere', skyColor: [1.0, 1.0, 1.0], sunColor: [1.0, 1.0, 1.0], sunPower: 0.0,
        sunLatitude: 35.0, sunLongitude: 130.0, turbidity: 6.0,
        tonemapper: 'filmic', auto_exposure: true, exposure: 0.0, highlights: 0.5, bloom: 0.03, show_bounds: false
    },
    parameters: {},
    camera: { pos: [1.0, 1.0, 1.0], tar: [0.0, 0.0, 0.0] },
    programs: { common, initial, inject, influence, collide, render }
});

})();
