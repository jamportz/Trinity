// A firework display over a city at dusk, in SI units

(function() {

// Colors of the stars: gold, then those of the salts of strontium, copper and barium (and mixtures of them), and magnesium
const COLORS = [[1.0, 0.50, 0.14], [1.0, 0.07, 0.05], [0.75, 0.13, 1.0], [0.12, 0.28, 1.0], [0.13, 1.0, 0.25], [0.95, 0.93, 1.0]];

const common = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Fireworks, in SI units (meters, seconds, Kelvin). The paths of the stars are worked out by js/fragments.js, which fills the voxels along them.
//
// The four advected fields are:
//    T.r:  temperature, relative to the surrounding air
//    T.g:  concentration of smoke
//    T.b:  brightness of whatever is burning
//    T.a:  this times its color, as a position in the palette below
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform float wind;           // {"name":"wind", "label":"Wind (m/s)", "min":0.0, "max":15.0, "step":0.1, "default":4.0}
uniform float glare;          // {"name":"glare", "label":"Brightness of the stars", "min":0.0, "max":4.0, "step":0.01, "default":1.0}
uniform float sparks;         // {"name":"sparks", "label":"How long gold sparks last (seconds)", "min":0.1, "max":4.0, "step":0.01, "default":1.0}
uniform float stars;          // {"name":"stars", "label":"How long colors last (seconds)", "min":0.02, "max":2.0, "step":0.01, "default":0.16}
uniform float smoke_opacity;  // {"name":"smoke_opacity", "label":"Thickness of smoke", "min":0.0, "max":1.0, "step":0.001, "default":0.12}
uniform vec3 smoke_color;     // {"name":"smoke_color", "label":"Color of smoke", "default":[0.86, 0.85, 0.84]}

void init() {}

vec3 palette(in float color)
{
    const vec3 COLORS[6] = vec3[6](${COLORS.map(c => `vec3(${c.map(x => x.toFixed(2)).join(', ')})`).join(', ')});
    float x = 5.0*clamp(color, 0.0, 1.0);
    int n = min(4, int(x));
    return mix(COLORS[n], COLORS[n + 1], x - float(n));
}
`;

const initial = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The air at the start
//////////////////////////////////////////////////////////////////////////////////////////////////////

void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = wind*(0.5 + min(1.0, wsP.y/300.0))*vec3(0.8, 0.0, -0.6);
    T = vec4(0.0);
}
`;

const inject = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Everything burns out
//////////////////////////////////////////////////////////////////////////////////////////////////////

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
    if (T.b > 1.0e-5)
    {
        // Golden sparks are bits of hot charcoal, which go on glowing for longer than the colors
        float gold = smoothstep(0.12, 0.02, T.a/T.b);
        T.ba *= exp(-timestep/mix(stars, sparks, gold));
    }
    else T.ba = vec2(0.0);
    T.r *= exp(-timestep/6.0);
}
`;

const influence = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Forces, and density of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Density relative to the surrounding air (optional function)
float fluidDensity(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T, in vec3 medium)
{
    return uAirTemperature/(uAirTemperature + max(T.r, -50.0));
}

vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density at current voxel
{
    // Warm smoke rises
    return vec3(0.0, uGravity*(1.0/fluidDensity(wsP, time, L, dL, T, medium) - 1.0), 0.0);
}
`;

const collide = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    return 1.0e6; // none (apart from the buildings)
}
`;

const render = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the appearance of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

vec3 temperatureToEmission(in vec4 T)
{
    if (T.b <= 1.0e-5) return vec3(0.0);
    vec3 glow = 0.0028*glare*T.b*palette(T.a/T.b);
#ifdef LIGHT_SOURCES
    glow *= 7.0; // (when working out how much light falls on everything else, this includes that of the stars themselves, which are drawn separately)
#endif
    return glow;
}

// Specify the medium density (extinction) and albedo in terms of the advected fields (optional function)
void mediumFromFields(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T,
                      inout vec3 medium, inout vec3 mediumAlbedo)
{
    medium = vec3(smoke_opacity*max(0.0, T.g)*smoothstep(0.0, 0.02, T.g));
    mediumAlbedo = smoke_color;
}

// Optionally remap the medium density (extinction) and albedo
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

const SIZE = [160, 112, 160], VOXEL = 3.6;
const place = ([x, y, z]) => [0.5*SIZE[0]*VOXEL + x, y, 0.5*SIZE[2]*VOXEL + z];

Presets.add('Fireworks', {
    group: 'Explosions',
    description: 'A display over the East River in New York, at dusk. The smoke hangs in the air, where the shells which come later light it up.',
    solver: {
        Nx: SIZE[0], Ny: SIZE[1], Nz: SIZE[2], voxel_size: VOXEL,
        timestep: 1.0/18.0, pace: 18.0, max_timesteps: 100000, max_time: 62.0,
        detail: 4, billows: 0.8, billow_contrast: 0.0, heat_smoothing: 0.0, vorticity_scale: 0.1, pressure_cycles: 2, si_units: true,
        air_pressure: 1.013e5, air_temperature: 297.0, start_paused: true,
        solid_floor: true, use_medium: false, ambient_inflow: true,
        fragments: {
            bounces: false, seed: 4,
            display: { places: [[0.0, 0.0], [-75.0, 62.0], [75.0, -62.0]], until: 56.0, every: 1.25, heights: [215.0, 285.0], width: 0.9, smoke: 0.08, colors: COLORS },
            points: { glow: 1.3, size: 0.45, cools: 0.0, spark_glow: 0.7, spark_size: 0.45, lasts: [0.4, 2.0], speed: 2.5, keeps: 0.25, drag: 2.5, falls: 3.0, drift: [0.8, 0.0, -0.6], glitter: 0.7 }
        },
        structure: { city: 'new-york', width: 5200, voxel: 4.0, center: [-650.0, 2330.0] },
        channels: ['temperature', 'smoke', 'light', 'color']
    },
    renderer: {
        extinctionScale: 0.0, emissionScale: 0.0, anisotropy: 0.3, shadow_steps: 3,
        sky: 'atmosphere', skyColor: [0.80, 1.0, 1.35], sunColor: [1.0, 1.0, 1.0], sunPower: 0.0,
        sunLatitude: -7.5, lights: 0.55, sunLongitude: 190.0, turbidity: 3.0, clouds: 0.3, air: 0.6,
        ground: true, groundColor: [0.20, 0.20, 0.18],
        tonemapper: 'filmic', exposure: 9.5, auto_exposure: false, saturation: 1.15, contrast: 1.2, bloom: 0.10,
        show_bounds: false
    },
    parameters: {},
    camera: { pos: place([70.0, 16.0, 660.0]), tar: place([-45.0, 150.0, 0.0]), near: 0.5, far: 1.0e5, fov: 56.0 },
    programs: { common, initial, inject, influence, collide, render }
});

})();
