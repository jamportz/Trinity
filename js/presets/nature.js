// Forces of nature, in SI units

(function() {

//////////////////////////////////////////////////////////////////////////////////////////////////////
// Pieces of GLSL shared by these scenes
//////////////////////////////////////////////////////////////////////////////////////////////////////

const noise = `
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

float fbm(in vec3 p) { return noise(p) + 0.5*noise(2.03*p + 11.3) + 0.25*noise(4.07*p + 5.1) + 0.125*noise(8.15*p + 3.7); }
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

const phase = `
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

// Radiance of a black body relative to that of the surface of the sun, from Planck's law
const blackbody = `
vec3 blackbody(in float kelvin)
{
    // h c/(k lambda), for wavelengths of 669, 550 and 425 nm (which give the best match to the color on a screen)
    const vec3 x = vec3(21500.0, 26160.0, 33820.0);
    return (exp(x/5778.0) - 1.0)/(exp(min(x/max(1.0, kelvin), vec3(80.0))) - 1.0);
}
`;

const arguments_ = {
    initial: `(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
`,
    inject: `(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo
`,
    forces: `(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density at current voxel
`
};

const physics = {
    max_timesteps: 100000, detail: 4, billows: 2.2, billow_contrast: 0.2, heat_smoothing: 0.05, vorticity_scale: 0.05, pressure_cycles: 2, si_units: true,
    air_pressure: 1.013e5, air_temperature: 290.0, solid_floor: true, use_medium: false, ambient_inflow: true
};

const appearance = {
    extinctionScale: 0.0, emissionScale: 0.0, anisotropy: 0.3, shadow_steps: 5,
    sky: 'atmosphere', skyColor: [1.0, 1.0, 1.0], sunColor: [1.1, 1.0, 0.88], sunPower: 0.0, sunLatitude: 24.0, sunLongitude: 205.0, turbidity: 6.0,
    ground: true, tonemapper: 'filmic', exposure: 0.6, auto_exposure: true, highlights: 0.6, saturation: 1.2, contrast: 1.2, bloom: 0.05, show_bounds: false
};

// Settings for a domain of the given size in meters, with the camera placed relative to the center of its floor
function place(size, N, camera)
{
    let center = [0.5*size[0], 0.0, 0.5*size[2]];
    return {
        solver: { Nx: N[0], Ny: N[1], Nz: N[2], voxel_size: size[0]/N[0] },
        camera: { pos: camera.pos.map((x, a) => x + center[a]), tar: camera.tar.map((x, a) => x + center[a]), near: 1.0, far: 1.0e6, fov: camera.fov || 38.0 }
    };
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
// A volcano
//////////////////////////////////////////////////////////////////////////////////////////////////////

{
    let { solver: grid, camera } = place([24000, 16500, 24000], [192, 132, 192], { pos: [-7900, 420, 8600], tar: [300, 5400, 0], fov: 58 });
    Presets.add('Vesuvius', {
        group: 'Nature',
        description: 'Ash shoots 15 km into the sky. After two minutes the column gets too heavy to stay up, and comes down as avalanches of hot ash, which race down the slopes towards the towns around the bay.',
        solver: Object.assign({}, physics, grid, {
            timestep: 0.75, max_time: 300.0, start_paused: true, start_label: 'Erupt',
            structure: { city: 'vesuvius', width: 6000, voxel: 8.0, bare: true },
            channels: ['temperature', 'ash', 'cooler ash', 'water']
        }),
        renderer: Object.assign({}, appearance, { sunLatitude: 11.0, sunLongitude: 190.0, turbidity: 3.0, air: 0.4, clouds: 0.35, exposure: 1.2, contrast: 1.3 }),
        parameters: {},
        camera: camera,
        programs: {
common: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// An explosive eruption, in SI units (meters, seconds, Kelvin).
//
// What comes out of the vent is a mixture of gas and ash, several times denser than air. But it is so hot that anything which mixes with enough air
// ends up lighter than it. So if it is thrown out fast enough, it rises for many kilometers. If not, it falls back and flows down the sides of the volcano.
//
// The four advected fields are:
//    T.r:  temperature, relative to the undisturbed air at the same height (only due to it rising and falling, see mixture() for the heat of the ash)
//    T.g:  concentration of the mixture from the vent
//    T.b:  the same for what comes out once the column is collapsing, which has cooled more
//    T.a:  water content of the air, relative to that at the ground
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Eruption
uniform float vent_speed;     // {"name":"vent_speed", "label":"Speed (m/s)", "min":20.0, "max":400.0, "step":1.0, "default":190.0}
uniform float vent_radius;    // {"name":"vent_radius", "label":"Radius of vent (m)", "min":50.0, "max":500.0, "step":1.0, "default":260.0}
uniform float collapse;       // {"name":"collapse", "label":"Column collapses after (seconds)", "min":0.0, "max":300.0, "step":1.0, "default":120.0}
uniform float wind;           // {"name":"wind", "label":"Wind (m/s)", "min":0.0, "max":40.0, "step":0.1, "default":9.0}
uniform float humidity;       // {"name":"humidity", "label":"Humidity", "min":0.0, "max":1.0, "step":0.01, "default":0.5}

// Appearance
uniform float ash_opacity;    // {"name":"ash_opacity", "label":"Thickness of ash", "min":0.0, "max":0.5, "step":0.001, "default":0.08}
uniform vec3 ash_color;       // {"name":"ash_color", "label":"Color of ash", "default":[0.86, 0.82, 0.77]}
uniform vec3 flow_color;      // {"name":"flow_color", "label":"Color of avalanches", "default":[0.95, 0.92, 0.88]}

void init() {}

// Position relative to the center of the floor
vec3 fromCenter(in vec3 wsP, in vec3 L) { return wsP - vec3(0.5*L.x, 0.0, 0.5*L.z); }

// The density (relative to air) and temperature of the mixture, given the concentrations of the two kinds of ash
float mixture(in vec4 T, out float kelvin)
{
    const float DENSITY = 5.0;  // at the vent
    const float SOLID = 0.95;   // the fraction of its mass which is ash, rather than gas
    float hot = clamp(T.g, 0.0, 1.0);
    float cooler = clamp(T.b, 0.0, 1.0 - hot);
    float mass = DENSITY*(hot + cooler) + 1.0 - hot - cooler;
    hot *= DENSITY/mass;
    cooler *= DENSITY/mass;
    kelvin = uAirTemperature + 850.0*hot + 330.0*cooler;
    return uAirTemperature/(kelvin*(1.0 - SOLID*(hot + cooler)));
}
${noise}`,

initial: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The undisturbed atmosphere
//////////////////////////////////////////////////////////////////////////////////////////////////////

void initial_conditions${arguments_.initial}{
    v = vec3(wind*smoothstep(0.0, 9000.0, wsP.y), 0.0, 0.35*wind*smoothstep(0.0, 9000.0, wsP.y));
    T = vec4(0.0, 0.0, 0.0, exp(-wsP.y/2300.0));
}
`,

inject: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The vent
//////////////////////////////////////////////////////////////////////////////////////////////////////

void inject${arguments_.inject}{
    vec3 X = fromCenter(wsP, L);
    float base = groundLevel(vec2(0.0));
    float collapsing = smoothstep(collapse - 5.0, collapse + 10.0, time);
    float radius = max(vent_radius*(1.0 + 1.4*collapsing), 1.3*dL);
    float r = length(X.xz);
    if (r < radius && X.y > base - dL && X.y < base + max(260.0, 1.6*dL))
    {
        // It comes in bursts
        float strength = smoothstep(radius, 0.65*radius, r)*smoothstep(0.0, 6.0, time);
        float burst = 1.0 + 0.9*noise(vec3(X.x/radius, 0.22*time, X.z/radius)) + 0.6*noise(vec3(3.7, 0.09*time, 1.3));
        vec3 sideways = 0.25*vec3(noise(vec3(1.3, 0.15*time, 4.1)), 0.0, noise(vec3(8.3, 0.15*time, 2.1)));
        v = mix(v, vent_speed*(1.0 - 0.58*collapsing)*burst*(vec3(0.0, 1.0, 0.0) + sideways), strength);
        T.g = mix(T.g, clamp(burst, 0.5, 1.0)*(1.0 - collapsing), strength);
        T.b = mix(T.b, clamp(burst, 0.5, 1.0)*collapsing, strength);
    }

    // (the finest ash eventually settles)
    T.gb *= exp(-timestep/2000.0);
}
`,

influence: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Forces, and density of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Density relative to the undisturbed air at the same height (optional function).
float fluidDensity(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T, in vec3 medium)
{
    float ambient = airTemperature(wsP.y);
    float kelvin;
    return max(0.1, mixture(T, kelvin)*ambient/(ambient + clamp(T.r, -50.0, 200.0)));
}

vec3 externalForces${arguments_.forces}{
    // Buoyancy, i.e. the difference between gravity and the pressure gradient which supports the undisturbed air
    return vec3(0.0, uGravity*(1.0/fluidDensity(wsP, time, L, dL, T, medium) - 1.0), 0.0);
}
`,

collide: collide,

render: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the appearance of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////
${blackbody}
// Even a little ash makes a cloud opaque
float ashExtinction(in float concentration) { return ash_opacity*max(0.0, concentration)/(abs(concentration) + 0.02)*smoothstep(0.001, 0.010, concentration); }

vec3 temperatureToEmission(in vec4 T)
{
    // The sun covers a solid angle of 6.8e-5 steradians, so its surface is this much brighter than the light it gives us
    float kelvin;
    mixture(T, kelvin);
    if (kelvin < 700.0) return vec3(0.0);
    return ashExtinction(T.g + T.b)*blackbody(kelvin)/6.8e-5;
}

// Specify the medium density (extinction) and albedo in terms of the advected fields (optional function)
void mediumFromFields(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T,
                      inout vec3 medium, inout vec3 mediumAlbedo)
{
    float ash = ashExtinction(T.g + T.b);
    vec3 color = mix(ash_color, flow_color, clamp(T.b/max(1.0e-4, T.g + T.b), 0.0, 1.0));

    // Water condenses where the air is cooled below its dew point, by rising
    float celsius = clamp(airTemperature(wsP.y) + T.r - 273.15, -80.0, 200.0);
    float ground = uAirTemperature - 273.15;
    float saturation = exp(17.27*celsius/(celsius + 237.3) - 17.27*ground/(ground + 237.3) + wsP.y/8000.0);
    float water = 0.3*max(0.0, humidity*T.a - saturation);

    medium = vec3(ash + water);
    mediumAlbedo = (ash*color + water*vec3(0.99))/max(ash + water, 1.0e-9);
}
${phase}`
        }
    });
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
// A thunderstorm
//////////////////////////////////////////////////////////////////////////////////////////////////////

{
    let { solver: grid, camera } = place([36000, 18000, 36000], [192, 96, 192], { pos: [-16500, 500, 20500], tar: [600, 6100, 0], fov: 45 });
    Presets.add('Thunderstorm', {
        group: 'Nature',
        description: 'A summer afternoon, speeded up 150 times. Warm, damp air rises, and the heat released as its water condenses drives it up to the edge of the stratosphere, where it spreads out into an anvil.',
        solver: Object.assign({}, physics, grid, {
            timestep: 4.0, max_time: 3600.0, start_paused: true, air_temperature: 302.0, lapse_rate: 0.0066, billows: 1.6, billow_contrast: 0.0, heat_smoothing: 0.0,
            channels: ['temperature', null, null, 'water']
        }),
        renderer: Object.assign({}, appearance, { sunLatitude: 15.0, sunLongitude: 180.0, turbidity: 2.0, air: 0.4, clouds: 0.25, exposure: 1.6, contrast: 1.45, anisotropy: 0.4, groundColor: [0.17, 0.19, 0.09] }),
        parameters: {},
        camera: camera,
        programs: {
common: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// A thunderstorm, in SI units (meters, seconds, Kelvin).
//
// As air rises the pressure falls, so it expands and cools, until some of its water condenses. That releases enough heat to keep it warmer than its
// surroundings, so it goes on rising. The fields are:
//    T.r:  temperature relative to the undisturbed air at the same height, before counting the heat released by condensation
//    T.a:  water (both vapor and cloud), relative to that in the air at the ground
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Weather
uniform float moisture;       // {"name":"moisture", "label":"Water in the air (g/kg)", "min":0.0, "max":25.0, "step":0.1, "default":14.5}
uniform float warmth;         // {"name":"warmth", "label":"Warmth of the ground (K)", "min":0.0, "max":10.0, "step":0.1, "default":4.0}
uniform float warm_size;      // {"name":"warm_size", "label":"Size of the warm ground (m)", "min":500.0, "max":10000.0, "step":1.0, "default":3600.0}
uniform float shear;          // {"name":"shear", "label":"Wind at 10 km (m/s)", "min":0.0, "max":60.0, "step":0.1, "default":17.0}
uniform float lightning;      // {"name":"lightning", "label":"Lightning", "min":0.0, "max":5.0, "step":0.01, "default":1.0}

const float LATENT_HEAT = 2490.0; // released by condensing water, relative to the heat capacity of air (so in Kelvin)

void init() {}

// Position relative to the center of the floor
vec3 fromCenter(in vec3 wsP, in vec3 L) { return wsP - vec3(0.5*L.x, 0.0, 0.5*L.z); }

// The most water vapor which air can hold, relative to its mass
float saturation(in float kelvin, in float pressure)
{
    float celsius = max(-85.0, kelvin - 273.15);
    float vapor = 611.2*exp(17.67*celsius/(celsius + 243.5));
    return 0.622*vapor/max(pressure - 0.378*vapor, 1.0);
}

// The undisturbed air gets drier with height
float undisturbedWater(in float height) { return exp(-height/2500.0); }

// How much water has condensed into cloud, relative to the mass of the air. Since this warms the air, which can then hold more vapor, the answer
// has to be found in a few steps
float cloudWater(in vec4 T, in float height)
{
    float water = 0.001*moisture*max(0.0, T.a);
    float pressure = airPressure(height);
    float kelvin = airTemperature(height) + T.r;
    float cloud = 0.0;
    for (int n=0; n<3; ++n)
    {
        float k = kelvin + LATENT_HEAT*cloud;
        float s = saturation(k, pressure);
        float slope = s*17.67*243.5/pow(max(158.0, k - 273.15 + 243.5), 2.0);
        cloud = max(0.0, cloud + (water - cloud - s)/(1.0 + LATENT_HEAT*slope));
    }
    return cloud;
}
${noise}`,

initial: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The undisturbed atmosphere
//////////////////////////////////////////////////////////////////////////////////////////////////////

void initial_conditions${arguments_.initial}{
    // (seen from a point moving along with the storm)
    v = vec3(shear*(min(wsP.y, 13000.0)/10000.0 - 0.45), 0.0, 0.0);
    T = vec4(0.0, 0.0, 0.0, undisturbedWater(wsP.y));
}
`,

inject: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The ground warms the air above it
//////////////////////////////////////////////////////////////////////////////////////////////////////

void inject${arguments_.inject}{
    vec3 X = fromCenter(wsP, L);
    float depth = max(1300.0, 2.0*dL);
    if (X.y < depth)
    {
        // (in patches, which come and go)
        float r = length(X.xz*vec2(1.0, 1.25));
        float patchy = 0.75 + 1.5*noise(vec3(X.xz/2300.0, time/900.0).xzy + 3.1) + 0.9*noise(vec3(X.xz/900.0, time/500.0).xzy);
        float warm = clamp(patchy, 0.0, 1.5)*smoothstep(warm_size, 0.3*warm_size, r)*smoothstep(3000.0, 1800.0, time);
        float rate = 1.0 - exp(-timestep/60.0);
        T.r += (warmth*warm - T.r)*rate*step(0.05, warm);
        T.a += (1.0 + 0.12*min(warm, 1.0) - T.a)*rate*step(0.05, warm);
    }
}
`,

influence: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Forces, and density of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Density relative to the undisturbed air at the same height (optional function). Vapor makes air lighter, while cloud weighs it down
float fluidDensity(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T, in vec3 medium)
{
    float ambient = airTemperature(wsP.y)*(1.0 + 0.608*0.001*moisture*undisturbedWater(wsP.y));
    float cloud = cloudWater(T, wsP.y);
    float vapor = 0.001*moisture*max(0.0, T.a) - cloud;
    return ambient/((airTemperature(wsP.y) + T.r + LATENT_HEAT*cloud)*(1.0 + 0.608*vapor - cloud));
}

vec3 externalForces${arguments_.forces}{
    // Buoyancy, i.e. the difference between gravity and the pressure gradient which supports the undisturbed air
    return vec3(0.0, uGravity*(1.0/fluidDensity(wsP, time, L, dL, T, medium) - 1.0), 0.0);
}
`,

collide: collide,

render: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the appearance of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

vec3 temperatureToEmission(in vec4 T) { return vec3(0.0); }

// Any other light given out at a point (optional function): here, lightning inside the cloud
vec3 emissionAt(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T)
{
    if (lightning <= 0.0 || time < 900.0) return vec3(0.0);
    float flash = floor(time/15.0);
    vec3 r = gradient(ivec3(int(flash), 17, 5)), q = gradient(ivec3(int(flash), 3, 29));
    if (r.x > -0.15 || fract(time/15.0) > 0.5) return vec3(0.0);

    // A crooked path, most of which is hidden by the cloud
    vec3 X = fromCenter(wsP, L);
    vec3 a = vec3(2600.0*r.y + 1200.0, 4300.0 + 1500.0*r.z, 2600.0*q.x);
    vec3 b = a + vec3(2400.0*q.y, -1900.0 + 1500.0*q.z, 2200.0*r.z);
    float h = clamp(dot(X - a, b - a)/dot(b - a, b - a), 0.0, 1.0);
    float width = max(1.4*dL, 220.0);
    float d = length(X - a - h*(b - a) - 0.6*width*vec3(noise(vec3(7.0*h, flash, 1.0)), noise(vec3(7.0*h, flash, 2.0)), noise(vec3(7.0*h, flash, 3.0))))/width;
    return lightning*vec3(0.75, 0.85, 1.2)*0.02*exp(-3.0*d*d)*(0.6 + q.y*q.y)*smoothstep(0.0, 0.001, cloudWater(T, wsP.y));
}

// Specify the medium density (extinction) and albedo in terms of the advected fields (optional function)
void mediumFromFields(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T,
                      inout vec3 medium, inout vec3 mediumAlbedo)
{
    // Droplets have a radius of about 10 microns, and the ice crystals higher up are a few times larger
    float grams = 1000.0*cloudWater(T, wsP.y)*airDensity(wsP.y);
    float ice = smoothstep(260.0, 235.0, airTemperature(wsP.y));
    medium = vec3(min(0.15*grams*mix(1.0, 0.35, ice), 0.1)*smoothstep(0.0, 0.05, grams));
    mediumAlbedo = vec3(0.9985, 0.9990, 0.9995);
}
${phase}`
        }
    });
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
// A sandstorm
//////////////////////////////////////////////////////////////////////////////////////////////////////

{
    let { solver: grid, camera } = place([6600, 2200, 6600], [192, 64, 192], { pos: [-2050, 360, -2350], tar: [250, 470, 100], fov: 44 });
    Presets.add('Sandstorm', {
        group: 'Nature',
        description: 'A wall of dust a kilometer high rolls in from the desert and swallows Dubai. These happen when the cold air from a thunderstorm spreads out along the ground.',
        solver: Object.assign({}, physics, grid, {
            timestep: 1.0, max_time: 420.0, air_temperature: 312.0, billow_size: 6.0, start_paused: true,
            structure: { city: 'dubai', width: 6000, voxel: 5.0 },
            channels: ['temperature', null, null, 'dust']
        }),
        renderer: Object.assign({}, appearance, { sunLatitude: 27.0, sunLongitude: 255.0, turbidity: 7.0, clouds: 0.15, exposure: 1.0, contrast: 1.3, saturation: 1.25, groundColor: [0.45, 0.36, 0.25] }),
        parameters: {},
        camera: camera,
        programs: {
common: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// A sandstorm, in SI units (meters, seconds, Kelvin).
//
// Air cooled by rain is heavier than its surroundings, so spreads out along the ground, and lifts dust. The fields are:
//    T.r:  temperature relative to the surrounding air
//    T.a:  concentration of dust
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform float storm_depth;    // {"name":"storm_depth", "label":"Height of the storm (m)", "min":100.0, "max":2000.0, "step":1.0, "default":1000.0}
uniform float storm_cold;     // {"name":"storm_cold", "label":"How much colder it is (K)", "min":0.0, "max":30.0, "step":0.1, "default":13.0}
uniform float storm_speed;    // {"name":"storm_speed", "label":"Speed of the wind (m/s)", "min":0.0, "max":50.0, "step":0.1, "default":19.0}
uniform float storm_distance; // {"name":"storm_distance", "label":"Distance at the start (m)", "min":-2000.0, "max":3000.0, "step":1.0, "default":1700.0}
uniform float dust_opacity;   // {"name":"dust_opacity", "label":"Thickness of dust", "min":0.0, "max":0.2, "step":0.001, "default":0.03}
uniform vec3 dust_color;      // {"name":"dust_color", "label":"Color of dust", "default":[0.965, 0.875, 0.70]}

const vec3 TOWARDS = vec3(-0.64, 0.0, -0.768); // the direction in which it is going: northwest, from the desert towards the sea

void init() {}

// Position relative to the center of the floor
vec3 fromCenter(in vec3 wsP, in vec3 L) { return wsP - vec3(0.5*L.x, 0.0, 0.5*L.z); }
${noise}`,

initial: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The storm at the start, and whatever comes in through the sides of the domain later
//////////////////////////////////////////////////////////////////////////////////////////////////////

void initial_conditions${arguments_.initial}{
    vec3 X = fromCenter(wsP, L);
    vec3 across = vec3(-TOWARDS.z, 0.0, TOWARDS.x);
    float front = storm_distance + 260.0*fbm(vec3(dot(X, across)/900.0, 0.0, 1.7));
    float behind = -dot(X, TOWARDS) - front;
    float height = storm_depth*(1.0 + 0.45*fbm(X/700.0))*smoothstep(-0.25, 0.5, behind/storm_depth + 0.25);
    float inside = smoothstep(0.0, -120.0, X.y - height)*smoothstep(-60.0, 60.0, behind);
    v = storm_speed*inside*TOWARDS;
    T = vec4(-storm_cold*inside, 0.0, 0.0, inside*(0.75 + 0.5*exp(-X.y/300.0)));
}
`,

inject: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Strong gusts along the ground lift more dust
//////////////////////////////////////////////////////////////////////////////////////////////////////

void inject${arguments_.inject}{
    vec3 X = fromCenter(wsP, L);

    // Buildings slow down the wind
    vec4 city = sampleStructure(X);
    v /= 1.0 + 0.02*city.r*length(v)*timestep;

    float layer = max(1.5*dL, 30.0);
    float height = X.y - groundLevel(X.xz);
    if (height > 0.0 && height < layer)
        Tinflow.a += 0.006*max(0.0, length(v.xz) - 9.0)*(30.0/layer)*max(0.0, 1.5 - T.a)*(1.0 + 0.8*noise(vec3(X.x, 0.0, X.z)/90.0));
}
`,

influence: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Forces, and density of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Density relative to the surrounding air (optional function)
float fluidDensity(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T, in vec3 medium)
{
    float ambient = airTemperature(wsP.y);
    return ambient/(ambient + clamp(T.r, -60.0, 60.0)) + 0.004*max(0.0, T.a);
}

vec3 externalForces${arguments_.forces}{
    return vec3(0.0, uGravity*(1.0/fluidDensity(wsP, time, L, dL, T, medium) - 1.0), 0.0);
}
`,

collide: collide,

render: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the appearance of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

vec3 temperatureToEmission(in vec4 T) { return vec3(0.0); }

// Specify the medium density (extinction) and albedo in terms of the advected fields (optional function)
void mediumFromFields(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T,
                      inout vec3 medium, inout vec3 mediumAlbedo)
{
    medium = vec3(dust_opacity*max(0.0, T.a)*smoothstep(0.02, 0.35, T.a));
    mediumAlbedo = dust_color;
}
${phase}`
        }
    });
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
// An avalanche
//////////////////////////////////////////////////////////////////////////////////////////////////////

{
    let { solver: grid, camera } = place([1728, 960, 2592], [144, 80, 216], { pos: [-640, 165, 1830], tar: [40, 330, -250], fov: 40 });
    Presets.add('Avalanche', {
        group: 'Nature',
        description: 'A slab of snow comes loose near the top of a mountain. It turns into a cloud of powder, which is heavier than air, and picks up more on its way down.',
        solver: Object.assign({}, physics, grid, {
            timestep: 0.16, pace: 15.0, max_time: 75.0, start_paused: true, start_label: 'Release', air_temperature: 266.0, billow_size: 5.0, billows: 2.0, billow_contrast: 0.0, heat_smoothing: 0.0,
            structure: { mountain: 11, width: 2400, voxel: 5.0 },
            channels: ['temperature', null, null, 'snow']
        }),
        renderer: Object.assign({}, appearance, { sunLatitude: 31.0, sunLongitude: 158.0, turbidity: 1.3, clouds: 0.12, air: 0.8, exposure: 1.7, contrast: 1.3, saturation: 1.15, highlights: 0.6, multiple_scattering: 1.5, groundColor: [0.80, 0.82, 0.86] }),
        parameters: {},
        camera: camera,
        programs: {
common: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// An avalanche of powder snow, in SI units (meters, seconds, Kelvin).
//
// Snow which is stirred up into the air makes it several times heavier, so it pours downhill. Where it is fast enough it stirs up more, and grows. The fields are:
//    T.a:  concentration of snow in the air
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform float slab_size;      // {"name":"slab_size", "label":"Width of what comes loose (m)", "min":50.0, "max":800.0, "step":1.0, "default":440.0}
uniform float slab_depth;     // {"name":"slab_depth", "label":"How much of it (m)", "min":2.0, "max":120.0, "step":0.1, "default":65.0}
uniform float slab_distance;  // {"name":"slab_distance", "label":"How far up the slope (m)", "min":300.0, "max":1200.0, "step":1.0, "default":960.0}
uniform float snow_weight;    // {"name":"snow_weight", "label":"Weight of snow in the air", "min":0.0, "max":10.0, "step":0.01, "default":4.0}
uniform float loose_snow;     // {"name":"loose_snow", "label":"Loose snow on the slope", "min":0.0, "max":4.0, "step":0.01, "default":1.0}
uniform float settling;       // {"name":"settling", "label":"How fast it settles (1/s)", "min":0.0, "max":1.0, "step":0.001, "default":0.018}
uniform float snow_opacity;   // {"name":"snow_opacity", "label":"Thickness of snow", "min":0.0, "max":0.5, "step":0.001, "default":0.16}

void init() {}

// Position relative to the center of the floor
vec3 fromCenter(in vec3 wsP, in vec3 L) { return wsP - vec3(0.5*L.x, 0.0, 0.5*L.z); }

// Where the gully is (the same as City.gully, in js/city.js)
float gully(in float z) { return 70.0*sin(z/520.0 + 0.6); }
${noise}`,

initial: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The air is still
//////////////////////////////////////////////////////////////////////////////////////////////////////

void initial_conditions${arguments_.initial}{
    v = vec3(0.0);
    T = vec4(0.0);
}
`,

inject: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Snow comes loose, and is stirred up
//////////////////////////////////////////////////////////////////////////////////////////////////////

void inject${arguments_.inject}{
    vec3 X = fromCenter(wsP, L);
    float height = X.y - groundLevel(X.xz);
    float layer = max(1.3*dL, 12.0);

    // Trees and houses slow down the wind
    vec4 things = sampleStructure(X);
    v /= 1.0 + 0.012*things.r*length(v)*timestep;
    if (height < 0.0) return;

    // The slab breaks off along a line, and then slides away
    if (time < 5.0)
    {
        vec2 q = vec2(X.x - gully(-slab_distance), -slab_distance - X.z - 40.0*noise(vec3(X.x/90.0, 0.0, 2.0)));
        float slab = smoothstep(0.5*slab_size, 0.4*slab_size, abs(q.x))*smoothstep(20.0, -10.0, q.y)*smoothstep(-0.55*slab_size, -0.4*slab_size, q.y);
        float deep = max(layer, slab_depth);
        slab *= smoothstep(deep, 0.6*deep, height)*smoothstep(5.0, 3.0, time)*(1.0 + 0.9*fbm(X/45.0 + 0.4*time));
        Tinflow.a += 1.1*slab*slab_depth/deep*max(0.0, 2.0 - T.a);
    }

    // Strong gusts along the ground pick up more, as long as there is some left
    if (height < layer)
    {
        float gust = max(0.0, length(v) - 7.0);
        float cover = smoothstep(-20.0, 60.0, X.y - 22.0)*loose_snow*(1.0 + 1.1*noise(vec3(X.x, 0.0, X.z)/55.0));
        Tinflow.a += 0.085*gust*cover*(12.0/layer)*max(0.0, 1.0 - 0.4*T.a);
    }
    T.a *= exp(-timestep*settling*(1.0 + 4.0*smoothstep(3.0*layer, 0.0, height)*smoothstep(9.0, 2.0, length(v))*smoothstep(8.0, 20.0, time)));
}
`,

influence: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Forces, and density of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Density relative to the surrounding air (optional function)
float fluidDensity(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T, in vec3 medium)
{
    return 1.0 + snow_weight*max(0.0, T.a);
}

vec3 externalForces${arguments_.forces}{
    return vec3(0.0, uGravity*(1.0/fluidDensity(wsP, time, L, dL, T, medium) - 1.0), 0.0);
}
`,

collide: collide,

render: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the appearance of the snow, in the air and on the ground
//////////////////////////////////////////////////////////////////////////////////////////////////////

vec3 temperatureToEmission(in vec4 T) { return vec3(0.0); }

// Specify the medium density (extinction) and albedo in terms of the advected fields (optional function)
void mediumFromFields(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T,
                      inout vec3 medium, inout vec3 mediumAlbedo)
{
    medium = vec3(snow_opacity*max(0.0, T.a)*smoothstep(0.01, 0.2, T.a));
    mediumAlbedo = vec3(0.985, 0.988, 0.992);
}

// Change the color of the ground (optional function)
void groundRemap(in vec3 X, in float time, inout vec3 albedo)
{
    // Rock shows wherever it is too steep for snow to stay
    const float e = 14.0;
    float h = groundLevel(X.xz);
    vec2 slope = vec2(groundLevel(X.xz + vec2(e, 0.0)) - groundLevel(X.xz - vec2(e, 0.0)), groundLevel(X.xz + vec2(0.0, e)) - groundLevel(X.xz - vec2(0.0, e)))/(2.0*e);
    float steep = length(slope) + 0.28*noise(vec3(X.x/34.0, h/16.0, X.z/34.0)) + 0.16*noise(vec3(X.x/11.0, h/5.0, X.z/11.0));
    vec3 rock = mix(vec3(0.17, 0.155, 0.145), vec3(0.34, 0.31, 0.28), 0.5 + 0.6*noise(vec3(X.x/60.0, h/9.0, X.z/60.0)));
    vec3 snow = vec3(0.80, 0.82, 0.86)*(1.0 + 0.05*noise(X/40.0));
    albedo = mix(snow, rock, smoothstep(1.02, 1.22, steep));
}
${phase}`
        }
    });
}

})();
