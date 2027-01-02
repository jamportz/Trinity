// Smaller things to destroy, in SI units. Each is defined by a distance function in the "collide" program, so can be replaced by any other shape

(function() {

//////////////////////////////////////////////////////////////////////////////////////////////////////
// Programs shared by these scenes, apart from the parts which are filled in below
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Assemble the programs of a scene, given pieces of GLSL:
//   title:     what it is (a comment)
//   uniforms:  any settings of its own
//   defaults:  different defaults for the shared settings
//   initial:   sets v and T at the start, given the position X
//   sources:   extra sources, in the "inject" program
//   object:    the distance function, and any loads on it
//   collider:  an optional distance function for things which can't be destroyed
//   render:    the optional functions structureColor and groundRemap
function programs({ title, uniforms='', defaults={}, initial='', sources='', collider='', object, render='' })
{
    let value = (name, usual) => JSON.stringify((name in defaults) ? defaults[name] : usual);
    return {
common: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// ${title}
//
// In SI units (meters, seconds, Kelvin). The four advected fields are:
//    T.r:  temperature, relative to the surrounding air
//    T.g:  concentration of smoke
//    T.b:  concentration of unburnt fuel
//    T.a:  concentration of dust
//////////////////////////////////////////////////////////////////////////////////////////////////////
${uniforms}
// Surroundings
uniform float wind;           // {"name":"wind", "label":"Wind (m/s)", "min":0.0, "max":20.0, "step":0.1, "default":${value('wind', 1.5)}}
uniform float dust_lift;      // {"name":"dust_lift", "label":"Dust lifted from ground", "min":0.0, "max":4.0, "step":0.01, "default":${value('dust_lift', 1.0)}}
uniform float object_dust;    // {"name":"object_dust", "label":"Dust from whatever breaks", "min":0.0, "max":4.0, "step":0.01, "default":${value('object_dust', 1.0)}}
uniform float dust_weight;    // {"name":"dust_weight", "label":"Weight of dust", "min":0.0, "max":2.0, "step":0.01, "default":${value('dust_weight', 0.25)}}

// Burning
uniform float burn_rate;      // {"name":"burn_rate", "label":"Speed of burning", "min":0.0, "max":20.0, "step":0.01, "default":${value('burn_rate', 5.0)}}
uniform float heat;           // {"name":"heat", "label":"Heat released (K)", "min":0.0, "max":5000.0, "step":1.0, "default":${value('heat', 2600.0)}}
uniform float soot;           // {"name":"soot", "label":"Smoke produced", "min":0.0, "max":2.0, "step":0.01, "default":${value('soot', 0.7)}}
uniform float cooling;        // {"name":"cooling", "label":"Heat lost by radiation", "min":0.0, "max":4.0, "step":0.01, "default":${value('cooling', 1.0)}}

// Appearance
uniform float smoke_opacity;  // {"name":"smoke_opacity", "label":"Thickness of smoke", "min":0.0, "max":30.0, "step":0.01, "default":${value('smoke_opacity', 3.0)}}
uniform float dust_opacity;   // {"name":"dust_opacity", "label":"Thickness of dust", "min":0.0, "max":5.0, "step":0.01, "default":${value('dust_opacity', 0.6)}}
uniform vec3 smoke_color;     // {"name":"smoke_color", "label":"Color of smoke", "default":${value('smoke_color', [0.26, 0.23, 0.21])}}
uniform vec3 dust_color;      // {"name":"dust_color", "label":"Color of dust", "default":${value('dust_color', [0.66, 0.60, 0.52])}}
uniform float glow;           // {"name":"glow", "label":"Brightness of fire", "min":0.0, "max":5.0, "step":0.01, "default":${value('glow', 1.0)}}

const float STEFAN_BOLTZMANN = 5.67e-8;
const float PI = 3.141592653589793;

void init() {}

// Position relative to the center of the floor
vec3 fromCenter(in vec3 wsP, in vec3 L) { return wsP - vec3(0.5*L.x, 0.0, 0.5*L.z); }

// Fuel burns where it is hot enough, and has mixed with enough air. This is the rate of decrease of its concentration.
float burning(in vec4 T)
{
    float fuel = clamp(T.b, 0.0, 1.0);
    return burn_rate*smoothstep(300.0, 900.0, T.r)*fuel*(0.25 + 3.0*(1.0 - fuel));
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

float fbm(in vec3 p) { return noise(p) + 0.5*noise(2.03*p + 11.3) + 0.25*noise(4.07*p + 5.1) + 0.125*noise(8.15*p + 3.7); }
`,

initial: `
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
    vec3 X = fromCenter(wsP, L);
    v = vec3(wind, 0.0, 0.0);
    T = vec4(0.0);
${initial}}
`,

inject: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Sources of heat, smoke and dust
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
    vec3 X = fromCenter(wsP, L);

    // The state of the object here: (how much of this place is solid, how much of it just turned to dust, how fiercely it is burning)
    vec4 object = sampleStructure(X);
    vec4 debris = sampleDebris(X); // (its velocity, and how much of this place it fills)
    vec3 moving = debris.xyz*debris.w/max(1.0e-3, object.r);
    v = mix(moving, v, 1.0/(1.0 + 4.0*object.r*timestep*length(v - moving)/dL));
    T.a += 6.0*object_dust*object.g*max(0.0, 1.0 - 0.15*T.a);
    if (object.b > 0.0)
    {
        // Burning wood gives off vapors, which burn as they mix with the air
        Tinflow.b += 9.0*object.b*max(0.0, 1.0 - T.b);
        Tinflow.r += 2500.0*object.b*max(0.0, 1.0 - T.r/1100.0);
    }
${sources}
    // Fuel turns into heat and smoke
    float burnt = min(max(0.0, T.b), timestep*burning(T));
    T.b -= burnt;
    T.r += heat*burnt;
    T.g += soot*burnt;

    // The fire loses heat by radiating like a black body, mostly from its surface. Dividing the power radiated by the heat capacity gives
    // dT/dt = -k T^5, which can be solved exactly
    if (T.r > 10.0)
    {
        float crust = 2.0*L.x/float(uN.x);
        float k = cooling*(4.0*openness(wsP) + 0.05)/crust*STEFAN_BOLTZMANN/(3.5*uAirPressure);
        float kelvin = T.r + uAirTemperature;
        T.r = max(pow(pow(kelvin, -4.0) + 4.0*k*timestep, -0.25) - uAirTemperature, 0.0);
    }

    // Strong gusts along the ground lift dust
    float layer = max(1.5*dL, 0.3);
    if (X.y < layer)
    {
        float gust = max(0.0, length(v.xz) - wind - 3.0);
        float patches = max(0.0, 1.0 + 1.1*noise(vec3(X.x, 0.0, X.z)/(4.0*dL)) + 0.7*noise(vec3(X.x, 9.0, X.z)/(2.0*dL)));
        Tinflow.a += dust_lift*0.25*gust*patches*smoothstep(0.49*L.x, 0.40*L.x, length(X.xz))*(0.3/layer)*max(0.0, 1.0 - T.a);
    }
}
`,

influence: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Forces, and density of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Density relative to the surrounding air (optional function). Hot gas is light, so is easily pushed around. Dust makes it heavier
float fluidDensity(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T, in vec3 medium)
{
    return max(0.12, uAirTemperature/(uAirTemperature + max(T.r, 0.0)) + dust_weight*max(0.0, T.a) + 0.4*max(0.0, T.b));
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
`,

collide: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The object, which can be replaced by any other
//////////////////////////////////////////////////////////////////////////////////////////////////////

float box(in vec3 p, in vec3 size) { vec3 d = abs(p) - size; return length(max(d, 0.0)) + min(max(d.x, max(d.y, d.z)), 0.0); }
${object}
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Anything else, which can not be destroyed
//////////////////////////////////////////////////////////////////////////////////////////////////////
${collider}
float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    return ${collider ? 'colliderDistance(fromCenter(wsP, L), time)' : '1.0e6'};
}
`,

render: `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the appearance of the gas, and of the object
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
    float amount = max(0.0, T.g) + 0.3*max(0.0, T.b)*smoothstep(200.0, 700.0, T.r);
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
    float dust = dust_opacity*max(0.0, T.a)*smoothstep(0.0, 0.15, T.a);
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
${render}`
    };
}

const solver = {
    max_timesteps: 100000, detail: 4, billows: 1.8, billow_contrast: 0.2, heat_smoothing: 0.05, vorticity_scale: 0.1, pressure_cycles: 2, si_units: true,
    air_pressure: 1.013e5, air_temperature: 290.0, solid_floor: true, use_medium: false, ambient_inflow: true, start_paused: true,
    channels: ['temperature', 'smoke', 'fuel', 'dust']
};

const renderer = {
    extinctionScale: 0.0, emissionScale: 0.0, anisotropy: 0.2, shadow_steps: 5,
    sky: 'atmosphere', skyColor: [1.0, 1.0, 1.0], sunColor: [1.1, 1.0, 0.88], sunPower: 0.0, sunLatitude: 34.0, sunLongitude: 130.0, turbidity: 8.0, clouds: 0.4,
    ground: true, mountains: false, groundColor: [0.24, 0.25, 0.15],
    tonemapper: 'filmic', exposure: 0.5, auto_exposure: true, highlights: 0.5, saturation: 1.2, contrast: 1.15, bloom: 0.04, show_bounds: false
};

// Settings for a domain of the given size in meters, with the camera placed relative to the center of its floor
function place(size, N, camera)
{
    let voxel = size[0]/N[0];
    let center = [0.5*size[0], 0.0, 0.5*size[2]];
    return {
        solver: { Nx: N[0], Ny: N[1], Nz: N[2], voxel_size: voxel },
        camera: { pos: camera.pos.map((x, a) => x + center[a]), tar: camera.tar.map((x, a) => x + center[a]), near: 0.05, far: 1.0e5, fov: camera.fov || 38.0 }
    };
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
// Cooling towers
//////////////////////////////////////////////////////////////////////////////////////////////////////

{
    let { solver: grid, camera } = place([576, 288, 432], [192, 96, 144], { pos: [-120, 17, 372], tar: [0, 58, 0], fov: 39 });
    Presets.add('Cooling towers', {
        group: 'Demolition',
        description: 'Explosives cut the legs on one side of each tower in turn. The rest of it has nothing left to stand on.',
        solver: Object.assign({}, solver, grid, {
            timestep: 1.0/24.0, pace: 18.0, max_time: 26.0, piece_size: 45.0, scatter: 0.25, start_label: 'Detonate',
            structure: { model: 'Cooling towers', size: [352, 128, 192], voxel: 1.0 }
        }),
        renderer: Object.assign({}, renderer, { sunLatitude: 30.0, sunLongitude: 118.0 }),
        parameters: {},
        camera: camera,
        programs: programs({
            title: 'Three cooling towers are demolished',
            uniforms: `
// Demolition
uniform float first_charge;   // {"name":"first_charge", "label":"First tower falls after (seconds)", "min":0.0, "max":5.0, "step":0.1, "default":1.0}
uniform float interval;       // {"name":"interval", "label":"Time between towers (seconds)", "min":0.0, "max":8.0, "step":0.1, "default":3.0}
`,
            defaults: { wind: 2.5, dust_opacity: 0.11, dust_color: [0.70, 0.66, 0.60], object_dust: 1.0, dust_weight: 0.35 },
            sources: `
    // The charges throw out puffs of dust
    for (int n=0; n<3; ++n)
    {
        vec3 x = X - tower(n);
        float since = time - first_charge - interval*float(n);
        if (since > 0.0 && since < 0.25 && x.y < 12.0 && abs(length(x.xz) - 42.0) < 4.0) { Tinflow.a += 6.0; vInflow += 220.0*vec3(normalize(x.xz), 0.25).xzy; }
    }
`,
            object: `
// Where each tower stands
vec3 tower(in int n) { return (n == 0) ? vec3(-118.0, 0.0, 18.0) : (n == 1) ? vec3(0.0, 0.0, -22.0) : vec3(118.0, 0.0, 18.0); }

// The tower which is closest to a point, and the position relative to it
int closest(inout vec3 X)
{
    int n = (X.x < -59.0) ? 0 : (X.x < 59.0) ? 1 : 2;
    X -= tower(n);
    return n;
}

// Signed distance (in meters) from the surface of the object, given a position relative to the center of the floor. This can also set the material
// (GLASS, CONCRETE, MASONRY, WOOD, TREE or STEEL), its shade from 0 to 1, and how much of it can burn, also from 0 to 1
float structureSDF(in vec3 X, inout int material, inout float shade, inout float fuel)
{
    closest(X);
    const float HEIGHT = 114.0;
    float r = length(X.xz);

    // A thin shell, in the shape of a hyperboloid
    float y = clamp(X.y, 0.0, HEIGHT);
    float radius = 25.0*sqrt(1.0 + pow((y - 88.0)/65.0, 2.0));
    float slope = 25.0*(y - 88.0)/(65.0*65.0)/(radius/25.0);
    float shell = abs(r - radius)/sqrt(1.0 + slope*slope) - 0.35;
    shell = max(shell, max(X.y - HEIGHT, 9.0 - X.y));

    // It stands on crossed legs
    float angle = atan(X.z, X.x)*44.0/(2.0*PI);
    float lean = X.y/9.0*0.5;
    float legs = min(abs(fract(angle + lean) - 0.5), abs(fract(angle - lean) - 0.5))*2.0*PI*radius/44.0 - 0.6;
    legs = max(legs, max(abs(r - radius) - 0.6, X.y - 9.5));

    // and has a low wall around the pond below
    float wall = max(abs(r - 46.0) - 0.5, X.y - 1.8);

    material = CONCRETE;
    shade = 0.75 + 0.2*noise(vec3(0.35*angle, 0.02*X.y, 1.0)) + ((X.y > HEIGHT - 2.5) ? 0.1 : 0.0);
    return min(shell, min(legs, wall));
}

// Any other pressure on the object, in Pascals (optional function): here, that of the charges
float structureLoad(in vec3 X, in float time)
{
    int n = closest(X);
    float since = time - first_charge - interval*float(n);
    if (X.y > 10.0 || since < 0.0 || since > 3.0) return 0.0;

    // They go off one after another, working round from the front. The legs at the back follow once the rest is on its way down
    float around = abs(atan(X.x, X.z))/PI;
    return (since > 0.5*around + ((around > 0.72) ? 1.2 : 0.0)) ? 1.0e7 : 0.0;
}
`,
            render: `
// Color of the object (optional function)
vec3 structureColor(in vec3 X, in vec3 normal, in int material, in float shade)
{
    closest(X);
    vec3 albedo = mix(vec3(0.34, 0.33, 0.31), vec3(0.60, 0.585, 0.55), shade);

    // Rain leaves dark streaks, and each ring of concrete was cast separately
    float angle = atan(X.z, X.x);
    albedo *= 1.0 - 0.28*smoothstep(0.1, 0.6, noise(vec3(9.0*angle, 0.012*X.y, 3.0)) + 0.4*noise(vec3(27.0*angle, 0.03*X.y, 7.0)) + 0.25);
    albedo *= 1.0 - 0.10*smoothstep(0.10, 0.0, abs(fract(X.y/3.0) - 0.5));
    if (dot(normal.xz, X.xz) < 0.0) albedo *= 0.55; // (wet and dirty inside)
    return albedo;
}
`
        })
    });
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
// A wooden house, after those built for Operation Doorstep (1953), 1,070 m from a 16 kiloton explosion
//////////////////////////////////////////////////////////////////////////////////////////////////////

{
    let { solver: grid, camera } = place([57.6, 24, 38.4], [192, 80, 128], { pos: [-29.5, 3.6, 21.0], tar: [-9.5, 3.9, 0.0], fov: 34 });
    Presets.add('Nevada test house', {
        group: 'Demolition',
        description: 'A house like those in the films of 1953, about a kilometer from a 16 kiloton bomb, at a quarter of its real speed. First the flash scorches the paint, then the shock wave arrives.',
        solver: Object.assign({}, solver, grid, {
            timestep: 1.0/96.0, pace: 24.0, max_time: 5.0, piece_size: 1.5, wind_load: 2.5, start_label: 'Detonate',
            structure: { model: 'Nevada test house', size: [51.2, 16.64, 20.48], voxel: 0.16 }
        }),
        renderer: Object.assign({}, renderer, { sunLatitude: 17.0, sunLongitude: 205.0, mountains: true, groundColor: [0.40, 0.31, 0.22], clouds: 0.25, turbidity: 6.0,
                                                sunCurve: [[0.0, 1.0], [0.04, 1.0], [0.09, 9.0], [0.3, 6.0], [0.8, 2.5], [1.3, 1.3], [2.0, 1.0]], adaptation: 0.03 }),
        parameters: {},
        camera: camera,
        programs: programs({
            title: 'A house in the Nevada desert is hit by the flash, and then the shock wave, of a nuclear explosion',
            uniforms: `
// Explosion (by default, as measured at this distance: 5 pounds per square inch)
uniform float arrival;        // {"name":"arrival", "label":"Shock wave arrives after (seconds)", "min":0.2, "max":3.0, "step":0.01, "default":1.2}
uniform float overpressure;   // {"name":"overpressure", "label":"Pressure of shock wave (kPa)", "min":0.0, "max":200.0, "step":1.0, "default":35.0}
uniform float duration;       // {"name":"duration", "label":"Length of shock wave (seconds)", "min":0.1, "max":5.0, "step":0.01, "default":0.9}

// How long it is since the shock wave passed a point
float sinceShock(in vec3 X, in float time) { return time - arrival - (X.x + 30.0)/390.0; }

// The pressure falls off, and then there is some suction
float pulse(in float since) { return (since < 0.0) ? 0.0 : (1.0 - since/duration)*exp(-since/duration); }
`,
            defaults: { wind: 1.0, dust_lift: 4.0, object_dust: 0.8, dust_weight: 0.15, dust_opacity: 1.1, dust_color: [0.60, 0.48, 0.36], smoke_opacity: 2.2, smoke_color: [0.60, 0.58, 0.55] },
            sources: `
    // The wind behind the shock wave, from the usual relation between that and the pressure
    float since = sinceShock(X, time);
    if (since > 0.0)
    {
        float p = overpressure/101.3;
        float gust = 0.714*p*340.0/sqrt(1.0 + 0.857*p)*pulse(since);
        float near = smoothstep(0.0, 1.5, X.y + 0.3)*(1.0 - 0.7*smoothstep(0.0, 0.3, object.r));
        v.x += (gust - v.x)*near*(1.0 - exp(-timestep/0.03));
    }

    // Before that, the flash scorches whatever faces it
    vec3 h = X - HOUSE;
    if (time > 0.08 && since < 0.0 && h.x < 0.0 && h.x > -SIZE.x - 1.5 && abs(h.z) < SIZE.y + 1.0 && h.y < RIDGE + 1.0)
    {
        int material;
        float shade, fuel;
        float outside = structureSDF(X, material, shade, fuel);
        if (outside > 0.0 && outside < 0.35 && structureSDF(X + vec3(0.45, 0.0, 0.0), material, shade, fuel) < 0.0)
        {
            float patchy = clamp(0.8 + 1.6*noise(vec3(0.9*X.z, 0.9*X.y, 1.7*time)), 0.0, 1.5);
            Tinflow.g += 4.0*patchy*smoothstep(0.08, 0.4, time)*max(0.0, 1.0 - T.g);
            Tinflow.r += 300.0*patchy*max(0.0, 1.0 - T.r/90.0);
            vInflow.x -= 2.5;
        }
    }
`,
            object: `
const vec3 HOUSE = vec3(-15.0, 0.0, 0.0);  // where it stands
const vec2 SIZE = vec2(3.7, 5.1);          // half of its depth and width, in meters
const float EAVES = 5.7;
const float RIDGE = 8.8;

// Windows, as the position relative to the center of the nearest one, and its half width and height. They are in three rows on the ends, or five at the front
// and back. This returns zero if there is none
vec4 nearestWindow(in vec3 p, in bool end)
{
    float across = end ? p.x : p.z;
    bool upstairs = (p.y > 3.0);
    float c = (abs(across) < 1.05) ? 0.0 : (abs(across) < 2.95) ? sign(across)*2.1 : sign(across)*3.8;
    if (end) c = sign(across)*1.75;
    if (end && p.y > EAVES + 0.2) return vec4(across, p.y - 6.9, 0.36, 0.45);
    if (!end && c == 0.0 && !upstairs) return (p.x < 0.0) ? vec4(across, p.y - 1.42, 0.55, 1.07) : vec4(0.0); // (the front door)
    return vec4(across - c, p.y - (upstairs ? 4.45 : 1.75), 0.46, 0.76);
}

void add(in float distance, in int what, in float tone, inout float nearest, inout int material, inout float shade)
{
    if (distance > nearest) return;
    nearest = distance;
    material = what;
    shade = tone;
}

// Signed distance (in meters) from the surface of the object, given a position relative to the center of the floor. This can also set the material
// (GLASS, CONCRETE, MASONRY, WOOD, TREE or STEEL), its shade from 0 to 1, and how much of it can burn, also from 0 to 1
float structureSDF(in vec3 X, inout int material, inout float shade, inout float fuel)
{
    vec3 p = X - HOUSE;
    vec3 q = vec3(abs(p.x), p.y, abs(p.z));
    float d = 1.0e3;
    vec2 over = q.xz - SIZE;
    float outside = max(over.x, over.y);
    float slope = (RIDGE - EAVES)/SIZE.x;
    float aboveRoof = (p.y - RIDGE + slope*q.x)/sqrt(1.0 + slope*slope);

    // Walls and windows
    vec4 window = nearestWindow(p, over.y > over.x);
    vec2 frame = abs(window.xy) - window.zw;
    float opening = (window.z > 0.0) ? max(frame.x, frame.y) : 1.0e3;
    float wall = max(abs(outside + 0.1) - 0.1, max(aboveRoof, -p.y));
    add(max(wall, -opening), WOOD, 1.0, d, material, shade);
    bool door = (window.w > 1.0);
    add(max(opening, abs(outside + 0.12) - 0.03), door ? WOOD : GLASS, door ? 0.3 : 0.5, d, material, shade);

    // Inside: floors, and the walls of the rooms
    float floors = min(abs(p.y - 0.32), min(abs(p.y - 3.05), abs(p.y - EAVES + 0.05))) - 0.07;
    add(max(floors, outside + 0.1), WOOD, 0.45, d, material, shade);
    float rooms = min(abs(q.z - 1.25), max(abs(p.x - 0.3), 1.25 - q.z)) - 0.06;
    add(max(rooms, max(outside + 0.1, max(p.y - EAVES, -p.y))), WOOD, 0.8, d, material, shade);

    // Roof, chimney and foundations
    add(max(abs(aboveRoof - 0.05) - 0.11, max(over.x - 0.42, over.y - 0.32)), WOOD, 0.1, d, material, shade);
    add(box(p - vec3(0.9, 5.0, -2.9), vec3(0.42, 5.1, 0.42)), MASONRY, 0.15, d, material, shade);
    add(max(outside - 0.06, max(p.y - 0.28, -p.y)), CONCRETE, 0.5, d, material, shade);

    // A car in the drive
    vec3 c = X - vec3(-13.6, 0.0, 9.2);
    float body = box(c - vec3(0.0, 0.72, 0.0), vec3(2.2, 0.22, 0.72)) - 0.16;
    vec3 cabin = c - vec3(0.25, 1.15, 0.0);
    cabin.x *= 1.0 + 0.45*max(0.0, cabin.y);
    body = min(body, box(cabin, vec3(1.0, 0.32, 0.52)) - 0.16);
    add(body, STEEL, 0.3, d, material, shade);
    vec3 wheel = vec3(abs(c.x) - 1.45, c.y - 0.36, abs(c.z) - 0.7);
    add(max(length(wheel.xy) - 0.36, abs(wheel.z) - 0.12), STEEL, 0.0, d, material, shade);
    return d;
}

// Any other pressure on the object, in Pascals (optional function)
float structureLoad(in vec3 X, in float time)
{
    // The shock wave is reflected by whatever it hits head on, which more than doubles its pressure for a moment
    float since = sinceShock(X, time);
    float reflected = (X.x < HOUSE.x - SIZE.x + 0.5) ? 1.3*exp(-since/0.03) : 0.0;
    return (since < 0.0) ? 0.0 : 1000.0*overpressure*max(0.0, pulse(since))*(1.0 + reflected);
}
`,
            render: `
// Color of the object (optional function)
vec3 structureColor(in vec3 X, in vec3 normal, in int material, in float shade)
{
    vec3 p = X - HOUSE;
    if (X.z > 7.0) // the car
        return (material == STEEL && shade > 0.1) ? ((p.y > 1.08 && p.y < 1.45) ? vec3(0.03, 0.035, 0.04) : vec3(0.10, 0.22, 0.24)) : vec3(0.02);
    if (material == MASONRY)
    {
        vec2 brick = vec2((abs(normal.x) > 0.5) ? p.z : p.x, p.y)/vec2(0.22, 0.075);
        brick.x += 0.5*floor(brick.y);
        vec2 f = abs(fract(brick) - 0.5);
        return mix(vec3(0.34, 0.14, 0.09), vec3(0.45, 0.40, 0.35), step(0.44, f.x) + step(0.40, f.y))*(0.85 + 0.3*noise(vec3(floor(brick), 1.3)));
    }
    if (material == GLASS)
    {
        // Each window has six panes
        vec4 window = nearestWindow(p, abs(normal.z) > 0.5);
        vec2 f = abs(fract(vec2(window.x/window.z, 1.5*window.y/window.w) + 0.5) - 0.5);
        return (f.x > 0.44 || f.y > 0.43 || abs(window.x/window.z) > 0.92) ? vec3(0.72) : vec3(0.025, 0.03, 0.035);
    }
    if (shade < 0.2) return vec3(0.075, 0.07, 0.068)*(0.75 + 0.5*step(0.12, fract(p.y/0.17)) + 0.5*noise(vec3(floor(p.z/0.3), floor(p.y/0.17), 3.0))); // shingles
    if (shade < 0.4) return vec3(0.05, 0.10, 0.07); // door
    if (shade < 0.95) return mix(vec3(0.30, 0.20, 0.12), vec3(0.62, 0.58, 0.50), smoothstep(0.5, 0.8, shade));

    // Clapboards, painted white. The flash chars the side which faces it
    vec3 albedo = vec3(0.74, 0.73, 0.70)*((fract(p.y/0.19) < 0.14) ? 0.62 : 1.0);
    vec4 window = nearestWindow(p, abs(normal.z) > 0.5);
    vec2 beside = abs(window.xy) - window.zw;
    if (window.w < 1.0 && beside.x > 0.06 && beside.x < 0.34 && beside.y < 0.04) albedo = vec3(0.05, 0.10, 0.07)*((fract(p.y/0.09) < 0.3) ? 0.6 : 1.0); // shutters
    else if (max(beside.x, beside.y) < 0.09) albedo = vec3(0.78);
    return albedo;
}

// Change the color of the ground (optional function)
void groundRemap(in vec3 X, in float time, inout vec3 albedo)
{
    // A dirt track, and some scrub
    float track = smoothstep(1.3, 0.9, abs(abs(X.z - 9.2 - 0.8*noise(vec3(0.05*X.x, 0.0, 0.0))) - 0.0));
    albedo = mix(albedo, vec3(0.47, 0.38, 0.28), 0.6*track);
    float scrub = noise(vec3(X.xz/1.3, 4.0).xzy) + 0.5*noise(vec3(X.xz/0.5, 7.0).xzy);
    albedo = mix(albedo, vec3(0.20, 0.20, 0.12), 0.55*smoothstep(0.34, 0.5, scrub)*(1.0 - track)*smoothstep(120.0, 20.0, length(X.xz)));
}
`
        })
    });
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
// A castle, and a dragon
//////////////////////////////////////////////////////////////////////////////////////////////////////

{
    let { solver: grid, camera } = place([128, 72, 96], [192, 108, 144], { pos: [-36, 8, 60], tar: [3, 13, 0], fov: 40 });
    Presets.add('Dragon and castle', {
        group: 'Unfinished',
        description: 'Stone walls are not much use against something which can fly. The roofs, floors and houses are made of wood, so the fire spreads.',
        solver: Object.assign({}, solver, grid, {
            timestep: 1.0/30.0, pace: 20.0, max_time: 30.0, piece_size: 2.4, fire_speed: 9.0,
            structure: { model: 'Castle', size: [62.4, 31.2, 62.4], voxel: 0.3 }
        }),
        renderer: Object.assign({}, renderer, { sunLatitude: 3.5, sunLongitude: 168.0, turbidity: 5.0, clouds: 0.7, exposure: 0.2, highlights: 0.25, groundColor: [0.13, 0.17, 0.07],
                                                colliderDiffuse: [0.045, 0.05, 0.04], colliderSpec: [0.10, 0.10, 0.10], colliderRoughness: 0.35 }),
        parameters: {},
        camera: camera,
        programs: programs({
            title: 'A dragon sets fire to a castle',
            uniforms: `
// Dragon
uniform float arrives;        // {"name":"arrives", "label":"Dragon arrives after (seconds)", "min":0.0, "max":10.0, "step":0.1, "default":1.0}
uniform float breath;         // {"name":"breath", "label":"Length of its breath (seconds)", "min":0.0, "max":6.0, "step":0.1, "default":3.6}
uniform float breath_speed;   // {"name":"breath_speed", "label":"Speed of its breath (m/s)", "min":5.0, "max":160.0, "step":1.0, "default":95.0}
uniform float breath_force;   // {"name":"breath_force", "label":"Force of its breath (kPa)", "min":0.0, "max":500.0, "step":1.0, "default":75.0}

// It flies past in a straight line, more or less. These are its position, the direction in which it is going, and the position of its mouth
const vec3 HEADING = vec3(0.981, 0.0, -0.196);
vec3 dragonAt(in float time)
{
    float t = time - arrives;
    return vec3(-70.0, 27.5 - 4.5*sin(0.55*t), 27.0) + 20.0*t*HEADING;
}
vec3 mouthAt(in float time) { return dragonAt(time) + 7.3*HEADING + vec3(0.0, 0.7, 0.0); }

// How hard it is breathing out, and in which direction
float breathing(in float time) { float t = time - arrives - 1.0; return smoothstep(0.0, 0.25, t)*smoothstep(breath, breath - 0.4, t); }
vec3 breathDirection() { return normalize(0.80*HEADING - vec3(0.0, 0.60, 0.0)); }
`,
            defaults: { wind: 1.0, dust_lift: 0.25, object_dust: 0.6, burn_rate: 6.0, soot: 0.5, smoke_opacity: 1.6, smoke_color: [0.16, 0.145, 0.135], dust_opacity: 0.5, dust_color: [0.55, 0.50, 0.43] },
            sources: `
    // Its breath
    vec3 q = X - mouthAt(time);
    vec3 aim = breathDirection();
    float along = dot(q, aim);
    float across = length(q - along*aim);
    float width = max(0.6 + 0.10*along, 1.2*dL);
    float strength = breathing(time);
    if (strength > 0.0 && along > 0.0 && along < 11.0 && across < width)
    {
        strength *= smoothstep(width, 0.5*width, across);
        v = mix(v, breath_speed*(1.0 + 0.5*noise(vec3(0.5*across, 0.4*along - 9.0*time, 3.0)))*aim, strength);
        T.b = max(T.b, 0.7*strength);
        T.r = max(T.r, 1350.0*strength);
    }
`,
            object: `
// Battlements: the height of the top of a wall, given the distance along it
float battlements(in float along) { return (abs(fract(along/2.2) - 0.5) < 0.27) ? 1.0 : 0.0; }

void add(in float distance, in int what, in float tone, inout float nearest, inout int material, inout float shade)
{
    if (distance > nearest) return;
    nearest = distance;
    material = what;
    shade = tone;
}

// A round tower with a pointed roof
void tower(in vec3 p, in float radius, in float height, in bool roof, inout float d, inout int material, inout float shade)
{
    float r = length(p.xz);
    float around = atan(p.z, p.x)*radius;
    float wall = abs(r - radius + 0.55) - 0.55;
    add(max(wall, max(p.y - height - battlements(around), -p.y)), MASONRY, 0.8, d, material, shade);
    add(max(r - radius, abs(p.y - height + 0.5) - 0.2), WOOD, 0.4, d, material, shade); // (the top floor)
    add(max(r - radius, abs(p.y - 0.5*height) - 0.2), WOOD, 0.4, d, material, shade);
    if (!roof) return;
    float slope = 1.45;
    float cone = (p.y - height - 1.3 - slope*(radius + 0.5 - r))/sqrt(1.0 + slope*slope);
    add(max(abs(cone) - 0.17, height + 0.6 - p.y), WOOD, 0.1, d, material, shade);
}

// A timber house with a pitched roof, whose ridge is along x
void house(in vec3 p, in vec3 size, inout float d, inout int material, inout float shade)
{
    vec3 q = abs(p);
    float outside = max(q.x - size.x, q.z - size.z);
    float above = (p.y - size.y - 1.0*(size.z - q.z))/1.414;
    add(max(abs(outside + 0.13) - 0.13, max(above, -p.y)), WOOD, 0.75, d, material, shade);
    add(max(abs(above - 0.1) - 0.15, max(q.x - size.x - 0.4, q.z - size.z - 0.5)), WOOD, 0.2, d, material, shade);
    add(max(abs(p.y - size.y) - 0.1, outside), WOOD, 0.4, d, material, shade);
}

// Signed distance (in meters) from the surface of the object, given a position relative to the center of the floor. This can also set the material
// (GLASS, CONCRETE, MASONRY, WOOD, TREE or STEEL), its shade from 0 to 1, and how much of it can burn, also from 0 to 1
float structureSDF(in vec3 X, inout int material, inout float shade, inout float fuel)
{
    float d = 1.0e3;
    const float SIZE = 21.0;  // half the width of the castle
    vec3 q = abs(X);

    // Outer walls, with a gate at the front
    float along = (q.x > q.z) ? X.z : X.x;
    float outside = max(q.x, q.z) - SIZE;
    float walk = (outside > -0.5) ? 9.0 + battlements(along) : 8.0;
    float wall = max(abs(outside + 0.9) - 0.9, max(X.y - walk, -X.y));
    float arch = (X.z > 0.0) ? max(abs(X.x) - 1.9, max(X.y - 3.2, length(vec2(X.x, max(0.0, X.y - 2.6))) - 1.95)) : 1.0e3;
    add(max(wall, -arch), MASONRY, 0.75, d, material, shade);
    add(max(arch, abs(X.z - SIZE + 0.7) - 0.16), WOOD, 0.35, d, material, shade);

    // Towers at the corners, and on both sides of the gate
    tower(vec3(q.x - SIZE, X.y, q.z - SIZE), 4.0, (X.x*X.z > 0.0) ? 14.5 : 12.5, true, d, material, shade);
    if (X.z > 10.0) tower(vec3(q.x - 4.4, X.y, X.z - SIZE), 2.6, 12.0, false, d, material, shade);

    // The keep
    vec3 k = X - vec3(2.0, 0.0, -5.0);
    vec3 a = abs(k);
    float keep = max(a.x, a.z) - 6.0;
    float slits = max(abs(fract(((a.x > a.z) ? k.z : k.x)/3.0) - 0.5)*3.0 - 0.28, abs(fract(k.y/4.6) - 0.55)*4.6 - 0.9);
    float top = (keep > -0.6) ? 21.0 + battlements((a.x > a.z) ? k.z : k.x) : 20.0;
    add(max(max(abs(keep + 0.6) - 0.6, max(k.y - top, -k.y)), (k.y > 2.0 && k.y < 19.0) ? -slits : -1.0e3), MASONRY, 0.9, d, material, shade);
    add(max(keep, abs(fract(k.y/4.9 + 0.5) - 0.5)*4.9 - 0.18), (k.y < 20.5 && k.y > 1.0) ? WOOD : 0, 0.4, d, material, shade);
    float hipped = (k.y - 20.4 - 1.05*(4.6 - max(a.x, a.z)))/1.45;
    add(max(abs(hipped) - 0.17, max(max(a.x, a.z) - 4.6, 20.0 - k.y)), WOOD, 0.1, d, material, shade);
    tower(vec3(a.x - 6.0, k.y, a.z - 6.0), 1.5, 23.5, true, d, material, shade);

    // Houses in the yard
    house(X - vec3(-13.0, 0.0, 9.5), vec3(4.4, 3.4, 2.7), d, material, shade);
    house((X - vec3(14.5, 0.0, 6.0)).zyx, vec3(5.0, 3.6, 2.7), d, material, shade);
    house(X - vec3(-13.5, 0.0, -13.0), vec3(4.6, 3.8, 3.0), d, material, shade);
    return d;
}

// Any other pressure on the object, in Pascals (optional function)
float structureLoad(in vec3 X, in float time)
{
    vec3 p = X - mouthAt(time);
    vec3 aim = breathDirection();
    float along = dot(p, aim);
    float width = 1.5 + 0.05*along;
    return (along > 0.0 && along < 60.0) ? 1000.0*breath_force*breathing(time)*smoothstep(width, 0.6*width, length(p - along*aim)) : 0.0;
}
`,
            collider: `
float join(in float a, in float b, in float k) { float h = max(k - abs(a - b), 0.0)/k; return min(a, b) - 0.25*h*h*k; }

float limb(in vec3 p, in vec3 a, in vec3 b, in float ra, in float rb)
{
    vec3 ab = b - a;
    float h = clamp(dot(p - a, ab)/dot(ab, ab), 0.0, 1.0);
    return length(p - a - h*ab) - mix(ra, rb, h);
}

// The dragon
float colliderDistance(in vec3 X, in float time)
{
    vec3 p = X - dragonAt(time);
    float far = length(p) - 15.0;
    if (far > 3.0) return far;
    p = vec3(dot(p, HEADING), p.y, dot(p, vec3(-HEADING.z, 0.0, HEADING.x))); // (x is forwards, and y upwards)

    // Body, neck, head and horns
    float sway = 0.5*sin(2.6*time);
    float d = limb(p, vec3(2.3, 0.2, 0.0), vec3(-2.8, -0.1, 0.0), 1.15, 0.75);
    d = join(d, limb(p, vec3(2.3, 0.5, 0.0), vec3(5.3, 1.5, 0.15*sway), 0.72, 0.40), 0.6);
    d = join(d, limb(p, vec3(5.3, 1.5, 0.15*sway), vec3(7.0, 0.95, 0.15*sway), 0.50, 0.24), 0.25);
    vec3 q = vec3(p.x, p.y, abs(p.z));
    d = min(d, limb(q, vec3(5.2, 1.8, 0.25), vec3(3.9, 2.5, 0.6), 0.14, 0.03));
    d = join(d, limb(q, vec3(-1.8, -0.5, 0.6), vec3(-3.6, -1.4, 0.8), 0.45, 0.16), 0.3); // (legs)

    // Tail
    vec3 t1 = vec3(-5.6, 0.1, 0.6*sway), t2 = vec3(-8.4, 0.4, -0.3*sway), t3 = vec3(-11.0, 0.2, -1.6*sway);
    d = join(d, min(limb(p, vec3(-2.6, -0.1, 0.0), t1, 0.72, 0.42), min(limb(p, t1, t2, 0.42, 0.24), limb(p, t2, t3, 0.24, 0.05))), 0.3);

    // Wings
    float beat = sin(6.0*time);
    float span = clamp((q.z - 0.6)/10.8, 0.0, 1.0);
    float lift = 0.6 + 4.2*beat*pow(span, 1.4) + 1.1*sin(PI*span)*(0.6 - 0.4*beat);
    float front = 1.9 + 1.5*sin(2.2*span) - 3.6*span*span;
    float back = -2.6 - 0.3*span + 0.9*abs(sin(3.5*PI*span));
    float wing = max(max(abs(q.y - lift) - 0.05 - 0.10*smoothstep(0.35, 0.0, front - q.x), max(q.x - front, back - q.x)), max(0.5 - q.z, q.z - 11.4));
    return min(d, 0.6*wing);
}
`,
            render: `
// Color of the object (optional function)
vec3 structureColor(in vec3 X, in vec3 normal, in int material, in float shade)
{
    vec2 wall = vec2((abs(normal.x) > abs(normal.z)) ? X.z : X.x, X.y);
    if (material == MASONRY)
    {
        vec2 stone = wall/vec2(0.95, 0.45);
        stone.x += 0.5*floor(stone.y) + 0.3*noise(vec3(0.0, floor(stone.y), 5.0));
        vec2 f = abs(fract(stone) - 0.5);
        vec3 albedo = mix(vec3(0.33, 0.31, 0.28), vec3(0.50, 0.47, 0.41), shade)*(0.8 + 0.5*noise(vec3(floor(stone), 2.5)) + 0.35*noise(0.35*X));
        return albedo*((f.x > 0.46 || f.y > 0.43) ? 0.6 : 1.0);
    }
    if (shade < 0.15) return vec3(0.11, 0.13, 0.17)*(0.7 + 0.5*step(0.15, fract(X.y/0.35)) + 0.5*noise(vec3(floor(wall/vec2(0.5, 0.35)), 1.0))); // slates
    if (shade < 0.25) return vec3(0.33, 0.25, 0.14)*(0.75 + 0.7*noise(vec3(3.0*wall, 1.0).xzy)); // thatch
    if (shade < 0.5) return vec3(0.20, 0.13, 0.08)*(0.7 + 0.5*step(0.12, fract(wall.x/0.32)));

    // Plaster between timbers
    float beam = min(min(abs(fract(wall.x/1.5) - 0.5), abs(fract(wall.y/1.7) - 0.5))*1.6, 0.35*abs(fract((wall.x + wall.y)/3.0) - 0.5)*3.0);
    return (beam < 0.11) ? vec3(0.10, 0.07, 0.05) : vec3(0.56, 0.50, 0.40);
}

// Change the color of the ground (optional function)
void groundRemap(in vec3 X, in float time, inout vec3 albedo)
{
    // A road to the gate, and the yard
    float road = smoothstep(2.4, 1.6, abs(X.x - 3.0*noise(vec3(0.0, 0.0, 0.03*X.z))*smoothstep(20.0, 50.0, X.z)))*step(0.0, X.z);
    float yard = smoothstep(21.5, 20.5, max(abs(X.x), abs(X.z)));
    float worn = clamp(max(road, yard) + 0.35*noise(0.4*X), 0.0, 1.0);
    albedo = mix(albedo, vec3(0.29, 0.24, 0.17)*(0.9 + 0.4*noise(1.7*X)), worn);
}
`
        })
    });
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
// A petrol station
//////////////////////////////////////////////////////////////////////////////////////////////////////

// (shared by the scenes with several kinds of object in them)
const addObject = `
void add(in float distance, in int what, in float tone, inout float nearest, inout int material, inout float shade)
{
    if (distance > nearest) return;
    nearest = distance;
    material = what;
    shade = tone;
}

// A car, which is 4.4 m long in the direction of x. The shade is that of its paint
void car(in vec3 c, in float paint, inout float d, inout int material, inout float shade)
{
    float body = box(c - vec3(0.0, 0.70, 0.0), vec3(2.05, 0.22, 0.70)) - 0.16;
    vec3 cabin = c - vec3(-0.2, 1.13, 0.0);
    cabin.x *= 1.0 + 0.5*max(0.0, cabin.y);
    body = min(body, box(cabin, vec3(1.0, 0.28, 0.55)) - 0.15);
    add(body, STEEL, paint, d, material, shade);
    vec3 wheel = vec3(abs(c.x) - 1.35, c.y - 0.34, abs(c.z) - 0.68);
    add(max(length(wheel.xy) - 0.34, abs(wheel.z) - 0.12), STEEL, 0.0, d, material, shade);
}
`;

{
    let { solver: grid, camera } = place([96, 72, 96], [176, 132, 176], { pos: [-25, 4.5, 37], tar: [-0.5, 7.5, 0], fov: 46 });
    Presets.add('Petrol station', {
        group: 'Demolition',
        description: 'A tanker catches fire next to the pumps. When it bursts, the fuel inside turns into a fireball and takes the building with it.',
        solver: Object.assign({}, solver, grid, {
            timestep: 1.0/48.0, pace: 24.0, max_time: 16.0, piece_size: 1.8, fire_speed: 6.0, wind_load: 1.5,
            fragments: { after: 'delay', count: 28, from: [-3.5, 2.6, -3.2], within: 1.6, start: [0.0, 0.1], speed: [8.0, 28.0], up: 0.3, drag: 0.01, lasts: 3.5, width: 0.3, gives: [2100.0, 0.4, 1.0, 0.0],
                         points: { glow: 4.0, size: 0.16, sheds: 30, spark_glow: 2.5, spark_size: 0.4, lasts: [0.3, 1.6], speed: 2.5, keeps: 0.35, drag: 2.0, falls: 1.8,
                                   more: { count: 900, within: 2.0, start: [0.0, 0.3], speed: [6.0, 45.0], up: -0.1, drag: 0.04, lasts: 2.4, width: 0.07 } } },
            structure: { model: 'Petrol station', size: [57.6, 24, 48], voxel: 0.2 }
        }),
        renderer: Object.assign({}, renderer, { sunLatitude: 6.0, sunLongitude: 150.0, turbidity: 6.0, clouds: 0.6, exposure: 0.3, highlights: 0.6, groundColor: [0.20, 0.20, 0.13] }),
        parameters: {},
        camera: camera,
        programs: programs({
            title: 'A tanker explodes at a petrol station',
            uniforms: `
// Explosion
uniform float delay;          // {"name":"delay", "label":"Tanker bursts after (seconds)", "min":0.0, "max":10.0, "step":0.01, "default":2.0}
uniform float pressure;       // {"name":"pressure", "label":"Pressure of the burst (kPa)", "min":0.0, "max":2000.0, "step":1.0, "default":450.0}
uniform float fuel_size;      // {"name":"fuel_size", "label":"Amount of fuel (radius in m)", "min":0.5, "max":8.0, "step":0.01, "default":3.3}

const vec3 TANKER = vec3(-3.5, 2.05, -3.2);
vec3 pump(in int n) { return vec3((n & 1) == 0 ? -9.0 : 1.0, 0.0, (n < 2) ? 3.0 : 7.0); }
`,
            defaults: { wind: 1.0, dust_lift: 0.6, object_dust: 0.6, burn_rate: 5.0, soot: 0.75, smoke_opacity: 3.0, smoke_color: [0.20, 0.175, 0.155], dust_opacity: 0.7 },
            sources: `
    // First there are flames under the tanker
    vec3 p = X - TANKER;
    float since = time - delay;
    vec3 under = vec3(max(0.0, abs(p.x) - 2.5), X.y - 0.5, p.z - 0.6);
    if (since < 0.0 && length(under) < max(1.0, 1.5*dL))
    {
        float flicker = 0.7 + 0.8*noise(vec3(1.3*X.x, 3.0*time, 1.3*X.z));
        Tinflow.b += 2.5*flicker*max(0.0, 1.0 - T.b);
        Tinflow.r += 2500.0*flicker*max(0.0, 1.0 - T.r/1000.0);
    }

    // Then it bursts, and the fuel boils as it is thrown out
    float radius = max(fuel_size, 2.0*dL);
    float r = length(p/vec3(1.25, 1.0, 1.0));
    if (since >= 0.0 && since < 0.2 && r < 1.6*radius)
    {
        float edge = radius*(1.0 + 0.8*noise(1.6*normalize(p + 1.0e-3) + 3.0));
        float inside = smoothstep(edge, 0.8*edge, r);
        Tinflow.b += 30.0*inside*max(0.0, 1.0 - T.b);
        Tinflow.r += 1.5e4*inside*(1.0 - 0.7*smoothstep(0.0, 0.6, r/radius))*max(0.0, 1.0 - T.r/1300.0);
        vInflow += inside*(r/radius)*1100.0*(normalize(p + 1.0e-3) + vec3(0.0, 0.35, 0.0));
    }

    // The pumps follow, one by one
    for (int n=0; n<4; ++n)
    {
        float t = since - 0.35 - 0.55*float(n);
        vec3 q = X - pump(n);
        float width = max(0.8, 1.5*dL);
        if (t > 0.0 && t < 9.0 && q.y < 2.5*width && length(q.xz) < width)
        {
            float strength = smoothstep(width, 0.4*width, length(q.xz))*smoothstep(9.0, 4.0, t);
            float burst = 1.0 + 1.6*exp(-4.0*t) + 0.5*noise(vec3(3.0*time, float(n), 1.0));
            v.y = mix(v.y, 15.0*burst, strength);
            T.b = max(T.b, 0.9*strength);
            T.r = max(T.r, 900.0*strength);
        }
    }
`,
            object: addObject + `
// Signed distance (in meters) from the surface of the object, given a position relative to the center of the floor. This can also set the material
// (GLASS, CONCRETE, MASONRY, WOOD, TREE or STEEL), its shade from 0 to 1, and how much of it can burn, also from 0 to 1
float structureSDF(in vec3 X, inout int material, inout float shade, inout float fuel)
{
    float d = 1.0e3;

    // A light roof over the pumps, on four columns
    vec3 c = X - vec3(-4.0, 5.5, 5.0);
    float roof = box(c, vec3(9.5, 0.5, 5.2));
    add(max(roof, -box(c - vec3(0.0, 0.3, 0.0), vec3(9.25, 0.5, 4.95))), WOOD, 0.9, d, material, shade);
    add(length(vec2(abs(c.x) - 6.0, c.z)) - 0.22, (X.y < 5.3) ? STEEL : 0, 0.7, d, material, shade);
    for (int n=0; n<4; ++n)
    {
        vec3 p = X - pump(n);
        add(box(p - vec3(0.0, 0.95, 0.0), vec3(0.42, 0.85, 0.28)), STEEL, 0.5, d, material, shade);
        add(box(p - vec3(0.0, 0.08, 0.0), vec3(1.2, 0.10, 0.6)), CONCRETE, 0.8, d, material, shade);
    }

    // The shop
    vec3 s = X - vec3(8.5, 0.0, -12.0);
    vec3 a = abs(s);
    float outside = max(a.x - 9.0, a.z - 4.0);
    float front = max(a.x - 8.0, max(abs(s.y - 1.7) - 1.25, -s.z));
    float back = max(max(abs(a.x - 4.0) - 1.0, abs(s.y - 2.2) - 0.6), s.z);
    float wall = max(abs(outside + 0.12) - 0.12, max(s.y - 4.1, -s.y));
    add(max(wall, -min(front, back)), MASONRY, 0.9, d, material, shade);
    add(max(min(front, back), abs(outside + 0.12) - 0.03), GLASS, 0.5, d, material, shade);
    add(max(abs(s.y - 3.6) - 0.12, outside + 0.1), CONCRETE, 0.6, d, material, shade);
    add(max(abs(s.y - 3.55) - 0.55, max(abs(s.z - 4.5) - 0.5, a.x - 9.3)), WOOD, 0.8, d, material, shade); // (awning)
    add(max(max(abs(abs(s.z - 0.3) - 1.2) - 0.25, a.x - 6.5), s.y - 1.7), WOOD, 0.4, d, material, shade);  // (shelves)

    // The tanker
    vec3 t = X - TANKER;
    float tank = length(t.yz/vec2(1.0, 1.08)) - 1.18;
    add(max(abs(tank + 0.06) - 0.06, abs(t.x) - 4.4), STEEL, 1.0, d, material, shade);
    add(max(tank, abs(abs(t.x) - 4.35) - 0.06), STEEL, 0.9, d, material, shade);
    add(box(t - vec3(-6.1, -0.35, 0.0), vec3(1.0, 1.05, 1.0)) - 0.15, STEEL, 0.62, d, material, shade);
    add(box(t - vec3(-0.9, -1.28, 0.0), vec3(5.6, 0.12, 0.5)), STEEL, 0.1, d, material, shade);
    vec3 w = vec3(min(abs(t.x + 6.0), min(abs(t.x - 2.0), abs(t.x - 3.3))), t.y + 1.55, abs(t.z) - 0.95);
    add(max(length(w.xy) - 0.5, abs(w.z) - 0.16), STEEL, 0.0, d, material, shade);

    // Cars, and a sign
    car(X - vec3(-9.3, 0.0, 9.0), 0.35, d, material, shade);
    car(vec3(-1.0, 1.0, 1.0)*(X - vec3(2.0, 0.0, 9.0)), 0.45, d, material, shade);
    car((X - vec3(14.5, 0.0, -3.6)).zyx, 0.55, d, material, shade);
    vec3 g = X - vec3(-19.0, 0.0, 9.5);
    add(max(length(g.xz) - 0.16, g.y - 9.5), STEEL, 0.7, d, material, shade);
    add(box(g - vec3(0.0, 7.6, 0.0), vec3(1.5, 1.9, 0.16)), WOOD, 0.7, d, material, shade);
    if (material == WOOD) fuel = 0.35; // (panels, rather than timber)
    return d;
}

// Any other pressure on the object, in Pascals (optional function)
float structureLoad(in vec3 X, in float time)
{
    // The blast gets weaker as it spreads out
    float r = max(1.5, length(X - TANKER));
    float since = time - delay - r/345.0;
    return (since > 0.0 && since < 0.06) ? 1000.0*pressure*pow(3.0/r, 1.7) : 0.0;
}
`,
            render: `
// Color of the object (optional function)
vec3 structureColor(in vec3 X, in vec3 normal, in int material, in float shade)
{
    const vec3 PAINT = vec3(0.01, 0.23, 0.24);
    vec3 white = vec3(0.72, 0.72, 0.70);
    if (material == GLASS) return (fract((X.x - 8.5)/2.0) < 0.035 || fract(X.y/1.25) < 0.04) ? vec3(0.5) : vec3(0.03, 0.035, 0.04);
    if (material == CONCRETE) return (X.y < 0.3) ? vec3(0.5, 0.49, 0.46) : vec3(0.35, 0.34, 0.33);
    if (material == MASONRY)
    {
        vec2 brick = vec2((abs(normal.x) > 0.5) ? X.z : X.x, X.y)/vec2(0.23, 0.08);
        brick.x += 0.5*floor(brick.y);
        vec2 f = abs(fract(brick) - 0.5);
        return (X.y > 3.5) ? white : mix(vec3(0.42, 0.24, 0.15), vec3(0.5, 0.45, 0.4), step(0.46, f.x) + step(0.42, f.y))*(0.85 + 0.3*noise(vec3(floor(brick), 1.3)));
    }
    if (material == WOOD)
    {
        if (X.x < -15.0) return (X.y > 8.1 || X.y < 6.3) ? PAINT : (abs(fract(X.y/0.45) - 0.5) < 0.22 && abs(X.x + 19.0) < 1.1) ? vec3(0.08) : white; // the sign
        if (X.y > 4.9 && abs(normal.y) < 0.5) return (X.y < 5.55) ? PAINT : white;
        if (X.y > 2.9) return (X.z < -5.0 && X.y < 3.5) ? PAINT : white;
        return 0.5 + 0.45*sin(vec3(9.0, 7.0, 11.0)*floor(X.x/0.35) + vec3(3.0, 5.0, 7.0)*floor(X.y/0.42)); // whatever is on the shelves
    }
    if (shade < 0.05) return vec3(0.02);
    if (shade < 0.2) return vec3(0.06);
    if (shade < 0.58 && X.y < 1.7)
    {
        // Cars and pumps
        vec3 paint = (shade < 0.4) ? vec3(0.45, 0.03, 0.03) : (shade < 0.48) ? vec3(0.05, 0.10, 0.28) : (X.z > 1.0) ? white : vec3(0.35, 0.36, 0.37);
        return (X.y > 0.98 && X.y < 1.36 && X.z > 7.9 || X.z < -1.0 && X.y > 0.98 && X.y < 1.36) ? vec3(0.03, 0.035, 0.04) : (shade > 0.48 && X.z > 1.0 && X.y > 1.3) ? PAINT : paint;
    }
    if (shade < 0.66) return (X.y > 1.75 && X.y < 2.5) ? vec3(0.03, 0.035, 0.04) : PAINT; // cab
    return (shade > 0.85 && abs(X.y - 2.05) < 0.22) ? PAINT : vec3(0.62, 0.63, 0.64);
}

// Change the color of the ground (optional function)
void groundRemap(in vec3 X, in float time, inout vec3 albedo)
{
    // Concrete around the pumps, and a road
    float court = smoothstep(0.3, -0.3, max(abs(X.x + 1.0) - 21.0, abs(X.z + 2.0) - 15.5));
    vec3 slab = vec3(0.30, 0.295, 0.28)*(0.9 + 0.25*noise(0.6*X))*((min(abs(fract(X.x/5.0) - 0.5), abs(fract(X.z/5.0) - 0.5)) > 0.492) ? 0.7 : 1.0);
    albedo = mix(albedo, slab, court);
    float road = smoothstep(4.3, 4.0, abs(X.z - 18.0));
    vec3 asphalt = vec3(0.085)*(0.9 + 0.3*noise(1.3*X));
    if (abs(X.z - 18.0) < 0.08 && fract(X.x/6.0) < 0.5) asphalt = vec3(0.6);
    albedo = mix(albedo, asphalt, road);
}
`
        })
    });
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
// A tornado
//////////////////////////////////////////////////////////////////////////////////////////////////////

{
    let { solver: grid, camera } = place([160, 100, 120], [192, 120, 144], { pos: [16, 4.5, 60], tar: [-5, 22, 0], fov: 52 });
    Presets.add('Tornado', {
        group: 'Nature',
        description: 'It goes straight through a row of wooden houses, and throws what is left of them into the air.',
        solver: Object.assign({}, solver, grid, {
            timestep: 1.0/36.0, pace: 24.0, max_time: 12.5, piece_size: 1.5, wind_load: 4.0, vorticity_scale: 0.15, billow_contrast: 0.0,
            structure: { model: 'Houses', size: [105.6, 38.4, 67.2], voxel: 0.3 }
        }),
        renderer: Object.assign({}, renderer, { sunLatitude: 14.0, sunLongitude: 125.0, turbidity: 14.0, clouds: 1.0, exposure: 0.7, highlights: 0.5, saturation: 1.15, contrast: 1.3, groundColor: [0.13, 0.17, 0.06] }),
        parameters: {},
        camera: camera,
        programs: programs({
            title: 'A tornado hits some houses',
            uniforms: `
// Tornado
uniform float top_speed;      // {"name":"top_speed", "label":"Speed of its winds (m/s)", "min":10.0, "max":150.0, "step":1.0, "default":100.0}
uniform float core;           // {"name":"core", "label":"Radius at the ground (m)", "min":2.0, "max":30.0, "step":0.1, "default":8.0}
uniform float travels;        // {"name":"travels", "label":"Speed at which it moves (m/s)", "min":0.0, "max":30.0, "step":0.1, "default":9.0}

// The middle of the tornado, at some height
vec2 tornadoAt(in float time, in float height)
{
    float x = -62.0 + travels*time;
    return vec2(x, -7.0 + 5.0*sin(0.06*x)) + 0.10*height*vec2(sin(0.045*height + 0.8*time) + 0.6, cos(0.038*height + 0.6*time));
}
float radiusAt(in float height) { return core*(0.6 + height/60.0); }
`,
            defaults: { wind: 2.0, dust_lift: 2.5, object_dust: 0.7, dust_weight: 0.05, dust_opacity: 0.5, dust_color: [0.60, 0.51, 0.41], smoke_opacity: 0.3, smoke_color: [0.90, 0.905, 0.91] },
            sources: `
    vec2 r = X.xz - tornadoAt(time, X.y);
    float radius = max(radiusAt(X.y), 1.8*dL);
    float s = length(r)/radius;
    vec2 e = r/max(1.0e-3, length(r));
    if (s < 5.0)
    {
        // Air spirals inwards near the ground, and up around the middle
        float swirl = top_speed*sqrt(core/radius)*2.0*s/(1.0 + s*s);
        float inwards = 0.45*swirl*exp(-X.y/(1.2*core))*smoothstep(0.2, 1.0, s);
        float up = 0.5*top_speed*exp(-0.8*s*s)*smoothstep(0.0, 1.5*core, X.y);
        vec3 target = vec3(travels - e.y*swirl - e.x*inwards, up, e.x*swirl - e.y*inwards);
        v += (target - v)*smoothstep(5.0, 2.5, s)*(1.0 - 0.8*smoothstep(0.0, 0.3, object.r))*(1.0 - exp(-6.0*timestep));
    }

    // Water condenses where the pressure is lowest, which makes the funnel visible. It hangs from a cloud
    float height = X.y/L.y;
    float funnel = smoothstep(1.0, 0.75, s/(0.30 + 0.75*height + 0.25*noise(vec3(0.12*X.x, 0.06*X.y - time, 0.12*X.z))));
    float ceiling = smoothstep(0.76, 0.84, height + 0.10*fbm(vec3(0.045*X.x, 0.0, 0.045*X.z) + 0.1*time))*smoothstep(62.0, 35.0, length(r));
    float cloud = max(funnel*smoothstep(0.02, 0.15, height), ceiling);
    T.g += (cloud - T.g)*(1.0 - exp(-timestep*((cloud > T.g) ? 8.0 : 1.5)));
`,
            object: addObject + `
const float SPACING = 21.0;  // between the houses

// Each house is different
int houseAt(in float x) { return int(clamp(floor(x/SPACING) + 2.0, 0.0, 3.0)); }
vec3 houseMiddle(in int n) { return vec3((float(n) - 1.5)*SPACING, 0.0, -8.0 - 1.5*float(n & 1)); }
vec3 houseSize(in int n) { return ((n & 1) == 0) ? vec3(5.2, 5.6, 4.1) : vec3(6.0, 3.1, 4.3); } // (half its width, the height of its walls, and half its depth)

// Position relative to the nearest window or door, and half its size (zero if there is none)
vec4 nearestWindow(in vec3 p, in vec3 size, in bool end)
{
    float across = end ? p.z : p.x;
    float c = (abs(across) < 1.1) ? 0.0 : sign(across)*(end ? 1.9 : 3.1);
    bool upstairs = (p.y > 3.0);
    if (!end && c == 0.0 && !upstairs && p.z > 0.0) return vec4(across, p.y - 1.25, 0.55, 1.05);
    if (end && c == 0.0) return vec4(0.0);
    return vec4(across - c, p.y - (upstairs ? 4.35 : 1.65), 0.62, 0.68);
}

// Signed distance (in meters) from the surface of the object, given a position relative to the center of the floor. This can also set the material
// (GLASS, CONCRETE, MASONRY, WOOD, TREE or STEEL), its shade from 0 to 1, and how much of it can burn, also from 0 to 1
float structureSDF(in vec3 X, inout int material, inout float shade, inout float fuel)
{
    float d = 1.0e3;
    int n = houseAt(X.x);
    vec3 size = houseSize(n);
    vec3 p = X - houseMiddle(n);
    vec3 q = abs(p);
    vec2 over = q.xz - size.xz;
    float outside = max(over.x, over.y);

    // Walls, windows, floors and rooms
    float above = (p.y - size.y - 0.62*(size.z - q.z))/1.177;
    vec4 window = nearestWindow(p, size, over.x > over.y);
    vec2 frame = abs(window.xy) - window.zw;
    float opening = (window.z > 0.0 && p.y < size.y) ? max(frame.x, frame.y) : 1.0e3;
    add(max(max(abs(outside + 0.1) - 0.1, max(above, -p.y)), -opening), WOOD, 1.0, d, material, shade);
    bool door = (window.w > 1.0);
    add(max(opening, abs(outside + 0.12) - 0.03), door ? WOOD : GLASS, door ? 0.3 : 0.5, d, material, shade);
    float floors = min(abs(p.y - 0.25), min(abs(p.y - 2.95), abs(p.y - size.y + 0.05))) - 0.08;
    add(max(floors, max(outside + 0.1, p.y - size.y - 0.1)), WOOD, 0.45, d, material, shade);
    add(max(min(abs(q.x - 1.4), abs(p.z)) - 0.06, max(outside + 0.1, max(p.y - size.y, -p.y))), WOOD, 0.8, d, material, shade);
    add(max(abs(above - 0.05) - 0.11, max(over.x - 0.4, over.y - 0.45)), WOOD, 0.1, d, material, shade);
    add(box(p - vec3(0.5*size.x, 0.5*size.y + 1.9, -0.8), vec3(0.4, 0.5*size.y + 1.9, 0.4)), MASONRY, 0.15, d, material, shade);

    // Trees along the street, and cars
    vec3 t = X - vec3((floor(X.x/SPACING) + 0.5)*SPACING + 7.2, 0.0, 2.2);
    float crown = length((t - vec3(0.0, 4.6, 0.0))/vec3(1.0, 1.15, 1.0)) - 2.1 - 0.5*noise(1.3*X);
    add(crown, TREE, 0.5, d, material, shade);
    add(max(length(t.xz) - 0.2, abs(t.y - 1.7) - 1.8), WOOD, 0.2, d, material, shade);
    car(X - vec3(-26.0, 0.0, 7.0), 0.35, d, material, shade);
    car(X - vec3(9.0, 0.0, 7.0), 0.45, d, material, shade);
    car(vec3(-1.0, 1.0, 1.0)*(X - vec3(33.0, 0.0, 11.8)), 0.55, d, material, shade);

    // A picket fence
    float fence = max(abs(X.z - 0.3) - 0.05, max(abs(X.x) - 44.0, X.y - 0.95));
    add((fract(X.x/0.9) < 0.5 || abs(X.y - 0.6) < 0.1) ? fence : max(fence, 0.1), WOOD, 0.75, d, material, shade);
    return d;
}
`,
            render: `
// Color of the object (optional function)
vec3 structureColor(in vec3 X, in vec3 normal, in int material, in float shade)
{
    if (material == TREE) return vec3(0.045, 0.085, 0.02)*(0.8 + 0.8*noise(2.1*X));
    if (material == MASONRY) return vec3(0.36, 0.17, 0.12)*((fract(X.y/0.08) < 0.15) ? 1.3 : 1.0);
    if (material == STEEL)
    {
        if (shade < 0.1) return vec3(0.02);
        if (X.y > 0.98 && X.y < 1.34) return vec3(0.03, 0.035, 0.04);
        return (shade < 0.4) ? vec3(0.40, 0.03, 0.03) : (shade < 0.5) ? vec3(0.55, 0.55, 0.53) : vec3(0.05, 0.11, 0.28);
    }
    int n = houseAt(X.x);
    vec3 p = X - houseMiddle(n);
    vec4 window = nearestWindow(p, houseSize(n), abs(normal.x) > 0.5);
    if (material == GLASS)
    {
        vec2 f = abs(fract(vec2(window.x/window.z, window.y/window.w) + 0.5) - 0.5);
        return (f.x > 0.45 || f.y > 0.44) ? vec3(0.72) : vec3(0.03, 0.035, 0.04);
    }
    if (shade < 0.15) return ((n == 1) ? vec3(0.17, 0.07, 0.05) : vec3(0.085, 0.08, 0.078))*(0.75 + 0.5*step(0.12, fract(p.y/0.19)) + 0.5*noise(vec3(floor(p.xy/vec2(0.33, 0.19)), 3.0)));
    if (shade < 0.25) return vec3(0.12, 0.085, 0.06);
    if (shade < 0.4) return (n == 2) ? vec3(0.30, 0.03, 0.03) : vec3(0.05, 0.09, 0.14);
    if (shade < 0.95) return (X.z > 0.0) ? vec3(0.72) : mix(vec3(0.30, 0.20, 0.12), vec3(0.62, 0.58, 0.50), smoothstep(0.5, 0.8, shade));
    vec3 paint = (n == 0) ? vec3(0.70, 0.69, 0.66) : (n == 1) ? vec3(0.66, 0.55, 0.32) : (n == 2) ? vec3(0.36, 0.48, 0.55) : vec3(0.62, 0.62, 0.60);
    vec2 beside = abs(window.xy) - window.zw;
    if (window.z > 0.0 && max(beside.x, beside.y) < 0.13) return vec3(0.75);
    return paint*((fract(p.y/0.2) < 0.14) ? 0.62 : 1.0);
}

// Change the color of the ground (optional function)
void groundRemap(in vec3 X, in float time, inout vec3 albedo)
{
    float road = smoothstep(3.6, 3.4, abs(X.z - 9.3));
    vec3 asphalt = vec3(0.085)*(0.9 + 0.3*noise(1.3*X));
    if (abs(X.z - 9.3) < 0.07 && fract(X.x/5.0) < 0.5) asphalt = vec3(0.5, 0.42, 0.12);
    albedo = mix(albedo, asphalt, road);
    float path = smoothstep(0.75, 0.65, abs(X.z - 4.6));
    albedo = mix(albedo, vec3(0.38, 0.37, 0.35), path);
}
`
        })
    });
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
// A rocket launch
//////////////////////////////////////////////////////////////////////////////////////////////////////

{
    let { solver: grid, camera } = place([360, 288, 270], [160, 128, 120], { pos: [-80, 8, 134], tar: [7, 46, 0], fov: 50 });
    Presets.add('Rocket launch', {
        group: 'Space',
        description: 'The exhaust hits a wedge under the launch pad, which turns it aside, and boils the water sprayed there to protect the pad from the noise. Most of what you see is steam.',
        solver: Object.assign({}, solver, grid, {
            timestep: 1.0/48.0, pace: 24.0, max_time: 15.0, watch: [[5, 0, 0, 0], [7, 0, 5, 0], [9, 0, 18, 0], [11, 0, 42, 0], [13, 0, 76, 0], [15, 0, 118, 0]], wind_load: 0.0, start_label: 'Launch', start_paused: false, billows: 1.8, billow_contrast: 0.1, vorticity_scale: 0.15,
            fragments: { count: 0, from: [0.0, 13.6, 0.0], within: 2.4, start: [0.5, 2.4], speed: [3.0, 15.0], up: -0.4, drag: 0.03, lasts: 1.0, width: 0.35,
                         points: { glow: 3.0, size: 0.3, sheds: 0, more: [
                             { count: 900 },
                             { count: 700, from: [0.0, 42.0, 0.0], within: [2.7, 24.0, 2.7], start: [3.6, 9.0], speed: [0.2, 2.5], up: -1.0, drag: 0.02, lasts: 4.0, width: 0.5, color: [0.045, 0.045, 0.045], cools: 0.0 }] } }, // (ice)
            structure: { model: 'Rocket launch', size: [160, 96, 128], voxel: 1.0 }
        }),
        renderer: Object.assign({}, renderer, { sunLatitude: 7.0, sunLongitude: 205.0, turbidity: 3.5, clouds: 0.5, exposure: 0.8, highlights: 0.3, contrast: 1.25, groundColor: [0.20, 0.21, 0.12],
                                                colliderSpec: [0.10, 0.10, 0.10], colliderRoughness: 0.05 }),
        parameters: {},
        camera: camera,
        programs: programs({
            title: 'A rocket takes off',
            uniforms: `
// Rocket
uniform float ignition;       // {"name":"ignition", "label":"Engines start after (seconds)", "min":0.0, "max":10.0, "step":0.01, "default":1.6}
uniform float held;           // {"name":"held", "label":"It is held down for (seconds)", "min":0.0, "max":10.0, "step":0.01, "default":2.4}
uniform float climb;          // {"name":"climb", "label":"Acceleration (m/s²)", "min":0.5, "max":20.0, "step":0.01, "default":2.4}
uniform float exhaust_speed;  // {"name":"exhaust_speed", "label":"Speed of the exhaust (m/s)", "min":20.0, "max":250.0, "step":1.0, "default":150.0}
uniform float deluge;         // {"name":"deluge", "label":"Water sprayed on the pad", "min":0.0, "max":4.0, "step":0.01, "default":1.0}

const float DECK = 14.0;      // height of the launch pad

// Position relative to the bottom of its engines
vec3 fromRocket(in vec3 X, in float time)
{
    float t = max(0.0, time - ignition - held);
    return X - vec3(0.0, DECK + 1.2 + 0.5*climb*t*t*(1.0 + 0.02*t), 0.0);
}
`,
            defaults: { wind: 2.0, dust_lift: 0.35, dust_opacity: 0.25, dust_color: [0.62, 0.55, 0.45], burn_rate: 8.0, heat: 2200.0, soot: 0.15, cooling: 0.3,
                        smoke_opacity: 0.8, smoke_color: [0.97, 0.97, 0.975], glow: 0.25 },
            sources: `
    // Exhaust from the engines
    vec3 q = fromRocket(X, time);
    float across = length(q.xz);
    float width = max(2.1, 0.8*dL);
    float jet = smoothstep(ignition, ignition + 0.7, time)*smoothstep(width + 0.5*dL, width - 0.5*dL, across)*smoothstep(-12.0, -9.0, q.y)*step(q.y, 0.4);
    if (jet > 0.0)
    {
        float core = 1.0 - 0.3*min(1.0, across/width);
        v = mix(v, vec3(0.0, -exhaust_speed*core, 0.0), jet);
        T = mix(T, vec4(2500.0*core, 0.8, 1.0, 0.0), jet);
    }

    // The water boils where the exhaust meets it, which takes most of the heat away
    float wet = deluge*smoothstep(52.0, 30.0, abs(X.x))*smoothstep(24.0, 14.0, abs(X.z))*smoothstep(15.0, 9.0, X.y);
    float boiling = wet*timestep*5.0*smoothstep(60.0, 300.0, T.r)*(1.0 - jet);
    T.g += boiling*max(0.0, 1.6 - T.g);
    T.r = mix(T.r, min(T.r, 130.0), 1.0 - exp(-1.5*boiling));
`,
            object: `${addObject}
// The tower which supports the rocket until it leaves, and other things around the pad. See the scene "Nevada test house" for the meaning of the arguments
float structureSDF(in vec3 X, inout int material, inout float shade, inout float fuel)
{
    float d = 1.0e3;
    fuel = 0.0;

    // Lattice tower, 78 m high, with arms which carry cables and pipes
    vec3 p = X - vec3(0.0, 0.0, -13.5);
    vec2 a = abs(p.xz);
    float top = p.y - 78.0;
    float posts = max(abs(a.x - 3.5), abs(a.y - 3.5)) - 0.55;
    float side = max(a.x, a.y) - 3.5, along = min(a.x, a.y);
    float level = abs(fract(p.y/7.0) - 0.5)*7.0;
    float rings = max(abs(side) - 0.5, 3.5 - level - 0.5);
    float braces = max(abs(side) - 0.5, abs(abs(along) - level) - 0.45);
    add(max(min(posts, min(rings, braces)), max(top, -p.y)), STEEL, 0.5, d, material, shade);
    add(max(box(p - vec3(0.0, 39.0, 0.0), vec3(1.3, 39.0, 1.3)), 0.0), STEEL, 0.3, d, material, shade); // (the lift shaft)
    add(box(vec3(p.x, abs(p.y - 49.0) - 11.0, p.z - 6.3), vec3(1.0, 0.8, 4.2)), STEEL, 0.3, d, material, shade);
    add(max(length(p.xz) - 0.55, abs(p.y - 84.0) - 7.0), STEEL, 0.9, d, material, shade);

    // Masts, which attract any lightning
    vec3 m = vec3(abs(X.x) - 42.0, X.y, X.z + 36.0);
    add(max(length(m.xz) - 0.6, abs(m.y - 43.0) - 43.0), STEEL, 0.9, d, material, shade);

    // A water tank
    vec3 w = X - vec3(-62.0, 0.0, -42.0);
    add(length(w - vec3(0.0, 31.0, 0.0)) - 7.5, STEEL, 1.0, d, material, shade);
    add(max(length(w.xz) - 1.5 - 1.6*smoothstep(6.0, 0.0, w.y), abs(w.y - 13.0) - 13.0), STEEL, 1.0, d, material, shade);
    return d;
}
`,
            collider: `
float rocketDistance(in vec3 p)
{
    float r = length(p.xz);
    float tank = max(r - 2.6, abs(p.y - 25.5) - 23.5);
    float skirt = max(0.97*(r - 2.6 - 0.16*clamp(6.0 - p.y, 0.0, 5.0)), abs(p.y - 3.6) - 2.6);
    float bell = max(0.9*(r - mix(2.2, 1.2, clamp(p.y/2.0, 0.0, 1.0))), abs(p.y - 0.9) - 0.9);
    float fairing = max(0.95*(r - 2.6 - 0.25*clamp(p.y - 47.0, 0.0, 2.4)), abs(p.y - 53.0) - 6.0);
    float nose = (length(vec2(r, max(0.0, p.y - 59.0)*0.36)) - 3.2)*0.9;
    nose = max(nose, 58.9 - p.y);

    // Four fins
    vec2 a = abs(p.xz);
    float out_ = max(a.x, a.y), across = min(a.x, a.y);
    float fin = max(across - 0.16, max(0.72*(out_ - 2.6 - 3.0*clamp((9.0 - p.y)/7.0, 0.0, 1.0)), max(p.y - 9.0, 1.3 - p.y)));
    return min(min(min(tank, skirt), min(bell, fairing)), min(nose, fin));
}

// The pad stands on two walls, and has a hole in the middle for the exhaust
float padDistance(in vec3 X)
{
    vec3 q = abs(X);
    float slab = max(max(max(q.x - 15.0, q.z - 13.0), abs(X.y - DECK + 1.5) - 1.5), 4.6 - length(X.xz));
    float walls = max(max(q.x - 15.0, abs(q.z - 11.0) - 2.0), max(X.y - DECK + 1.0, -X.y));
    float wedge = max(max(q.z - 9.5, -X.y), 0.5*(X.y - 8.5*exp(-X.x*X.x/28.0)));
    return min(slab, min(walls, wedge));
}

float colliderDistance(in vec3 X, in float time)
{
    return min(rocketDistance(fromRocket(X, time)), padDistance(X));
}
`,
            render: `
// The brightest part of the flame, close to the engines, where the pressure of the exhaust goes up and down until it matches that of the air (optional function)
vec3 emissionAt(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T)
{
    vec3 q = fromRocket(fromCenter(wsP, L), time);
    float burning = smoothstep(ignition, ignition + 0.5, time);
    if (burning <= 0.0 || q.y > 0.6 || q.y < -22.0) return vec3(0.0);
    float width = 1.9 - 0.03*q.y;
    float core = smoothstep(width, 0.35*width, length(q.xz))*smoothstep(-22.0, -4.0, q.y)*smoothstep(0.6, 0.0, q.y);
    float diamonds = 0.7 + 0.9*pow(0.5 + 0.5*cos(2.0*PI*q.y/4.4), 5.0);
    return burning*core*diamonds*glow*0.5*blackbody(2700.0)/6.8e-5;
}

// Color of anything which can't be destroyed (optional function)
vec3 colliderColor(in vec3 X, in vec3 normal)
{
    vec3 p = fromRocket(X, uTime);
    if (rocketDistance(p) > 0.25) return vec3(0.40, 0.385, 0.36)*(0.85 + 0.3*noise(0.3*X) + 0.15*noise(2.0*X))*mix(0.45, 1.0, smoothstep(3.0, 13.0, length(X.xz)));
    if (p.y < 1.8) return vec3(0.16, 0.15, 0.14);
    float around = atan(p.z, p.x);
    if (p.y > 45.2 && p.y < 47.0) return vec3(0.05);                                  // between the stages
    if (p.y > 48.8 && p.y < 49.7) return vec3(0.02, 0.20, 0.24);                      // a band of color
    if (p.y > 31.0 && p.y < 36.0 && sin(2.0*around + 0.9) > 0.0) return vec3(0.04);   // painted so that films show whether it is turning
    if (length(p.xz) > 3.3) return vec3(0.02, 0.20, 0.24);                            // fins
    float frost = smoothstep(-0.3, 0.5, noise(vec3(1.3*around, 0.25*p.y, 3.0)) + 0.5*noise(vec3(5.0*around, 1.0*p.y, 7.0)));
    return mix(vec3(0.70, 0.70, 0.69), vec3(0.80, 0.82, 0.84), frost);
}

// Color of the object (optional function)
vec3 structureColor(in vec3 X, in vec3 normal, in int material, in float shade)
{
    return (shade > 0.95) ? vec3(0.62, 0.63, 0.63) : (shade > 0.8) ? vec3(0.50) : (shade < 0.4) ? vec3(0.22, 0.23, 0.24) : vec3(0.34, 0.13, 0.08);
}

// Change the color of the ground (optional function)
void groundRemap(in vec3 X, in float time, inout vec3 albedo)
{
    float n = noise(0.05*X) + 0.5*noise(0.13*X + 4.0);
    albedo = mix(albedo, vec3(0.42, 0.37, 0.28), smoothstep(0.0, 0.5, n)*0.6);
    vec2 q = abs(X.xz);
    float concrete = max(smoothstep(1.5, 0.0, length(X.xz) - 44.0), smoothstep(1.0, 0.0, max(q.y - 10.0, q.x - 95.0)));
    float road = smoothstep(0.8, 0.0, abs(X.x - 24.0*sin(0.012*X.z + 0.6) + 14.0) - 5.0)*step(20.0, X.z);
    vec3 paved = vec3(0.36, 0.35, 0.33)*(0.9 + 0.25*noise(0.4*X))*(abs(fract(X.x/6.0) - 0.5) > 0.485 || abs(fract(X.z/6.0) - 0.5) > 0.485 ? 0.75 : 1.0);
    albedo = mix(albedo, paved, max(concrete, 0.8*road));
    albedo *= mix(0.35, 1.0, smoothstep(0.0, 9.0, q.y)*0.5 + 0.5*smoothstep(10.0, 70.0, q.x)); // (soot from earlier launches)
}
`
        })
    });
}

})();
