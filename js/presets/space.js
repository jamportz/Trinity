// Things which happen a long way from here

(function() {

const common = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// An exploding star. Distances are in light years, and each second stands for about a century.
//
// Its layers are thrown out at thousands of kilometers per second, and sweep up the thin gas around it. As that slows them down, the heavy gas behind
// pushes through the light gas in front (a Rayleigh-Taylor instability), and breaks up into fingers and filaments.
//
// What drives this is the deceleration of the shell, which in its own frame acts like gravity pointing outwards. So that is how it is done here,
// while the gas in the middle expands at the rate which keeps the shell where it should be.
//
// The four advected fields are:
//    T.r:  energetic particles from the middle, which make the whole inside glow
//    T.g:  concentration of hydrogen (the outer layers of the star)
//    T.b:  concentration of oxygen and sulfur (the middle)
//    T.a:  concentration of the heaviest elements (the core)
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Explosion
uniform float size;            // {"name":"size", "label":"Size at the end (light years)", "min":1.0, "max":4.8, "step":0.01, "default":2.7}
uniform float brake;           // {"name":"brake", "label":"Time to slow down (s)", "min":0.1, "max":4.0, "step":0.01, "default":0.5}
uniform float instability;     // {"name":"instability", "label":"Instability", "min":0.0, "max":20.0, "step":0.01, "default":2.5}
uniform float heaviness;       // {"name":"heaviness", "label":"Density of the shell", "min":1.0, "max":30.0, "step":0.01, "default":9.0}
uniform float lumps;           // {"name":"lumps", "label":"Unevenness", "min":0.0, "max":1.0, "step":0.01, "default":0.25}
uniform float shape;           // {"name":"shape", "label":"Random shape", "min":0.0, "max":100.0, "step":1.0, "default":7.0}

// Light
uniform vec3 hydrogen_color;   // {"name":"hydrogen_color", "label":"Hydrogen", "default":[1.0, 0.22, 0.16]}
uniform vec3 oxygen_color;     // {"name":"oxygen_color", "label":"Oxygen", "default":[0.16, 0.72, 0.80]}
uniform vec3 core_color;       // {"name":"core_color", "label":"Heavy elements", "default":[1.0, 0.70, 0.36]}
uniform vec3 inner_color;      // {"name":"inner_color", "label":"Glow inside", "default":[0.36, 0.48, 1.0]}
uniform float filaments;       // {"name":"filaments", "label":"Brightness of filaments", "min":0.0, "max":10.0, "step":0.01, "default":2.0}
uniform float inner_glow;      // {"name":"inner_glow", "label":"Brightness inside", "min":0.0, "max":10.0, "step":0.01, "default":1.0}
uniform float dust;            // {"name":"dust", "label":"Dust", "min":0.0, "max":10.0, "step":0.01, "default":0.5}

const float EARLY = 0.12;      // when the explosion starts here, it has already been going for this long
const float POWER = 0.55;      // of time in which it grows, at first

void init() {}

vec3 fromCenter(in vec3 wsP, in vec3 L) { return wsP - 0.5*L; }

// How fast the shell grows, relative to its size
float growing(in float time)
{
    return POWER/(time + EARLY)*exp(-time/(4.0*brake));
}

// Its size at the start, given how large it gets
float startSize()
{
    // (the integral of the above, by adding up small steps in the logarithm of time)
    float sum = 0.0;
    for (int n=ZERO; n<48; ++n)
    {
        float a = EARLY*exp(0.12*float(n)), b = EARLY*exp(0.12*(float(n) + 1.0));
        float middle = 0.5*(a + b) - EARLY;
        sum += (b - a)*growing(middle);
    }
    return size*exp(-sum);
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
// The star has just blown up
//////////////////////////////////////////////////////////////////////////////////////////////////////

void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(0.0);
    T = vec4(0.0);

    vec3 r = fromCenter(wsP, L);
    float R = startSize();
    if (length(r) > 1.6*R) return;
    vec3 dir = r/max(1.0e-6, length(r));
    vec3 seed = vec3(7.1, 3.7, 5.3)*shape;
    float uneven = lumps*(0.22*fbm(2.1*dir + seed) + 0.22*noise(8.0*dir - seed) + 0.25*noise(19.0*dir + seed) + 0.20*noise(43.0*dir - 2.0*seed));
    float s = length(r)/(R*(1.0 + uneven));
    float edge = 0.7*dL/R;

    // Its layers, whose boundaries are uneven too
    float a = 0.42 + 0.50*lumps*fbm(5.0*dir - seed), b = 0.74 + 0.35*lumps*fbm(7.0*dir + 2.0*seed);
    float outside = smoothstep(1.0 + edge, 1.0 - edge, s);
    float middle = smoothstep(b + edge, b - edge, s);
    float core = smoothstep(a + edge, a - edge, s);
    float clumpy = clamp(0.9 + 2.4*lumps*fbm(r/(0.13*R) + seed), 0.1, 2.0);
    T = vec4(smoothstep(1.0, 0.3, s), clumpy*(outside - middle), clumpy*(middle - core), clumpy*core);

    // The explosion is not perfectly even inside either
    v = 1.5*lumps*R*vec3(noise(r/(0.25*R) + seed), noise(r/(0.25*R) - seed), noise(r/(0.25*R) + 3.0*seed))*outside;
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
    // The particles in the middle fill the space which the expanding shell leaves behind
    T.r *= exp(-0.12*timestep);
}
`;

const influence = `
// How much heavier is this than the gas around the star?
float heavy(in vec4 T) { return 1.0 + heaviness*max(0.0, T.g + T.b + T.a); }

// Density relative to that of the gas around the star (optional function)
float fluidDensity(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T, in vec3 medium) { return heavy(T); }

// Rate at which the gas expands (optional function), which pushes the shell outwards
float expansionRate(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T)
{
    return 3.0*growing(time)*clamp(1.3*T.r + T.g + T.b + T.a, 0.0, 1.0);
}

vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density at current voxel
{
    vec3 r = fromCenter(wsP, L);
    float slowing = (1.0 - POWER)*POWER/((time + EARLY)*(time + EARLY) + 0.15);
    return instability*slowing*r*(1.0 - 1.0/heavy(T)) - 0.4*v;
}
`;

const collide = `
float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    return 1.0e6; // (nothing is in the way)
}
`;

const render = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The gas gives out light of its own, whose color depends on what it is made of. Atoms have to collide to give out light, so its brightness goes up
// steeply with the density, and the densest parts stand out as filaments.
//////////////////////////////////////////////////////////////////////////////////////////////////////

float collisions(in float q) { q = clamp(q, 0.0, 2.0); return 1.6*q*q*q; }

vec3 temperatureToEmission(in vec4 T)
{
    vec3 light = hydrogen_color*collisions(T.g) + oxygen_color*collisions(T.b) + core_color*collisions(T.a);
    return filaments*light + 0.12*inner_glow*inner_color*clamp(T.r, 0.0, 1.0);
}

// The whole thing is hot to begin with (optional function)
vec3 emissionAt(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T)
{
    float amount = clamp(T.r + T.g + T.b + T.a, 0.0, 2.0);
    return 60.0*exp(-time/0.16)*vec3(0.85, 0.92, 1.0)*amount;
}

void mediumFromFields(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T,
                      inout vec3 medium, inout vec3 mediumAlbedo)
{
    medium = dust*vec3(0.6, 0.8, 1.1)*clamp(T.g + T.b + T.a, 0.0, 2.0);
    mediumAlbedo = vec3(0.4);
}

void mediumRemap(inout vec3 medium, inout vec3 mediumAlbedo) {}

// Specify phase function of medium
float phaseFunction(float mu,         // cosine of angle between incident and scattered ray
                    float anisotropy) // anisotropy coefficient
{
    const float pi = 3.141592653589793;
    return 1.0/(4.0*pi);
}
`;

Presets.add('Supernova', {
    group: 'Space',
    description: 'A star blows up. Its layers of hydrogen, oxygen and heavier elements fly apart, slow down as they run into the gas around it, and break up into filaments. Save it as VDB files to use as a nebula elsewhere.',
    solver: {
        Nx: 128, Ny: 128, Nz: 128, voxel_size: 0.078125,
        timestep: 1.0/40.0, timestep_start: 1.0/400.0, timestep_growth: 0.06, pace: 24.0, max_timesteps: 100000, max_time: 9.0, start_paused: true, start_label: 'Explode',
        detail: 4, vorticity_scale: 0.05, pressure_cycles: 2,
        use_medium: false, ambient_inflow: true,
        channels: ['particles', 'hydrogen', 'oxygen', 'heavy_elements']
    },
    renderer: {
        extinctionScale: 0.0, emissionScale: 0.0, anisotropy: 0.0, multiple_scattering: 1.0, shadow_steps: 1,
        sky: 'uniform', skyColor: [0.0, 0.0, 0.0], sunColor: [0.0, 0.0, 0.0], sunPower: -1.5, stars: 2.0, ground: false,
        tonemapper: 'filmic', auto_exposure: true, exposure: 0.5, highlights: 0.85, saturation: 1.25, contrast: 1.5, bloom: 0.10, show_bounds: false
    },
    parameters: {},
    camera: { pos: [8.9, 7.0, 20.0], tar: [5.0, 5.0, 5.0], near: 0.01, far: 1.0e4, fov: 40.0 },
    programs: { common, initial, inject, influence, collide, render }
});

})();
