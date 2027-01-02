// Two vortex rings which run into each other

(function() {

const common = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Two smoke rings collide, in SI units (meters and seconds).
//
// Each ring carries itself along. When they meet, each stretches the other into a wide, thin disc, until their edges become wavy, touch and join up into a wreath of small
// rings. This was first done in water, with colored dye, by Lim and Nickels (Nature 357, 225, 1992).
//
// The advected fields are:
//    T.g:  concentration of the first color
//    T.b:  concentration of the second
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Rings
uniform float speed;          // {"name":"speed", "label":"Speed of each (m/s)", "min":0.0, "max":1.0, "step":0.01, "default":0.3}
uniform float radius;         // {"name":"radius", "label":"Radius (m)", "min":0.03, "max":0.3, "step":0.001, "default":0.105}
uniform float thickness;      // {"name":"thickness", "label":"Thickness (m)", "min":0.01, "max":0.08, "step":0.001, "default":0.022}
uniform float apart;          // {"name":"apart", "label":"Distance between them (m)", "min":0.1, "max":0.7, "step":0.01, "default":0.44}
uniform float offset;         // {"name":"offset", "label":"How far off center they meet (m)", "min":0.0, "max":0.3, "step":0.001, "default":0.0}
uniform float waviness;       // {"name":"waviness", "label":"Waviness at the start", "min":0.0, "max":0.2, "step":0.001, "default":0.018}

// Appearance
uniform float opacity;        // {"name":"opacity", "label":"Thickness of the smoke", "min":0.0, "max":400.0, "step":0.1, "default":130.0}
uniform vec3 first_color;     // {"name":"first_color", "label":"First color", "default":[0.98, 0.30, 0.10]}
uniform vec3 second_color;    // {"name":"second_color", "label":"Second color", "default":[0.10, 0.42, 0.98]}

const float PI = 3.141592653589793;

void init() {}

vec3 fromCenter(in vec3 wsP, in vec3 L) { return wsP - 0.5*L; }

// A point on one of the rings (side is -1 for the one on the left, or 1), given the angle around it
vec3 ringAt(in float angle, in float side)
{
    float k = side*1.7 + 4.0;
    float wave = sin(5.0*angle + k) + 0.8*sin(9.0*angle + 2.3*k) + 0.9*sin(13.0*angle + 4.1*k) + 0.7*sin(18.0*angle + 5.9*k);
    float bend = sin(7.0*angle + 3.1*k) + 0.9*sin(11.0*angle + 1.3*k) + 0.8*sin(16.0*angle + 2.9*k);
    float r = radius*(1.0 + 0.5*waviness*wave);
    return vec3(0.5*side*apart + 0.5*radius*waviness*bend, r*cos(angle) + 0.5*side*offset, r*sin(angle));
}
`;

const initial = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The rings at the start
//////////////////////////////////////////////////////////////////////////////////////////////////////

// The flow around a ring, from the Biot-Savart law
vec3 flowAround(in vec3 X, in float side)
{
    float circulation = -side*4.0*PI*radius*speed/(log(8.0*radius/thickness) - 0.25);
    vec3 sum = vec3(0.0);
    const int PARTS = 72;
    vec3 a = ringAt(0.0, side);
    for (int n=ZERO; n<PARTS; ++n)
    {
        vec3 b = ringAt(2.0*PI*float(n + 1)/float(PARTS), side);
        vec3 r = X - 0.5*(a + b);
        sum += cross(b - a, r)/pow(dot(r, r) + thickness*thickness, 1.5);
        a = b;
    }
    return circulation/(4.0*PI)*sum;
}

void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    vec3 X = fromCenter(wsP, L);
    v = flowAround(X, -1.0) + flowAround(X, 1.0);
    T = vec4(0.0);
    for (int n=0; n<2; ++n)
    {
        float side = (n == 0) ? -1.0 : 1.0;
        float angle = atan(X.z, X.y - 0.5*side*offset);
        float amount = smoothstep(1.55*thickness + 0.5*dL, 1.55*thickness - 0.5*dL, distance(X, ringAt(angle, side)));
        if (n == 0) T.g = amount; else T.b = amount;
    }
}
`;

const inject = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Nothing is added later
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
{}
`;

const influence = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// There are no forces: the smoke weighs as much as the air
//////////////////////////////////////////////////////////////////////////////////////////////////////

vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density at current voxel
{
    return vec3(0.0);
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
    return 1.0e6; // none
}
`;

const render = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the appearance of the smoke
//////////////////////////////////////////////////////////////////////////////////////////////////////

vec3 temperatureToEmission(in vec4 T) { return vec3(0.0); }

// Specify the medium density (extinction) and albedo in terms of the advected fields (optional function)
void mediumFromFields(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T,
                      inout vec3 medium, inout vec3 mediumAlbedo)
{
    vec2 amount = max(vec2(0.0), T.gb);
    float total = amount.x + amount.y;
    medium = vec3(opacity*total*smoothstep(0.0, 0.06, total));
    mediumAlbedo = (amount.x*first_color + amount.y*second_color)/max(total, 1.0e-6);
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

const SIZE = [112, 160, 160], VOXEL = 0.0075;
const place = p => p.map((x, a) => 0.5*SIZE[a]*VOXEL + x);

Presets.add('Colliding rings', {
    group: 'Experiments',
    description: 'Two smoke rings run into each other. They spread out into a disc, whose edge breaks up into a wreath of smaller rings.',
    solver: {
        Nx: SIZE[0], Ny: SIZE[1], Nz: SIZE[2], voxel_size: VOXEL,
        timestep: 1.0/60.0, pace: 30.0, max_timesteps: 100000, max_time: 7.0, start_paused: true,
        detail: 4, billows: 0.0, billow_contrast: 0.0, vorticity_scale: 0.0, pressure_cycles: 2, si_units: false, scale_bar: false,
        solid_floor: false, use_medium: false, ambient_inflow: true,
        channels: [null, 'first', 'second', null]
    },
    renderer: {
        extinctionScale: 0.0, emissionScale: 0.0, anisotropy: 0.1, multiple_scattering: 1.0, shadow_steps: 5,
        sky: 'uniform', skyColor: [0.006, 0.007, 0.010], sunColor: [1.0, 0.97, 0.92], sunPower: 0.5, sunLatitude: 42.0, sunLongitude: 62.0, ground: false,
        tonemapper: 'filmic', auto_exposure: false, exposure: 1.5, highlights: 0.5, saturation: 1.25, contrast: 1.35, bloom: 0.03, show_bounds: false
    },
    parameters: {},
    camera: { pos: place([1.19, 0.525, 1.31]), tar: place([0.0, 0.0, 0.0]), near: 0.005, far: 1.0e3, fov: 38.0 },
    programs: { common, initial, inject, influence, collide, render }
});

})();
