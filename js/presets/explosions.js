
// Ordinary explosions, in SI units: meant as a starting point for making your own, to save as VDB files, videos or sprites

(function() {

const common = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// An exploding cloud of fuel, in SI units (meters, seconds, Kelvin).
//
// The four advected fields are:
//    T.r:  temperature, relative to the surrounding air
//    T.g:  concentration of soot
//    T.b:  concentration of unburnt fuel, relative to the most which the same volume of air can burn
//    T.a:  concentration of dust lifted from the ground
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Explosion
uniform float size;           // {"name":"size", "label":"Size of fuel cloud (meters)", "min":0.3, "max":5.0, "step":0.01, "default":2.1}
uniform float richness;       // {"name":"richness", "label":"Concentration of fuel", "min":0.5, "max":6.0, "step":0.01, "default":3.0}
uniform float height;         // {"name":"height", "label":"Height (meters)", "min":0.0, "max":10.0, "step":0.01, "default":1.2}
uniform float speed;          // {"name":"speed", "label":"Initial speed (m/s)", "min":0.0, "max":60.0, "step":0.1, "default":17.0}
uniform float upward;         // {"name":"upward", "label":"Thrown upwards", "min":0.0, "max":1.0, "step":0.01, "default":0.5}
uniform float jets;           // {"name":"jets", "label":"Streamers", "min":0.0, "max":1.0, "step":0.01, "default":0.6}
uniform float shape;          // {"name":"shape", "label":"Random shape", "min":0.0, "max":100.0, "step":1.0, "default":3.0}

// Burning
uniform float burn_rate;      // {"name":"burn_rate", "label":"Speed of burning", "min":0.0, "max":20.0, "step":0.01, "default":7.0}
uniform float heat;           // {"name":"heat", "label":"Heat released (K)", "min":0.0, "max":5000.0, "step":1.0, "default":2600.0}
uniform float soot;           // {"name":"soot", "label":"Soot produced", "min":0.0, "max":2.0, "step":0.01, "default":0.7}
uniform float cooling;        // {"name":"cooling", "label":"Heat lost by radiation", "min":0.0, "max":4.0, "step":0.01, "default":0.4}

// Surroundings
uniform float wind;           // {"name":"wind", "label":"Wind (m/s)", "min":0.0, "max":15.0, "step":0.1, "default":0.0}
uniform float dust_lift;      // {"name":"dust_lift", "label":"Dust lifted from ground", "min":0.0, "max":4.0, "step":0.01, "default":1.0}

// Appearance
uniform float smoke_opacity;  // {"name":"smoke_opacity", "label":"Thickness of smoke", "min":0.0, "max":30.0, "step":0.01, "default":9.0}
uniform vec3 smoke_color;     // {"name":"smoke_color", "label":"Color of smoke", "default":[0.26, 0.23, 0.21]}
uniform vec3 dust_color;      // {"name":"dust_color", "label":"Color of dust", "default":[0.62, 0.53, 0.42]}
uniform float glow;           // {"name":"glow", "label":"Brightness of fire", "min":0.0, "max":5.0, "step":0.01, "default":1.0}

const float STEFAN_BOLTZMANN = 5.67e-8;

void init() {}

// Position relative to the point on the ground below the explosion
vec3 fromCenter(in vec3 wsP, in vec3 L)
{
    return wsP - vec3(0.5*L.x, 0.0, 0.5*L.z);
}

// Fuel burns where it is hot enough, and has mixed with enough air which has not been used up already (going by the amount of soot). So it goes on
// burning for as long as it takes for air to get into the middle of the fireball. This is the rate of decrease of its concentration.
float burning(in vec4 T)
{
    float fuel = max(0.0, T.b);
    float air = clamp(1.0 - 0.28*fuel - 0.75*max(0.0, T.g)/max(0.05, soot), 0.01, 1.0);
    return burn_rate*smoothstep(300.0, 800.0, T.r)*fuel*air;
}

// Gradient noise
vec3 gradient(in ivec3 cell)
{
    // PCG3D, see "Hash Functions for GPU Rendering", Jarzynski & Olano (2020)
    uvec3 q = uvec3(cell)*1664525u + 1013904223u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    q ^= q >> 16u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    return 2.0*vec3(q >> 8u)/16777216.0 - 1.0;
}

float noise(in vec3 p)
{
    ivec3 i = ivec3(floor(p));
    vec3 f = p - vec3(i);
    vec3 u = f*f*f*(f*(f*6.0 - 15.0) + 10.0);
    return mix(mix(mix(dot(gradient(i + ivec3(0,0,0)), f - vec3(0,0,0)), dot(gradient(i + ivec3(1,0,0)), f - vec3(1,0,0)), u.x),
                   mix(dot(gradient(i + ivec3(0,1,0)), f - vec3(0,1,0)), dot(gradient(i + ivec3(1,1,0)), f - vec3(1,1,0)), u.x), u.y),
               mix(mix(dot(gradient(i + ivec3(0,0,1)), f - vec3(0,0,1)), dot(gradient(i + ivec3(1,0,1)), f - vec3(1,0,1)), u.x),
                   mix(dot(gradient(i + ivec3(0,1,1)), f - vec3(0,1,1)), dot(gradient(i + ivec3(1,1,1)), f - vec3(1,1,1)), u.x), u.y), u.z);
}

float fbm(in vec3 p)
{
    return noise(p) + 0.5*noise(2.03*p + 11.3) + 0.25*noise(4.07*p + 5.1) + 0.125*noise(8.15*p + 3.7);
}
`;

const initial = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// A cloud of fuel, which has just been ignited and is flying apart
//////////////////////////////////////////////////////////////////////////////////////////////////////

void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(wind, 0.0, 0.0);
    T = vec4(0.0);

    vec3 r = fromCenter(wsP, L) - vec3(0.0, height, 0.0);
    vec3 dir = r/max(1.0e-3, length(r));
    vec3 seed = vec3(7.1, 3.7, 5.3)*shape;
    float lumps = fbm(2.2*dir + seed);
    float R = size*(1.0 + 0.45*lumps + 0.2*fbm(r/(0.35*size) + seed));
    float inside = smoothstep(1.0, 0.8, length(r)/R);
    if (inside > 0.0)
    {
        // Some directions are thrown out faster, which become streamers
        float streamer = 1.0 + jets*4.0*max(0.0, fbm(4.0*dir - seed) - 0.1);
        vec3 out_ = dir*speed*streamer*length(r)/size;
        out_.y = abs(out_.y)*(1.0 + upward) + 0.6*upward*speed*inside;
        v += inside*out_;
        T.b = richness*inside;
        T.r = inside*(1300.0 + 900.0*fbm(r/(0.3*size) - seed));
        T.g = 0.1*inside;
    }
}
`;

const inject = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Burning, cooling and dust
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
    // Fuel turns into heat and soot
    float burnt = min(max(0.0, T.b), timestep*burning(T));
    T.b -= burnt;
    T.r += heat*burnt;
    T.g += soot*burnt;

    // The fire loses heat by radiating like a black body, mostly from its surface. So dark smoke forms a crust around the flames, until
    // turbulence tears it open. Dividing the power radiated by the heat capacity gives dT/dt = -k T^5, which can be solved exactly.
    if (T.r > 10.0)
    {
        float crust = 2.0*L.x/float(uN.x);
        float k = cooling*(4.0*openness(wsP) + 0.05)/crust*STEFAN_BOLTZMANN/(3.5*uAirPressure);
        float kelvin = T.r + uAirTemperature;
        T.r = pow(pow(kelvin, -4.0) + 4.0*k*timestep, -0.25) - uAirTemperature;
        T.r = max(T.r, 0.0);
    }

    // The blast of air along the ground lifts dust
    vec3 X = fromCenter(wsP, L);
    float layer = max(1.5*dL, 0.3);
    if (X.y < layer)
    {
        float gust = max(0.0, length(v.xz) - wind - 2.0);
        float patches = max(0.0, 1.0 + 1.1*noise(vec3(X.x, 0.0, X.z)/0.9) + 0.7*noise(vec3(X.x, 9.0, X.z)/0.35));
        Tinflow.a += dust_lift*0.9*gust*patches*smoothstep(0.49*L.x, 0.35*L.x, length(X.xz))*(0.3/layer)*max(0.0, 1.0 - T.a);
    }
}
`;

const influence = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Forces, and density of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Density relative to the surrounding air (optional function). Hot gas is light, so is easily pushed around
float fluidDensity(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T, in vec3 medium)
{
    return max(0.12, uAirTemperature/(uAirTemperature + max(T.r, 0.0)) + 0.3*max(0.0, T.a) + 0.05*max(0.0, T.b));
}

vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density at current voxel
{
    // Buoyancy, i.e. the difference between gravity and the pressure gradient which supports the surrounding air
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
    return 1.0e6; // none (the ground is the floor of the domain)
}
`;

const render = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the appearance of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Radiance of a black body relative to that of the surface of the sun, from Planck's law
vec3 blackbody(in float kelvin)
{
    // h c/(k lambda), for wavelengths of 669, 550 and 425 nm (which give the best match to the color on a screen)
    const vec3 x = vec3(21500.0, 26160.0, 33820.0);
    return (exp(x/5778.0) - 1.0)/(exp(min(x/max(1.0, kelvin), vec3(80.0))) - 1.0);
}

// Glowing soot is what makes flames visible. There is some wherever fuel is burning too
float smokeExtinction(in vec4 T)
{
    float amount = max(0.0, T.g) + 0.3*max(0.0, T.b);
    return smoke_opacity*amount*smoothstep(0.0, 0.2, amount); // (the edges are sharper than the grid can resolve)
}

vec3 temperatureToEmission(in vec4 T)
{
    // The sun covers a solid angle of 6.8e-5 steradians, so its surface is this much brighter than the light it gives us
    float kelvin = uAirTemperature + T.r;
    if (kelvin < 700.0) return vec3(0.0);
    return glow*smokeExtinction(T)*blackbody(kelvin)/6.8e-5;
}

// Specify the medium density (extinction) and albedo in terms of the advected fields (optional function)
void mediumFromFields(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T,
                      inout vec3 medium, inout vec3 mediumAlbedo)
{
    float smoke = smokeExtinction(T);
    float dust = 2.0*max(0.0, T.a);
    float total = smoke + dust;
    medium = vec3(total);
    mediumAlbedo = (smoke*smoke_color + dust*dust_color)/max(total, 1.0e-9);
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

Presets.add('Fuel explosion', {
    group: 'Explosions',
    description: 'A cloud of petrol vapor catches fire, of the sort seen in every action film',
    solver: {
        Nx: 160, Ny: 144, Nz: 160, voxel_size: 0.10, growth_time: 2.2, growth_power: 1.0,
        timestep: 1.0/60.0, pace: 30.0, max_timesteps: 100000, max_time: 9.0,
        detail: 4, billows: 1.8, billow_contrast: 0.25, heat_smoothing: 0.05, vorticity_scale: 0.1, pressure_cycles: 2, si_units: true,
        air_pressure: 1.013e5, air_temperature: 290.0, start_paused: true, start_label: 'Explode',
        solid_floor: true, use_medium: false, ambient_inflow: true,
        fragments: { count: 30, from: [0.0, 1.4, 0.0], within: 0.9, start: [0.0, 0.08], speed: [7.0, 25.0], up: 0.25, drag: 0.012, lasts: 2.6, width: 0.17, gives: [2100.0, 0.3, 1.2, 0.0],
                     points: { glow: 4.0, size: 0.16, sheds: 26, spark_glow: 2.5, spark_size: 0.4, lasts: [0.2, 1.3], speed: 2.2, keeps: 0.35, drag: 2.5, falls: 1.6,
                               more: { count: 700, within: 1.2, start: [0.0, 0.3], speed: [8.0, 40.0], up: -0.1, drag: 0.05, lasts: 1.9, width: 0.05 } } },
        channels: ['temperature', 'soot', 'fuel', 'dust']
    },
    renderer: {
        extinctionScale: 0.0, emissionScale: 0.0, anisotropy: 0.2, shadow_steps: 5,
        sky: 'atmosphere', skyColor: [1.0, 1.0, 1.0], sunColor: [1.1, 1.0, 0.88], sunPower: 0.0,
        sunLatitude: 32.0, sunLongitude: 150.0, turbidity: 5.0, clouds: 0.3,
        ground: true, mountains: true, groundColor: [0.30, 0.27, 0.23],
        tonemapper: 'filmic', exposure: 1.0, auto_exposure: true, highlights: 0.6, saturation: 1.2, contrast: 1.45, bloom: 0.05,
        show_bounds: false
    },
    parameters: {},
    camera: { pos: [8.0, 1.8, 25.0], tar: [8.0, 4.9, 8.0], near: 0.05, far: 2.0e4, fov: 36.0 },
    programs: { common, initial, inject, influence, collide, render }
});

})();
