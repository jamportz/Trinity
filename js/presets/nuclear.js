
// Nuclear explosions, simulated in SI units

(function() {

// Historical explosions, with their yields (in kilotons) and heights (in meters) according to:
//   Hiroshima and Nagasaki:  "Reassessment of the Atomic Bomb Radiation Dosimetry for Hiroshima and Nagasaki - DS02", RERF (2005)
//   the tests:               "United States Nuclear Tests", DOE/NV-209, and https://nuclearweaponarchive.org
// and the radius and depth of the craters which some of them left. (On hard ground, those of the largest two would have been smaller)
const BOMBS = {
    'Trinity':      { yield_kt: 21.0,    burst_height: 30.0,   crater: [40.0, 1.4], about: 'the first nuclear test, New Mexico, 16 July 1945' },
    'Hiroshima':    { yield_kt: 16.0,    burst_height: 600.0,  about: 'the bomb dropped on Hiroshima, 6 August 1945' },
    'Nagasaki':     { yield_kt: 21.0,    burst_height: 503.0,  about: 'the bomb dropped on Nagasaki, 9 August 1945' },
    'Ivy King':     { yield_kt: 500.0,   burst_height: 450.0,  about: 'the largest bomb without fusion, Enewetak Atoll, 16 November 1952' },
    'Ivy Mike':     { yield_kt: 10400.0, burst_height: 0.0,    crater: [950.0, 50.0], about: 'the first hydrogen bomb, Enewetak Atoll, 1 November 1952' },
    'Castle Bravo': { yield_kt: 15000.0, burst_height: 2.0,    crater: [1000.0, 76.0], about: 'the largest American test, Bikini Atoll, 1 March 1954' },
    'Tsar Bomba':   { yield_kt: 50000.0, burst_height: 4000.0, about: 'the largest explosion ever, Novaya Zemlya, 30 October 1961' }
};

const common = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// A nuclear explosion near the ground, in SI units (meters, seconds, Kelvin).
//
// The four advected fields are:
//    T.r:  temperature, relative to the undisturbed air at the same height (as in all scenes which use SI units)
//    T.g:  concentration of smoke from the fireball (vaporized debris, and nitrogen oxides made from hot air)
//    T.b:  concentration of dust lifted from the ground
//    T.a:  water content of the air, relative to that at the ground
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Fireball
uniform float yield_kt;       // {"name":"yield_kt", "hidden":true, "default":21.0}
uniform float burst_height;   // {"name":"burst_height", "hidden":true, "default":30.0}
uniform float crater_radius;  // {"name":"crater_radius", "hidden":true, "default":0.0}
uniform float crater_depth;   // {"name":"crater_depth", "hidden":true, "default":0.0}
uniform float roughness;      // {"name":"roughness", "label":"Unevenness", "min":0.0, "max":0.5, "step":0.01, "default":0.08}
uniform float cooling;        // {"name":"cooling", "label":"Heat lost by radiation", "min":0.0, "max":4.0, "step":0.01, "default":1.0}

// Ground and air
uniform float dust_lift;      // {"name":"dust_lift", "label":"Dust lifted by wind", "min":0.0, "max":4.0, "step":0.01, "default":1.0}
uniform float crater_soil;    // {"name":"crater_soil", "label":"Soil from craters", "min":0.0, "max":20.0, "step":0.1, "default":6.0}
uniform float dust_weight;    // {"name":"dust_weight", "label":"Weight of dust", "min":0.0, "max":4.0, "step":0.01, "default":0.3}
uniform float humidity;       // {"name":"humidity", "label":"Humidity", "min":0.0, "max":1.0, "step":0.01, "default":0.35}

// Appearance
uniform float smoke_opacity;  // {"name":"smoke_opacity", "label":"Thickness of smoke", "min":0.0, "max":2.0, "step":0.01, "default":0.5}
uniform float hot_gas;        // {"name":"hot_gas", "label":"Thickness of hot gas", "min":0.0, "max":1.0, "step":0.01, "default":0.05}
uniform float dust_opacity;   // {"name":"dust_opacity", "label":"Thickness of dust", "min":0.0, "max":2.0, "step":0.01, "default":0.3}
uniform vec3 smoke_color;     // {"name":"smoke_color", "label":"Color of smoke", "default":[0.90, 0.78, 0.66]}
uniform vec3 dust_color;      // {"name":"dust_color", "label":"Color of dust", "default":[0.95, 0.87, 0.75]}

const float STEFAN_BOLTZMANN = 5.67e-8;

float scale;            // size relative to a 21 kiloton explosion
float fireball_radius;  // eventual radius of the fireball
float start_time;       // the simulation starts this long after the detonation,
float start_radius;     // when the shock wave has this radius

void init()
{
    scale = pow(yield_kt/21.0, 1.0/3.0);
    fireball_radius = 57.0*pow(yield_kt, 0.4);
    start_radius = scale*clamp(0.17*burst_height/scale, 120.0, 130.0); // (later for explosions high up, which need more space)
    start_time = 3.26e-3*scale*pow(start_radius/(59.0*scale), 2.5);
}

// Extinction of light (of each color) by gas from the fireball, per meter.
// Air hotter than about 7000 K is an opaque plasma. Once it has cooled below that, it becomes almost transparent, so that we see into the
// hotter gas further inside. What is left is mostly nitrogen dioxide, which is brown because it absorbs blue light the most (but it
// falls apart in the hottest gas). Then the vaporized debris condenses into smoke.
vec3 fireballExtinction(in vec4 T)
{
    float kelvin = uAirTemperature + T.r;
    float smoke = max(0.0, T.g)*smoothstep(0.01, 0.15, T.g); // (its edges are sharper than the grid can resolve)
    vec3 hot = hot_gas*mix(vec3(0.4, 0.8, 1.8), vec3(1.0), smoothstep(3500.0, 6000.0, kelvin));
    vec3 color = mix(hot, vec3(1.0), smoothstep(2500.0, 1000.0, kelvin));
    return smoke_opacity*(smoke*color + smoothstep(5000.0, 9000.0, kelvin));
}

// Position relative to ground zero
vec3 fromGroundZero(in vec3 wsP, in vec3 L)
{
    return wsP - vec3(0.5*L.x, 0.0, 0.5*L.z);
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
// The undisturbed atmosphere
//////////////////////////////////////////////////////////////////////////////////////////////////////

void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(0.0);
    T = vec4(0.0, 0.0, 0.0, exp(-wsP.y/2300.0));
}

//////////////////////////////////////////////////////////////////////////////////////////////////////
// State of the gas at the start of the blast (optional function). If this exists then the full equations of compressible
// gas dynamics are solved for the first "blast_duration" seconds.
//
// Here the shock wave has already expanded far enough for the grid to resolve it. Its state is that of an ideal point explosion, as
// worked out by G.I. Taylor and L. Sedov during the war. Taylor used his solution to deduce the (secret)
// yield of the Trinity test from the radius of the shock in published photographs.
//////////////////////////////////////////////////////////////////////////////////////////////////////

void initial_blast(in vec3 wsP, in vec3 L, in float dL,
                   inout float pressure,   // (defaults to that of the undisturbed air, in Pascals)
                   inout float density,    // (likewise, in kg/m^3)
                   inout vec3 v, inout vec4 T)
{
    // If the shock has already hit the ground, its reflection has caught up with it, and the two have merged into a hemisphere
    float center = groundLevel(vec2(0.0)) + burst_height*smoothstep(0.7, 1.3, burst_height/start_radius);
    vec3 r = fromGroundZero(wsP, L) - vec3(0.0, center, 0.0);
    vec3 dir = r/max(1.0e-3, length(r));
    float detail = clamp(0.15*start_radius/dL, 2.0, 12.0); // (only as much as the grid can resolve)
    float R = start_radius*(1.0 + roughness*(0.5*noise(2.3*dir + 1.7) + 0.5*noise(detail*dir + 7.3)));
    float s = length(r)/R;
    float inside = smoothstep(1.0 + 0.5*dL/R, 1.0 - 0.5*dL/R, s);
    s = min(s, 1.0);

    float speed = 0.4*start_radius/start_time;  // of the shock
    pressure = mix(pressure, 0.833*density*speed*speed*(0.37 + 0.63*pow(s, 9.0)), inside);
    v = inside*dir*speed*(0.714*s + 0.119*pow(s, 9.17));
    density *= mix(1.0, max(0.35, 6.0*pow(s, 15.0)), inside); // (real air gets less hot, as its molecules break up, so the center is not so empty)
    T.g = smoothstep(0.90, 0.80, s)*inside; // (the vaporized bomb, and everything near it. Around that is a shell of clear air, which is too cold to glow once it has expanded)

    // None of this is perfectly even. Small differences grow, as the hot gas gets pushed around
    float uneven = fbm(r/(0.13*start_radius) + 3.0*noise(r/(0.3*start_radius)));
    uneven += 0.5*noise(r/(0.008*start_radius));
    T.g *= clamp(0.8 + 1.5*uneven, 0.15, 1.6);
    density *= 1.0 + 0.15*clamp(uneven, -1.0, 1.0)*T.g;
}
`;

const inject = `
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
    vec3 X = fromGroundZero(wsP, L);

    // Vaporized debris mixes with the hottest air
    T.g = max(T.g, smoothstep(9000.0, 14000.0, T.r));

    // The fireball loses heat by radiating like a black body, as far as its light can escape. So its surface darkens first, while the inside stays
    // hot. Then turbulence tears the crust open, and brings up more hot gas. Dividing the power radiated by the heat capacity gives
    // dT/dt = -k T^5, which can be solved exactly over a short time. Nothing hotter than 8000 K is visible from outside, as
    // the air around it becomes opaque.
    if (T.r > 300.0)
    {
        // (radiation evens out the temperature of the plasma)
        if (T.r > 9000.0) T.r = 9000.0 + (T.r - 9000.0)*exp(-4.0*timestep/scale);

        float crust = max(2.0*uDL, L.x/80.0); // (and at least as thick as the grid can resolve)
        float escapes = 4.0*openness(wsP)*cooling*STEFAN_BOLTZMANN/(3.5*airPressure(wsP.y)*max(1.0, pressure_ratio));
        const float hottest = 8000.0;
        for (int n=0; n<4; ++n)
        {
            float absorbs = dot(fireballExtinction(T), vec3(1.0/3.0)) + dust_opacity*max(0.0, T.b);
            float k = escapes*min(absorbs, 1.0/crust)*0.25*timestep;
            k *= 1.0 + 2.0*smoothstep(5000.0, 8000.0, T.r); // (the surface of the plasma is thinner than the grid can resolve, so loses more than this)
            if (T.r > hottest) T.r *= exp(-k*pow(hottest, 4.0));
            else T.r = pow(pow(T.r, -4.0) + 4.0*k, -0.25);
        }
    }

    // Strong winds along the ground lift dust: outwards behind the shock wave, then inwards below the rising fireball
    float layer = max(1.5*dL, 12.0);
    float height = X.y - groundLevel(X.xz); // (above the ground, which is not flat in all scenes)
    if (height > 0.0 && height < layer)
    {
        float wind = length(v.xz);
        float patches = 1.0 + 0.9*noise(vec3(X.x, 0.0, X.z)/45.0) + 0.6*noise(vec3(X.x, 9.0, X.z)/17.0);
        float edge = smoothstep(0.49*L.x, 0.40*L.x, length(X.xz));
        Tinflow.b += dust_lift*0.02*max(0.0, wind - 12.0)*max(0.0, patches)*edge*(12.0/layer)*max(0.0, 1.0 - 0.5*T.b);

        // So does digging a crater
        if (crater_depth > 5.0)
        {
            float digging = 1.5e-3*crater_radius; // (how long it takes)
            Tinflow.b += crater_soil*exp(-time/digging)/digging*smoothstep(1.0, 0.7, length(X.xz)/crater_radius)*max(0.0, 1.0 - 0.15*T.b);
        }
    }
}
`;

const influence = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Forces, and density of the gas
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Density relative to the undisturbed air at the same height (optional function).
// Hot gas is light, so is easily pushed around by pressure. Dust makes it heavier.
float fluidDensity(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T, in vec3 medium)
{
    float ambient = airTemperature(wsP.y);
    return max(0.1, ambient/(ambient + max(T.r, -50.0)) + dust_weight*T.b);
}

vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density at current voxel
{
    // Buoyancy, i.e. the difference between gravity and the pressure gradient which supports the undisturbed air.
    // The gas is not perfectly uniform, and the slight variations in its density grow into billows.
    float lift = uGravity*(1.0/fluidDensity(wsP, time, L, dL, T, medium) - 1.0);
    if (abs(lift) > 0.5)
    {
        vec3 X = fromGroundZero(wsP, L);
        lift *= 1.0 + 2.0*roughness*fbm(X/(0.06*L.y) - vec3(0.0, 0.2*time, 0.0));
    }
    return vec3(0.0, lift, 0.0);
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

float dustExtinction(in vec4 T)
{
    return dust_opacity*max(0.0, T.b)*smoothstep(0.01, 0.15, T.b)*smoothstep(3500.0, 2500.0, T.r); // (it evaporates)
}

vec3 temperatureToEmission(in vec4 T)
{
    // The sun covers a solid angle of 6.8e-5 steradians, so its surface is this much brighter than the light it gives us
    float kelvin = uAirTemperature + T.r;
    if (kelvin < 800.0) return vec3(0.0);
    return (fireballExtinction(T) + dustExtinction(T))*blackbody(kelvin)/6.8e-5;
}

// Specify the medium density (extinction) and albedo in terms of the advected fields (optional function)
void mediumFromFields(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T,
                      inout vec3 medium, inout vec3 mediumAlbedo)
{
    vec3 smoke = fireballExtinction(T);
    float dust = dustExtinction(T);

    // (the dust spreads out of sight, but the simulation ends before that)
    vec3 X = abs(fromGroundZero(wsP, L));
    dust *= smoothstep(0.495*L.x, 0.40*L.x, max(X.x, X.z));

    // Water condenses where the air is cooled below its dew point, by rising
    float celsius = clamp(airTemperature(wsP.y) + T.r - 273.15, -80.0, 200.0);
    float ground = uAirTemperature - 273.15;
    float saturation = exp(17.27*celsius/(celsius + 237.3) - 17.27*ground/(ground + 237.3) + wsP.y/8000.0);
    float water = 0.3*max(0.0, humidity*T.a - saturation);

    // (gas which is hot enough to glow absorbs light rather than scattering it)
    float cold = smoothstep(2200.0, 1000.0, T.r);

    medium = smoke + dust + water;
    mediumAlbedo = (cold*(smoke*smoke_color + dust*dust_color) + water*vec3(0.99))/max(medium, vec3(1.0e-9));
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

//////////////////////////////////////////////////////////////////////////////////////////////////////
// Explosions of any size
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Blast waves of different yields look the same, once distances and times are divided by the cube root of the yield. But the cloud rises at
// the speed of a bubble, which depends on gravity. So these are the settings for one of the explosions listed above, given those which suit
// 21 kilotons near the ground:
//   size:          of the domain, in meters
//   stretch, core: make the voxels larger towards the sides (optional, see Solver.defaults)
//   smallest:      size of the domain at the start, as a fraction of that (it grows quickly, over the time "growing")
//   blast:         how long to solve for the shock wave, in seconds
//   spreading:     time in which the domain doubles in size, as it follows the cloud
//   timestep:      the longest, in seconds
//   duration:      when to stop, in seconds (optional)
//   camera:        position and target relative to ground zero, in meters
//   clarity:       (returned) how much clearer the air should be, for the largest to be visible from so far away
//   closeness:     if more than zero, the largest explosions are seen from closer than this, to keep their surroundings recognizable
// and the same settings are used for explosions high up, except that the domain is larger if necessary.
function fit(name, { N, size, stretch, core, smallest, growing, blast, spreading, timestep, duration, camera, closeness })
{
    stretch = stretch || [1.0, 1.0, 1.0];
    let { yield_kt, burst_height, crater } = BOMBS[name];
    let scale = Math.cbrt(yield_kt/21.0);
    let extent = Math.pow(scale, (scale > 1.0) ? 1.0 - (closeness || 0.0) : 1.0);
    let slower = Math.pow(yield_kt/21.0, 0.2);          // (the size of the fireball increases with the yield to the power of 0.4)
    let height = burst_height/scale;
    let start = Math.min(130.0, Math.max(120.0, 0.17*height)); // (as in the "common" program)
    let tall = size*N[1]*stretch[1]/(N[0]*stretch[0]);
    let larger = Math.max(1.0, (height + 420.0)*scale/(tall*extent));
    let first = Math.min(1.0, Math.max(smallest/larger, (height + 2.3*start)*scale/(tall*larger*extent)));
    let round = x => Number(x.toPrecision(4));
    size *= larger;
    let center = 0.5*size*extent;
    let place = ([x, y, z]) => [center + x*extent*larger, y*extent*larger, center + z*extent*larger].map(round);
    return {
        solver: {
            Nx: N[0], Ny: N[1], Nz: N[2], voxel_size: round(size*extent/(N[0]*stretch[0])), stretch: stretch, ...(core ? { core: core } : {}), explosion: name,
            // (each step is shown for 1/12 s, see Trinity.advance_film, so this starts off in slow motion)
            timestep: round(timestep*slower), timestep_start: round(0.0014*scale), timestep_growth: 0.07,
            growth_time: round(spreading*larger*extent/slower), growth_power: 1.0, early_scale: round(first), early_time: round(growing*larger*larger*extent),
            blast_duration: round(blast*extent + Math.max(0.0, height - 200.0)/350.0*scale), max_time: duration ? round(duration*slower) : 0.0, start_paused: true, start_label: 'Detonate'
        },
        parameters: { yield_kt: yield_kt, burst_height: burst_height, crater_radius: crater ? crater[0] : 0.0, crater_depth: crater ? crater[1] : 0.0 },
        camera: { pos: place(camera.pos), tar: place(camera.tar), near: 1.0, far: 1.0e6, fov: 38.0 },
        clarity: Math.pow(Math.max(1.0, extent), 0.8)
    };
}

// Good places to look at each city from, for 21 kilotons
const VIEWS = {
    'new-york':      [-900.0, 620.0, 3700.0],
    'london':        [3500.0, 480.0, 1000.0],
    'hong-kong':     [-500.0, 560.0, -3200.0],
    'paris':         [-3900.0, 480.0, 1100.0],
    'tokyo':         [-1300.0, 560.0, 3700.0],
    'chicago':       [3300.0, 520.0, -1700.0],
    'san-francisco': [2700.0, 560.0, -2700.0],
    'dubai':         [2600.0, 620.0, 2600.0],
    'shanghai':      [-3100.0, 560.0, 1500.0],
    'sydney':        [1900.0, 480.0, -3000.0],
    'singapore':     [3100.0, 480.0, 1700.0]
};

/** Add a scene, which starts off with one of the explosions but can be given any of the others */
function add(name, explosion, suits, preset)
{
    let complete = (other, structure=preset.solver.structure) => {
        let view = structure && VIEWS[structure.city];
        let fitted = fit(other, view ? Object.assign({}, suits, { camera: { pos: view, tar: suits.camera.tar } }) : suits);
        if (preset.renderer.sea) Object.assign(fitted.parameters, { crater_radius: 0.0, crater_depth: 0.0 }); // (the water closes over it)
        return Object.assign({}, preset, {
            solver: Object.assign({}, fitted.solver, preset.solver),
            parameters: Object.assign({}, preset.parameters, fitted.parameters),
            bomb: fitted.parameters,
            // (with the sun to the left of the camera, and behind it. After sunset, the last of the light is behind the city instead)
            renderer: Object.assign({}, preset.renderer, { turbidity: Number((preset.renderer.turbidity/fitted.clarity).toPrecision(2)), air: Number((preset.renderer.air/Math.pow(fitted.clarity, 0.7)).toPrecision(2)) },
                                    view ? { sunLongitude: (Math.round(Math.atan2(view[2], view[0])*180.0/Math.PI) + ((preset.renderer.sunLatitude < 0.0) ? 515 : 295)) % 360 } : {}),
            camera: fitted.camera
        });
    };
    Presets.add(name, Object.assign(complete(explosion), { explosions: BOMBS, explode: complete }));
}

const appearance = {
    extinctionScale: 0.0, emissionScale: 0.0, anisotropy: 0.3, shadow_steps: 5,
    sky: 'atmosphere', skyColor: [1.0, 1.0, 1.0], sunColor: [1.1, 1.0, 0.88], sunPower: 0.0, turbidity: 6.0, air: 1.0,
    tonemapper: 'filmic', exposure: 0.7, auto_exposure: true, highlights: 0.7, saturation: 1.2, contrast: 1.2, bloom: 0.06,
    ground: true, show_bounds: false
};

const physics = {
    detail: 4, billows: 1.9, billow_contrast: 0.35, heat_smoothing: 0.1, vorticity_scale: 0.05, pressure_cycles: 2, si_units: true,
    solid_floor: true, use_medium: false, ambient_inflow: true,
    channels: ['temperature', 'smoke', 'dust', 'water']
};

add('Trinity', 'Trinity',
    { N: [144, 176, 144], size: 740.0, stretch: [1.713, 1.261, 1.713], core: [0.6, 0.8, 0.6], smallest: 0.6, growing: 0.06, blast: 0.65, spreading: 8.0, timestep: 0.125, duration: 45.0, camera: { pos: [0.0, 45.0, 700.0], tar: [0.0, 188.0, 0.0] } },
    {
        group: 'Nuclear',
        description: 'The first nuclear test: 21 kilotons, on a 30 m tower in the New Mexico desert, 16 July 1945. Or try one of the others in the same place.',
        solver: Object.assign({}, physics, { max_timesteps: 100000, air_pressure: 8.5e4, air_temperature: 295.0 }),
        renderer: Object.assign({}, appearance, { sunLatitude: 28.0, sunLongitude: 155.0, turbidity: 3.0, exposure: 1.3, contrast: 1.55, mountains: true, bushes: 0.8, groundColor: [0.40, 0.31, 0.22] }),
        parameters: {},
        programs: { common, initial, inject, influence, collide, render }
    });

add('Bikini Atoll', 'Castle Bravo',
    { N: [160, 144, 160], size: 704.0, stretch: [1.571, 1.27, 1.571], core: [0.65, 0.8, 0.65], smallest: 0.5, growing: 0.06, blast: 1.0, spreading: 10.0, timestep: 0.125, duration: 60.0, camera: { pos: [0.0, 24.0, 1080.0], tar: [0.0, 235.0, 0.0] } },
    {
        group: 'Nuclear',
        description: 'A hydrogen bomb in the Pacific: 15 megatons, on a reef, at dawn on 1 March 1954. The air is warm and damp, so the shock wave and the rising cloud leave fog behind.',
        solver: Object.assign({}, physics, { max_timesteps: 100000, air_pressure: 1.01e5, air_temperature: 300.0 }),
        renderer: Object.assign({}, appearance, { sunLatitude: 8.0, sunLongitude: 178.0, turbidity: 16.0, clouds: 0.3, exposure: 1.6, contrast: 1.6, sea: true, groundColor: [0.10, 0.16, 0.17] }),
        parameters: { humidity: 0.8, dust_color: [0.80, 0.77, 0.70], dust_opacity: 0.1 },
        programs: { common, initial, inject, influence, collide, render }
    });

//////////////////////////////////////////////////////////////////////////////////////////////////////
// The same thing over a city
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Insert some code after a given line of a program
function insert(program, line, code)
{
    let i = program.indexOf(line);
    if (i < 0) throw new Error('missing line: ' + line);
    i += line.length;
    return program.slice(0, i) + code + program.slice(i);
}

// Replace part of a program
function replace(program, old, code)
{
    if (!program.includes(old)) throw new Error('missing code: ' + old);
    return program.replace(old, () => code);
}

// (here the air is dry, since the smoke from fires needs one of the four fields)
const cityCommon = replace(insert(replace(common, /uniform float humidity;.*\n/.exec(common)[0], ''), '"default":0.3}\n', `
// City
uniform float building_dust;  // {"name":"building_dust", "label":"Dust from falling buildings", "min":0.0, "max":4.0, "step":0.01, "default":1.0}
uniform float fire_heat;      // {"name":"fire_heat", "label":"Heat of fires", "min":0.0, "max":4.0, "step":0.01, "default":1.0}
uniform float fire_smoke;     // {"name":"fire_smoke", "label":"Smoke from fires", "min":0.0, "max":4.0, "step":0.01, "default":1.0}
uniform vec3 soot_color;      // {"name":"soot_color", "label":"Color of smoke from fires", "default":[0.30, 0.27, 0.25]}
`), 'T.a:  water content of the air, relative to that at the ground', 'T.a:  concentration of smoke from burning buildings');

const cityInitial = replace(initial, 'vec4(0.0, 0.0, 0.0, exp(-wsP.y/2300.0))', 'vec4(0.0)');

const cityRender = replace(replace(render, /    \/\/ Water condenses where[^]*?saturation\);\n/.exec(render)[0], `    // Smoke from burning buildings
    float soot = smoke_opacity*max(0.0, T.a)*smoothstep(0.005, 0.08, T.a);
`), `    medium = smoke + dust + water;
    mediumAlbedo = (cold*(smoke*smoke_color + dust*dust_color) + water*vec3(0.99))/max(medium, vec3(1.0e-9));`,
`    medium = smoke + dust + soot;
    mediumAlbedo = cold*(smoke*smoke_color + dust*dust_color + soot*soot_color)/max(medium, vec3(1.0e-9));`);

const cityInject = insert(inject, '    vec3 X = fromGroundZero(wsP, L);\n', `
    // The state of the buildings here: (solid fraction, fraction which just turned to dust, fire)
    vec4 city = sampleStructure(X);

    // Buildings slow down the wind
    v /= 1.0 + 0.02*city.r*length(v)*timestep;

    // They turn to dust as they fall, and fires heat the air and fill it with smoke. None of this is even
    if (city.g + city.b > 0.0)
    {
        float lumps = max(0.1, 1.0 + 1.8*fbm(vec3(X.x, X.y - 9.0*time, X.z)/16.0));
        T.b += 5.0*building_dust*lumps*city.g*max(0.0, 1.0 - 0.1*T.b);
        Tinflow.r += fire_heat*900.0*lumps*city.b*max(0.0, 1.0 - T.r/1400.0);
        Tinflow.a += 0.35*fire_smoke*lumps*city.b;
    }
`).replace('dust_lift*0.02*', 'dust_lift*0.006*');

const overCity = { N: [176, 144, 176], size: 3168.0, stretch: [2.25, 1.6, 2.25], core: [0.6, 0.7, 0.6], smallest: 0.45, growing: 1.2, blast: 3.6, spreading: 40.0, timestep: 0.125, duration: 80.0,
                   camera: { pos: [-1254.0, 420.0, 1696.0], tar: [0.0, 390.0, 0.0] }, closeness: 0.4 };
const city = {
        group: 'Nuclear',
        description: 'What one of these bombs would do to a city. The shock wave, falling buildings, dust and fires are all simulated.',
        solver: Object.assign({}, physics, {
            max_timesteps: 100000, air_pressure: 1.013e5, air_temperature: 293.0, billow_size: 4.0,
            structure: { city: 'new-york', width: 6000, voxel: 4.0 }, fire_speed: 3.0, always_label: true,
            channels: ['temperature', 'smoke', 'dust', 'soot']
        }),
        renderer: Object.assign({}, appearance, { sunLatitude: 20.0, sunLongitude: 205.0, sunColor: [1.15, 1.0, 0.82], turbidity: 2.1, air: 0.5, clouds: 0.6, groundColor: [0.27, 0.27, 0.22], exposure: 1.8, highlights: 0.5, saturation: 1.2, contrast: 1.6, bloom: 0.05 }),
        parameters: { dust_color: [0.72, 0.64, 0.54], dust_weight: 0.04 },
        programs: { common: cityCommon, initial: cityInitial, inject: cityInject, influence, collide, render: cityRender }
};
add('City', 'Trinity', overCity, city);

add('City at night', 'Trinity', overCity, Object.assign({}, city, {
        description: 'The same thing in Hong Kong after sunset, where the fireball is the only light which is left.',
        solver: Object.assign({}, city.solver, { structure: Object.assign({}, city.solver.structure, { city: 'hong-kong' }) }),
        renderer: Object.assign({}, city.renderer, { sunLatitude: -8.0, skyColor: [0.80, 1.0, 1.35], sunColor: [1.0, 1.0, 1.0], lights: 0.8, turbidity: 3.0, air: 0.6, clouds: 0.3, exposure: 0.6, highlights: 0.55, bloom: 0.08 })
}));

})();
