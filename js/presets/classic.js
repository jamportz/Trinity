
// The scenes of the first version of Trinity, which work in units of voxels and timesteps. Programs used by several of them appear only once

(function() {

const common1 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// "Physics"
uniform float gravity;                    // {"name":"gravity",           "min":0.0, "max":1.0,    "step":0.001, "default":0.05}
uniform float buoyancy;                   // {"name":"buoyancy",         "min":0.0, "max":0.5,    "step":0.001, "default":0.5}
uniform float radiationLoss;              // {"name":"radiationLoss",    "min":0.9, "max":1.0,    "step":0.01,  "default":0.999}

// Blast geometry
uniform float blast_height;               // {"name":"blast_height",     "min":0.1, "max":0.9,    "step":0.001, "default":0.25}
uniform float blast_radius;               // {"name":"blast_radius",     "min":0.0, "max":0.1,    "step":0.001, "default":0.1}
uniform float blast_velocity;             // {"name":"blast_velocity",   "min":0.0, "max":100.0,  "step":0.1,   "default":50.0}
uniform float blast_heat_flux;            // {"name":"blast_heat_flux",  "min":0.0, "max":100.0,  "step":1.0,   "default":100.0}

// Dust
uniform float dust_inflow_rate;           // {"name":"dust_inflow_rate", "min":0.0, "max":10.0,   "step":0.01, "default":1.0}
uniform vec3  dust_absorption;            // {"name":"dust_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dust_scattering;            // {"name":"dust_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

// Rendering
uniform float TtoKelvin;                  // {"name":"TtoKelvin",        "min":0.0, "max":300.0,  "step":0.01, "default":10.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float Tambient;

void init()
{
    // Any global constants defined here are available in all functions
     Tambient = 1.0;
}`;

const initial1 = `
///////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the initial conditions for the simulation (velocity, temperature, and medium density/albedo)
// at time 0.0 (if unspecified, all quantities default to zero).
///////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(0.0);
    T = vec4(Tambient);
    medium = vec3(0.0);
    mediumAlbedo = vec3(0.0);
}
`;

const inject1 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature via either:
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//  - modification in-place, i.e. Dirichlet boundary conditions (v, T)
// Also specify the injected medium density inflow rate, and its scattering albedo.
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo
{
    vec3 blast_center = vec3(0.5*L.x, blast_height*L.y, 0.5*L.z);
    vec3 dir = wsP - blast_center;
    float r = length(dir);
    dir /= r;
    float rt = r/(blast_radius*L.y);
    if (rt <= 1.0 && time<200.0)
    {
        // Within blast radius: inject velocity and temperature
        float radial_falloff = max(0.0, 1.0 - rt*rt*(3.0 - 2.0*rt));
        vInflow = dir * blast_velocity * radial_falloff;
        Tinflow.r = blast_heat_flux * radial_falloff;

        // Also inject absorbing/scattering "dust"
        vec3 dust_extinction = dust_absorption + dust_scattering;
        mediumInflow = dust_extinction * dust_inflow_rate * radial_falloff;
        mediumAlbedo = dust_scattering / dust_extinction;
    }
      else
      {
        // Apply thermal relaxation due to "radiation loss"
        T.r *= radiationLoss;
    }
}
`;

const influence1 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Apply any external forces to the fluid
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density (extinction) at current voxel
{
    // Boussinesq approximation (a la Fedkiw & Stam)
    float densityAvg = (medium.r + medium.g + medium.b)/3.0;
    float buoyancy_force = -densityAvg*gravity + buoyancy*(T.r - Tambient);
    return vec3(0.0, buoyancy_force, 0.0);
}`;

const collide1 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    // Regions which are solid obstacles have SDF < 0.0
    return 1.0e6;
}
`;

const render1 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the fluid emission field
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Approximate map from temperature in Kelvin to blackbody emiss
// Valid from 1000 to 40000 K (and additionally 0 for pure full white)
vec3 colorTemperatureToRGB(const in float temperature)
{
  // Values from: http://blenderartists.org/forum/showthread.php?270332-OSL-Goodness&p=2268693&viewfull=1#post2268693
  mat3 m = (temperature <= 6500.0) ? mat3(vec3(0.0, -2902.1955373783176, -8257.7997278925690),
                                          vec3(0.0, 1669.5803561666639, 2575.2827530017594),
                                          vec3(1.0, 1.3302673723350029, 1.8993753891711275)) :
                                      mat3(vec3(1745.0425298314172, 1216.6168361476490, -8257.7997278925690),
                                             vec3(-2666.3474220535695, -2173.1012343082230, 2575.2827530017594),
                                          vec3(0.55995389139931482, 0.70381203140554553, 1.8993753891711275));
  return mix(clamp(vec3(m[0] / (vec3(clamp(temperature, 1000.0, 40000.0)) + m[1]) + m[2]), vec3(0.0), vec3(1.0)),
             vec3(1.0),
             smoothstep(1000.0, 0.0, temperature));
}

/******************************************************/
/*                 mandatory functions                */
/******************************************************/

// Specify how the temperature is mapped to the local emission radiance
vec3 temperatureToEmission(in vec4 T)
{
    vec3 emission = colorTemperatureToRGB(T.r * TtoKelvin) * pow(T.r/100.0, 4.0);
      return emission;
}

// Optionally remap the medium density (extinction) and albedo
void mediumRemap(inout vec3 medium,
                 inout vec3 mediumAlbedo)
{}

// Specify the phase function of the scattering medium
float phaseFunction(float mu,         // cosine of angle between incident and scattered ray
                    float anisotropy) // anisotropy coefficient
{
    const float pi = 3.141592653589793;
    float g = anisotropy;
    float gSqr = g*g;
    return (1.0/(4.0*pi)) * (1.0 - gSqr) / pow(1.0 - 2.0*g*mu + gSqr, 1.5);
}
`;

const common2 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// "Physics"
uniform float gravity;                    // {"name":"gravity",           "min":0.0, "max":0.05,    "step":0.001, "default":0.05}
uniform float buoyancy;                   // {"name":"buoyancy",         "min":0.0, "max":0.1,    "step":0.001, "default":0.5}
uniform float radiationLoss;              // {"name":"radiationLoss",    "min":0.9, "max":1.0,    "step":0.01,  "default":0.999}

// Blast geometry
uniform float blast_height;               // {"name":"blast_height",     "min":0.1, "max":0.9,    "step":0.001, "default":0.25}
uniform float blast_radius;               // {"name":"blast_radius",     "min":0.0, "max":0.1,    "step":0.001, "default":0.1}
uniform float blast_velocity;             // {"name":"blast_velocity",   "min":0.0, "max":100.0,  "step":0.1,   "default":50.0}
uniform float blast_heat_flux;            // {"name":"blast_heat_flux",  "min":0.0, "max":300.0,  "step":1.0,   "default":100.0}

// Dust
uniform float dust_inflow_rate;           // {"name":"dust_inflow_rate", "min":0.0, "max":10.0,   "step":0.01, "default":1.0}
uniform vec3  dust_absorption;            // {"name":"dust_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dust_scattering;            // {"name":"dust_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

// Rendering
uniform float TtoKelvin;                  // {"name":"TtoKelvin",        "min":0.0, "max":300.0,  "step":0.01, "default":10.0}

// Collision
uniform float collider_radius;            // {"name":"collider_radius",  "min":0.0, "max":1.0,    "step":0.01, "default":0.5}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float Tambient;

void init()
{
    // Any global constants defined here are available in all functions
     Tambient = 1.0;
}`;

const initial2 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the initial conditions for the simulation,
// i.e. populate all the relevant fields (velocity, temperature, debris density/albedo) at time 0.0
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(0.0);
    T = vec4(Tambient);
    medium = vec3(0.0);
    mediumAlbedo = vec3(0.0);
}
`;

const inject2 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature via either:
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//  - modification in-place, i.e. Dirichlet boundary conditions (v, T)
// Also specify the injected medium density inflow rate, and its scattering albedo.
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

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
    vec3 blast_center = vec3(0.5*L.x, blast_height*L.y, 0.5*L.z);
    vec3 dir = wsP - blast_center;
    float r = length(dir);
    dir /= r;
    float rt = r/(blast_radius*L.y);
    if (rt <= 1.0 && time<400.0)
    {
        // Within blast radius: inject velocity and temperature
        float radial_falloff = max(0.0, 1.0 - rt*rt*(3.0 - 2.0*rt));
        vInflow = dir * blast_velocity * radial_falloff;
        Tinflow.r = blast_heat_flux * radial_falloff;

        // Also inject absorbing/scattering "dust"
          vec3 dust_extinction = dust_absorption + dust_scattering;
          mediumInflow = dust_extinction * dust_inflow_rate * radial_falloff;
          mediumAlbedo = dust_scattering / dust_extinction;
    }
      else
      {
        // Apply thermal relaxation due to "radiation loss"
        T.r *= radiationLoss;
    }
}
`;

const influence2 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Apply any external forces to the fluid
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density at current voxel
{
    // Boussinesq approximation (a la Fedkiw & Stam)
    float densityAvg = (medium.r + medium.g + medium.b)/3.0;
    float buoyancy_force = -densityAvg*gravity + buoyancy*(T.r - Tambient);
    return vec3(0.0, buoyancy_force, 0.0);
}`;

const collide2 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable, static collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

float sdSphere(vec3 X, in vec3 C, float r) { return length(X-C) - r; }

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    // Return SDF of the collider surface.
    // (where the interior with SDF < 0.0 is a solid obstacle)
    return sdSphere(wsP, vec3(L.x/2.0, L.y/3.0, L.z/2.0), 0.5*L.x*collider_radius);
}
`;

const render2 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the fluid emission field and phase function
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Approximate map from temperature in Kelvin to blackbody emission color.
// Valid from 1000 to 40000 K (and additionally 0 for pure full white)
vec3 colorTemperatureToRGB(const in float temperature)
{
  mat3 m = (temperature <= 6500.0) ? mat3(vec3(0.0, -2902.1955373783176, -8257.7997278925690),
                                          vec3(0.0, 1669.5803561666639, 2575.2827530017594),
                                          vec3(1.0, 1.3302673723350029, 1.8993753891711275)) :
                                      mat3(vec3(1745.0425298314172, 1216.6168361476490, -8257.7997278925690),
                                             vec3(-2666.3474220535695, -2173.1012343082230, 2575.2827530017594),
                                          vec3(0.55995389139931482, 0.70381203140554553, 1.8993753891711275));
  return mix(clamp(vec3(m[0] / (vec3(clamp(temperature, 1000.0, 40000.0)) + m[1]) + m[2]), vec3(0.0), vec3(1.0)),
             vec3(1.0),
             smoothstep(1000.0, 0.0, temperature));
}

/******************************************************/
/*                 mandatory functions                */
/******************************************************/

// Specify how the temperature is mapped to the local emission radiance
vec3 temperatureToEmission(in vec4 T)
{
    vec3 emission = colorTemperatureToRGB(T.r * TtoKelvin) * pow(T.r/100.0, 4.0);
      return emission;
}

// Optionally remap the medium density (extinction) and albedo
void mediumRemap(inout vec3 medium,
                 inout vec3 mediumAlbedo)
{}

// Specify phase function of medium
float phaseFunction(float mu,         // cosine of angle between incident and scattered ray
                    float anisotropy) // anisotropy coefficient
{
    const float pi = 3.141592653589793;
    float g = anisotropy;
    float gSqr = g*g;
    return (1.0/(4.0*pi)) * (1.0 - gSqr) / pow(1.0 - 2.0*g*mu + gSqr, 1.5);
}`;

const common3 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// "Physics"
uniform float gravity;                    // {"name":"gravity",           "min":0.0, "max":0.05,    "step":0.001, "default":0.05}
uniform float buoyancy;                   // {"name":"buoyancy",         "min":0.0, "max":0.1,    "step":0.001, "default":0.5}
uniform float radiationLoss;              // {"name":"radiationLoss",    "min":0.9, "max":1.0,    "step":0.01,  "default":0.999}

// Blast geometry
uniform float blast_height;               // {"name":"blast_height",     "min":0.1, "max":0.9,    "step":0.001, "default":0.25}
uniform float blast_radius;               // {"name":"blast_radius",     "min":0.0, "max":0.1,    "step":0.001, "default":0.1}
uniform float blast_velocity;             // {"name":"blast_velocity",   "min":0.0, "max":100.0,  "step":0.1,   "default":50.0}
uniform float blast_heat_flux;            // {"name":"blast_heat_flux",  "min":0.0, "max":100.0,  "step":1.0,   "default":100.0}

// Dust
uniform float dust_inflow_rate;           // {"name":"dust_inflow_rate", "min":0.0, "max":10.0,   "step":0.01, "default":1.0}
uniform vec3  dust_absorption;            // {"name":"dust_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dust_scattering;            // {"name":"dust_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

// Rendering
uniform float TtoKelvin;                  // {"name":"TtoKelvin",        "min":0.0, "max":300.0,  "step":0.01, "default":10.0}

// Collision
uniform float collider_radius;            // {"name":"collider_radius",  "min":0.0, "max":1.0,    "step":0.01, "default":0.5}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float Tambient;

void init()
{
    // Any global constants defined here are available in all functions
     Tambient = 1.0;
}`;

const collide3 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable, static collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

float sdSphere(vec3 X, in vec3 C, float r) { return length(X-C) - r; }

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    // Return SDF of the collider surface.
    // (where the interior with SDF < 0.0 is a solid obstacle)
    return sdSphere(wsP, L/2.0, 0.5*L.x*collider_radius);
}
`;

const common4 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// "Physics"
uniform float gravity;                    // {"name":"gravity",           "min":0.0, "max":0.05,    "step":0.001, "default":0.05}
uniform float buoyancy;                   // {"name":"buoyancy",         "min":0.0, "max":0.1,    "step":0.001, "default":0.5}
uniform float radiationLoss;              // {"name":"radiationLoss",    "min":0.9, "max":1.0,    "step":0.01,  "default":0.999}

// Blast geometry
uniform float blast_height;               // {"name":"blast_height",     "min":0.1, "max":0.9,    "step":0.001, "default":0.25}
uniform float blast_radius;               // {"name":"blast_radius",     "min":0.0, "max":0.1,    "step":0.001, "default":0.1}
uniform float blast_velocity;             // {"name":"blast_velocity",   "min":0.0, "max":100.0,  "step":0.1,   "default":50.0}
uniform float blast_heat_flux;            // {"name":"blast_heat_flux",  "min":0.0, "max":300.0,  "step":1.0,   "default":100.0}

// Dust
uniform float dust_inflow_rate;           // {"name":"dust_inflow_rate", "min":0.0, "max":10.0,   "step":0.01, "default":1.0}
uniform vec3  dust_absorption;            // {"name":"dust_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dust_scattering;            // {"name":"dust_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

// Rendering
uniform float TtoKelvin;                  // {"name":"TtoKelvin",        "min":0.0, "max":300.0,  "step":0.01, "default":10.0}

// Collision
uniform float collider_width;             // {"name":"collider_width",  "min":0.0, "max":0.05,    "step":0.01, "default":0.5}
uniform float collider_length;            // {"name":"collider_length", "min":0.0, "max":0.3,    "step":0.01, "default":0.5}
uniform float collider_angle;             // {"name":"collider_angle",  "min":0.0, "max":90.0,    "step":0.01, "default":0.5}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float Tambient;

void init()
{
    // Any global constants defined here are available in all functions
     Tambient = 1.0;
}`;

const collide4 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable, static collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

float sdBox(vec3 X, vec3 bmin, vec3 bmax)
{
  vec3 d = abs(X-0.5*(bmin+bmax)) - 0.5*(bmax-bmin);
  return min(max(d.x,max(d.y,d.z)),0.0) + length(max(d,0.0));
}

void rotateZY(inout vec3 v, float angle)
{
    float C = cos(angle);
    float S = sin(angle);
    v = vec3(v.x, C*v.z + S*v.y, -S*v.z + C*v.y);
}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    // Return SDF of the collider surface.
    // (where the interior with SDF < 0.0 is a solid obstacle)
    float sdf = 1.0e6;
    vec3 E = vec3(0.5*L.x, collider_width*L.y, collider_length*L.z);

    vec3 C1 = vec3(0.5*L.x, 0.25*L.y, 0.5*L.z);
    float A1 = radians(collider_angle);
    vec3 dX1 = wsP - C1;
    rotateZY(dX1, A1);
    sdf = min(sdf, sdBox(dX1, -E, E));

    vec3 C2 = vec3(0.5*L.x, 0.35*L.y, 0.3*L.z);
    float A2 = radians(-collider_angle);
    vec3 dX2 = wsP - C2;
    rotateZY(dX2, A2);
    sdf = min(sdf, sdBox(dX2, -E, E));

    vec3 C3 = vec3(0.5*L.x, 0.45*L.y, 0.5*L.z);
    float A3 = radians(collider_angle);
    vec3 dX3 = wsP - C3;
    rotateZY(dX3, A3);
    sdf = min(sdf, sdBox(dX3, -E, E));

    vec3 C4 = vec3(0.5*L.x, 0.55*L.y, 0.3*L.z);
    float A4 = radians(-collider_angle);
    vec3 dX4 = wsP - C4;
    rotateZY(dX4, A4);
    sdf = min(sdf, sdBox(dX4, -E, E));

    return sdf;
}
`;

const common5 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// "Physics"
uniform float gravity;                    // {"name":"gravity",           "min":0.0, "max":0.1,    "step":0.001, "default":0.05}
uniform float buoyancy;                   // {"name":"buoyancy",         "min":0.0, "max":0.1,    "step":0.001, "default":0.5}
uniform float radiationLoss;              // {"name":"radiationLoss",    "min":0.9, "max":1.0,    "step":0.01,  "default":0.999}

// Blast geometry
uniform float blast_height;               // {"name":"blast_height",     "min":0.1, "max":0.9,    "step":0.001, "default":0.25}
uniform float blast_radius;               // {"name":"blast_radius",     "min":0.0, "max":0.3,    "step":0.001, "default":0.1}
uniform float blast_velocity;             // {"name":"blast_velocity",   "min":0.0, "max":100.0,  "step":0.1,   "default":50.0}
uniform float blast_heat_flux;            // {"name":"blast_heat_flux",  "min":0.0, "max":100.0,  "step":1.0,   "default":100.0}
uniform float animation_period;           // {"name":"animation_period", "min":0.0, "max":100.0,  "step":1.0,   "default":100.0}

// Dust
uniform float dust_inflow_rate;           // {"name":"dust_inflow_rate", "min":0.0, "max":10.0,   "step":0.01, "default":1.0}
uniform vec3  dust_absorption;            // {"name":"dust_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dust_scattering;            // {"name":"dust_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

// Rendering
uniform float TtoKelvin;                  // {"name":"TtoKelvin",        "min":0.0, "max":300.0,  "step":0.01, "default":10.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float Tambient;
float M_PI = 3.141592;

void init()
{
    // Any global constants defined here are available in all functions
     Tambient = 1.0;
}`;

const inject3 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature via either:
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//  - modification in-place, i.e. Dirichlet boundary conditions (v, T)
// Also specify the injected medium density inflow rate, and its scattering albedo.
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo
{
    float phase = 0.05*M_PI*time/animation_period;
    vec3 blast_center = 0.5*L + 0.5*vec3(0.5*L.x*sin(13.0*phase),
                                         0.5*L.y*sin(17.0*phase),
                                         0.5*L.z*sin(19.0*phase));

    vec3 dir = wsP - blast_center;
    float r = length(dir);
    dir /= r;
    float rt = r/(blast_radius*L.y);
    if (rt <= 1.0)
    {
        // Within blast radius: inject velocity and temperature
        float radial_falloff = max(0.0, 1.0 - rt*rt*(3.0 - 2.0*rt));
        vInflow = dir * blast_velocity * radial_falloff;
        Tinflow.r = blast_heat_flux * radial_falloff;

          // Also inject absorbing/scattering "dust"
        vec3 dust_extinction = dust_absorption + dust_scattering;
        mediumInflow = dust_extinction * dust_inflow_rate * radial_falloff;
        mediumAlbedo = dust_scattering / dust_extinction;
    }
      else
      {
        // Apply thermal relaxation due to "radiation loss"
        T.r *= radiationLoss;
    }
}
`;

const collide5 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    // Regions which are solid obstacles have SDF < 0.0
    return 1.0e6;
}`;

const common6 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// "Physics"
uniform float gravity;                    // {"name":"gravity",           "min":0.0, "max":0.1,    "step":0.001, "default":0.05}
uniform float buoyancy;                   // {"name":"buoyancy",         "min":0.0, "max":2.0,    "step":0.001, "default":0.5}
uniform float radiationLoss;              // {"name":"radiationLoss",    "min":0.9, "max":1.0,    "step":0.01,  "default":0.999}

// Blast geometry
uniform float blast_height;               // {"name":"blast_height",     "min":0.1, "max":0.9,    "step":0.001, "default":0.25}
uniform float blast_radius;               // {"name":"blast_radius",     "min":0.0, "max":0.3,    "step":0.001, "default":0.1}
uniform float blast_velocity;             // {"name":"blast_velocity",   "min":0.0, "max":100.0,  "step":0.1,   "default":50.0}
uniform float blast_heat_flux;            // {"name":"blast_heat_flux",  "min":0.0, "max":200.0,  "step":1.0,   "default":100.0}
uniform float animation_period;           // {"name":"animation_period", "min":0.0, "max":100.0,  "step":1.0,   "default":100.0}

// Dust
uniform float dust_inflow_rate;           // {"name":"dust_inflow_rate", "min":0.0, "max":10.0,   "step":0.01, "default":1.0}
uniform vec3  dust_absorption;            // {"name":"dust_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dust_scattering;            // {"name":"dust_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

// Rendering
uniform float TtoKelvin;                  // {"name":"TtoKelvin",        "min":0.0, "max":300.0,  "step":0.01, "default":10.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float Tambient;
float M_PI = 3.141592;

void init()
{
    // Any global constants defined here are available in all functions
     Tambient = 1.0;
}`;

const initial3 = `
///////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the initial conditions for the simulation (velocity, temperature, and medium density/albedo)
// at time 0.0 (if unspecified, all quantities default to zero).
///////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(0.0);
    T = vec4(Tambient);
    medium = vec3(0.0);
    mediumAlbedo = vec3(0.0);
}`;

const influence3 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Apply any external forces to the fluid
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density (extinction) at current voxel
{
    // Tbuoyancy is the reference temperature for buoyancy
    float buoyancy_force = gravity*buoyancy*(T.r - Tambient);
    return vec3(0.0, buoyancy_force, 0.0);
}`;

const common7 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// "Physics"
uniform float gravity;                    // {"name":"gravity",           "min":0.0, "max":0.01,    "step":0.001, "default":0.05}
uniform float buoyancy;                   // {"name":"buoyancy",         "min":0.0, "max":0.01,    "step":0.001, "default":0.5}
uniform float radiationLoss;              // {"name":"radiationLoss",    "min":0.9, "max":1.0,    "step":0.01,  "default":0.999}

// Blast geometry
uniform float blast_height;               // {"name":"blast_height",     "min":0.1, "max":0.9,    "step":0.001, "default":0.25}
uniform float blast_radius;               // {"name":"blast_radius",     "min":0.0, "max":0.3,    "step":0.001, "default":0.1}
uniform float blast_velocity;             // {"name":"blast_velocity",   "min":0.0, "max":10.0,  "step":0.1,   "default":50.0}
uniform float blast_heat_flux;            // {"name":"blast_heat_flux",  "min":0.0, "max":200.0,  "step":1.0,   "default":100.0}
uniform float animation_period;           // {"name":"animation_period", "min":0.0, "max":100.0,  "step":1.0,   "default":100.0}

// Dust
uniform float dust_inflow_rate;           // {"name":"dust_inflow_rate", "min":0.0, "max":10.0,   "step":0.01, "default":1.0}
uniform vec3  dust_absorption;            // {"name":"dust_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dust_scattering;            // {"name":"dust_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

// Rendering
uniform float TtoKelvin;                  // {"name":"TtoKelvin",        "min":0.0, "max":300.0,  "step":0.01, "default":10.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float Tambient;
float M_PI = 3.141592;

void init()
{
    // Any global constants defined here are available in all functions
     Tambient = 1.0;
}`;

const inject4 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature via either:
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//  - modification in-place, i.e. Dirichlet boundary conditions (v, T)
// Also specify the injected medium density inflow rate, and its scattering albedo.
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo
{
    float phase = 0.05*M_PI*time/animation_period;
    vec3 C = vec3(0.5*L.x, L.y*blast_height, 0.5*L.z);
    vec3 blast_center = C + 0.5*vec3(0.5*L.x*sin(3.0*phase),
                                     0.5*L.y*sin(7.0*phase),
                                     0.5*L.z*sin(17.0*phase));

    vec3 dir = wsP - blast_center;
    float r = length(dir);
    dir /= r;
    float rt = r/(blast_radius*L.y);
    if (rt <= 1.0)
    {
        // Within blast radius: inject velocity and temperature
        float radial_falloff = max(0.0, 1.0 - rt*rt*(3.0 - 2.0*rt));
        vInflow = dir * blast_velocity * radial_falloff;
        Tinflow.r = blast_heat_flux * radial_falloff;

          // Also inject absorbing/scattering "dust"
        vec3 dust_extinction = dust_absorption + dust_scattering;
        mediumInflow = dust_extinction * dust_inflow_rate * radial_falloff;
        mediumAlbedo = dust_scattering / dust_extinction;
    }
      else
      {
        // Apply thermal relaxation due to "radiation loss"
        T.r *= radiationLoss;
    }
}`;

const common8 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// "Physics"
uniform float viscosity;                  // {"name":"viscosity",   "min":0.0, "max":1.0,    "step":0.001, "default":0.05}
uniform float circulation;                // {"name":"circulation", "min":0.0, "max":1.0,    "step":0.001, "default":0.05}
uniform float buoyancy;                   // {"name":"buoyancy",    "min":0.0, "max":1.0,    "step":0.001, "default":0.5}
uniform float A;                          // {"name":"A",           "min":0.0, "max":10.0,    "step":0.0001, "default":0.5}
uniform float B;                          // {"name":"B",           "min":0.0, "max":10.0,    "step":0.0001, "default":0.5}

// injection geometry
uniform float scale_height;               // {"name":"scale_height",     "min":0.0, "max":0.3,    "step":0.001, "default":0.1}

// Dust
uniform float dust_inflow_rate;           // {"name":"dust_inflow_rate", "min":0.0, "max":10.0,   "step":0.01, "default":1.0}
uniform vec3  dust_absorption;            // {"name":"dust_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dust_scattering;            // {"name":"dust_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

// Rendering
uniform float TtoKelvin;                  // {"name":"TtoKelvin",        "min":0.0, "max":300.0,  "step":0.01, "default":10.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

void init()
{
    // Any global constants defined here are available in all functions
}`;

const initial4 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the initial conditions for the simulation,
// i.e. populate all the relevant fields (velocity, temperature, debris density/albedo) at time 0.0
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(0.0);
    T = vec4(0.0);
    medium = vec3(0.0);
    mediumAlbedo = vec3(0.0);
}
`;

const inject5 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature and medium fields via:
//
//  - specification of boundary   inflow/outflow      due to Dirichlet BC (i.e. v, T are modified in-place)
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo (defaults to 0.5)
{
    vec2 Xperp = (wsP - L/2.0).xz;
    float r = length(Xperp) / L.x;
    float rt = wsP.y/(scale_height*L.y);
    if (rt <= 1.0)
    {
        // Within blast radius: inject velocity and temperature
        float zfalloff = exp(-10.0*rt*rt);
        float theta = atan(Xperp.y, Xperp.x);
        float vtheta = exp(-100.0*A*r*r) * circulation / (r + viscosity);
        float vx = -vtheta*sin(theta);
        float vz =  vtheta*cos(theta);
        if (r<0.3)
            vInflow = vec3(vx, 0.0, vz);

        // Also inject absorbing/scattering "dust"
        vec3 dust_extinction = dust_absorption + dust_scattering;
        mediumInflow = dust_extinction * dust_inflow_rate * zfalloff;
          mediumAlbedo = dust_scattering / dust_extinction;
    }
}
`;

const influence4 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Apply any external forces to the fluid
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density (extinction) at current voxel
{
    vec2 Xperp = (wsP - L/2.0).xz;
    float r = length(Xperp) / L.x;
    float z = wsP.y / L.y;
    float fy = 1.0 * buoyancy * exp(-100.0*A*r*r);
    return vec3(0.0, fy, 0.0);
}`;

const collide6 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable, static collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

float sdBox(vec3 pW, vec3 bmin, vec3 bmax)
{
    vec3 d = abs(pW-0.5*(bmin+bmax)) - 0.5*(bmax-bmin);
    return min(max(d.x,max(d.y,d.z)),0.0) + length(max(d,0.0));
}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    // Regions which are solid obstacles have SDF < 0.0
    return sdBox(wsP, vec3(-1.0e3, 0.0, -1.0e3), vec3(1.0e3, 0.02*L.y, 1.0e3));
}
`;

const render3 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the fluid emission field and phase function
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory functions                */
/******************************************************/

// Specify how the temperature is mapped to the local emission radiance
vec3 temperatureToEmission(in vec4 T)
{
      return vec3(0.0);
}

// Optionally remap the medium density (extinction) and albedo
void mediumRemap(inout vec3 medium,
                 inout vec3 mediumAlbedo)
{}

// Specify phase function of medium
float phaseFunction(float mu,         // cosine of angle between incident and scattered ray
                    float anisotropy) // anisotropy coefficient
{
    const float pi = 3.141592653589793;
    float g = anisotropy;
    float gSqr = g*g;
    return (1.0/(4.0*pi)) * (1.0 - gSqr) / pow(1.0 - 2.0*g*mu + gSqr, 1.5);
}
`;

const inject6 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature and medium fields via:
//
//  - specification of boundary   inflow/outflow      due to Dirichlet BC (i.e. v, T are modified in-place)
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo (defaults to 0.5)
{
    vec2 Xperp = (wsP - L/2.0).xz;
    float r = length(Xperp) / L.x;
    float rt = wsP.y/(scale_height*L.y);
    if (rt <= 1.0)
    {
        // inject absorbing/scattering "dust"
        float zfalloff = exp(-10.0*rt*rt);
        vec3 dust_extinction = dust_absorption + dust_scattering;
        mediumInflow = dust_extinction * dust_inflow_rate * zfalloff;
          mediumAlbedo = dust_scattering / dust_extinction;
    }
    if (r<0.3)
    {
        float theta = atan(Xperp.y, Xperp.x);
        float vtheta = exp(-100.0*A*r*r) * circulation / (r + viscosity);
        float vx = -vtheta*sin(theta);
        float vz =  vtheta*cos(theta);
        vInflow = vec3(vx, 0.0, vz);
    }
}
`;

const common9 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// "Physics"
uniform float viscosity;                  // {"name":"viscosity",   "min":0.0, "max":1.0,    "step":0.001, "default":0.05}
uniform float circulation;                // {"name":"circulation", "min":0.0, "max":1.0,    "step":0.001, "default":0.05}
uniform float buoyancy;                   // {"name":"buoyancy",    "min":0.0, "max":1.0,    "step":0.001, "default":0.5}
uniform float A;                          // {"name":"A",           "min":0.0, "max":10.0,    "step":0.0001, "default":0.5}

// injection geometry
uniform float scale_height;               // {"name":"scale_height",     "min":0.0, "max":0.3,    "step":0.001, "default":0.1}

// Dust
uniform float dust_inflow_rate;           // {"name":"dust_inflow_rate", "min":0.0, "max":10.0,   "step":0.01, "default":1.0}
uniform vec3  dust_absorption;            // {"name":"dust_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dust_scattering;            // {"name":"dust_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

// Rendering
uniform float TtoKelvin;                  // {"name":"TtoKelvin",        "min":0.0, "max":300.0,  "step":0.01, "default":10.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

void init()
{
    // Any global constants defined here are available in all functions
}`;

const collide7 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable, static collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

float sdBox(vec3 pW, vec3 bmin, vec3 bmax)
{
    vec3 d = abs(pW-0.5*(bmin+bmax)) - 0.5*(bmax-bmin);
    return min(max(d.x,max(d.y,d.z)),0.0) + length(max(d,0.0));
}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    // Regions which are solid obstacles have SDF < 0.0
    return sdBox(wsP, vec3(-1.0e3, 0.0, -1.0e3), vec3(1.0e3, 0.02*L.y, 1.0e3));
}`;

const common10 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Injection geometry
uniform float inject_radius;              // {"name":"inject_radius",     "min":0.0, "max":1.0,    "step":0.01, "default":0.1}
uniform float inject_offset;              // {"name":"inject_offset",     "min":0.0, "max":0.5,    "step":0.01, "default":0.1}
uniform float inject_period;              // {"name":"inject_period",     "min":0.0, "max":100.0,  "step":0.01, "default":25.0}
uniform float inject_velocity;            // {"name":"inject_velocity",   "min":0.0, "max":400.0,  "step":0.01,  "default":50.0}

uniform float swing_angle;                // {"name":"swing_angle",    "min":0.0, "max":60.0,  "step":0.01,  "default":50.0}
uniform float swing_period;               // {"name":"swing_period",   "min":0.0, "max":100.0,  "step":0.01,  "default":50.0}

// Dust
uniform float dye_inflow_rate;            // {"name":"dye_inflow_rate",  "min":0.0, "max":100.0,   "step":0.01, "default":1.0}
uniform vec3  dye1_absorption;            // {"name":"dye1_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dye1_scattering;            // {"name":"dye1_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dye2_absorption;            // {"name":"dye2_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dye2_scattering;            // {"name":"dye2_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float Tambient;
float M_PI = 3.1415926;

void init()
{
    // Any global constants defined here are available in all functions
     Tambient = 1.0;
}`;

const initial5 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the initial conditions for the simulation,
// i.e. populate all the relevant fields (velocity, temperature, debris density/albedo) at time 0.0
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(0.0);
    T = vec4(Tambient);
    medium = vec3(0.0);
    mediumAlbedo = vec3(0.0);
}
`;

const inject7 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature and medium fields via:
//
//  - specification of boundary   inflow/outflow      due to Dirichlet BC (i.e. v, T are modified in-place)
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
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
    vec3 inject_center1 = vec3(0.1*L.x, 0.5*L.y, (0.5+inject_offset)*L.z);
    vec3 inject_center2 = vec3(0.9*L.x, 0.5*L.y, (0.5-inject_offset)*L.z);

    float r1 = length(wsP - inject_center1);
    float rt1 = r1/(inject_radius*L.y);

    float r2 = length(wsP - inject_center2);
    float rt2 = r2/(inject_radius*L.y);

    float vz = sin(radians(swing_angle) * sin(2.0*M_PI*time/swing_period));

    if (rt1 <= 1.0)
    {
        // Within blast radius: inject velocity and temperature
        float radial_falloff = max(0.0, 1.0 - rt1*rt1*(3.0 - 2.0*rt1));
        vInflow = vec3(1.0, 0.0, -vz) * inject_velocity * radial_falloff;

        // Also inject absorbing/scattering "dust"
        vec3 dye1_extinction = dye1_absorption + dye1_scattering;
        mediumInflow = dye1_extinction * dye_inflow_rate * radial_falloff;
        mediumAlbedo = dye1_scattering / dye1_extinction;
    }
    if (rt2 <= 1.0)
    {
        // Within blast radius: inject velocity and temperature
        float radial_falloff = max(0.0, 1.0 - rt2*rt2*(3.0 - 2.0*rt2));
        vInflow = vec3(-1.0, 0.0, vz) * inject_velocity * radial_falloff;

        // Also inject absorbing/scattering "dust"
        vec3 dye2_extinction = dye2_absorption + dye2_scattering;
        mediumInflow = dye2_extinction * dye_inflow_rate * radial_falloff;
          mediumAlbedo = dye2_scattering / dye2_extinction;
    }
}
`;

const influence5 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Apply any external forces to the fluid
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density at current voxel
{
    return vec3(0.0);
}`;

const collide8 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable, static collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

float sdBoundingBox( vec3 p, vec3 b, float e )
{
      p = abs(p  )-b;
      vec3 q = abs(p+e)-e;
      return min(min(
            length(max(vec3(p.x,q.y,q.z),0.0))+min(max(p.x,max(q.y,q.z)),0.0),
            length(max(vec3(q.x,p.y,q.z),0.0))+min(max(q.x,max(p.y,q.z)),0.0)),
            length(max(vec3(q.x,q.y,p.z),0.0))+min(max(q.x,max(q.y,p.z)),0.0));
}

void rotateXZ(inout vec3 v, float angle)
{
    float C = cos(angle);
    float S = sin(angle);
    v = vec3(C*v.x + S*v.z, v.y, -S*v.x + C*v.z);
}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
  // Regions which are solid obstacles have SDF < 0.0
  vec3 C = L/2.0;
  float H = 0.3*L.y;
  vec3 E = vec3(H);

  float angle = radians(60.0);//time/10.0;
  vec3 dX = wsP - C;
  rotateXZ(dX, angle);
  return sdBoundingBox(dX, E, 0.03*L.x);
}
`;

const render4 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the fluid emission field and phase function
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory functions                */
/******************************************************/

// Specify how the temperature is mapped to the local emission radiance
vec3 temperatureToEmission(in vec4 T)
{
      return vec3(0.0);
}

// Optionally remap the medium density (extinction) and albedo
void mediumRemap(inout vec3 medium,
                 inout vec3 mediumAlbedo)
{}

// Specify phase function of medium
float phaseFunction(float mu,         // cosine of angle between incident and scattered ray
                    float anisotropy) // anisotropy coefficient
{
    const float pi = 3.141592653589793;
    float g = anisotropy;
    float gSqr = g*g;
    return (1.0/(4.0*pi)) * (1.0 - gSqr) / pow(1.0 - 2.0*g*mu + gSqr, 1.5);
}`;

const inject8 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature and medium fields via:
//
//  - specification of boundary   inflow/outflow      due to Dirichlet BC (i.e. v, T are modified in-place)
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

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
    vec3 inject_center1 = vec3(0.1*L.x, 0.5*L.y, (0.5+inject_offset)*L.z);
    vec3 inject_center2 = vec3(0.9*L.x, 0.5*L.y, (0.5-inject_offset)*L.z);

    float r1 = length(wsP - inject_center1);
    float rt1 = r1/(inject_radius*L.y);

    float r2 = length(wsP - inject_center2);
    float rt2 = r2/(inject_radius*L.y);

    float vz = sin(radians(swing_angle) * sin(2.0*M_PI*time/swing_period));

    if (rt1 <= 1.0)
    {
        // Within blast radius: inject velocity and temperature
        float radial_falloff = max(0.0, 1.0 - rt1*rt1*(3.0 - 2.0*rt1));
        vInflow = vec3(1.0, 0.0, -vz) * inject_velocity * radial_falloff;

        // Also inject absorbing/scattering "dust"
        vec3 dye1_extinction = dye1_absorption + dye1_scattering;
        mediumInflow = dye1_extinction * dye_inflow_rate * radial_falloff;
        mediumAlbedo = dye1_scattering / dye1_extinction;
    }
    if (rt2 <= 1.0)
    {
        // Within blast radius: inject velocity and temperature
        float radial_falloff = max(0.0, 1.0 - rt2*rt2*(3.0 - 2.0*rt2));
        vInflow = vec3(-1.0, 0.0, vz) * inject_velocity * radial_falloff;

        // Also inject absorbing/scattering "dust"
        vec3 dye2_extinction = dye2_absorption + dye2_scattering;
        mediumInflow = dye2_extinction * dye_inflow_rate * radial_falloff;
          mediumAlbedo = dye2_scattering / dye2_extinction;
    }
}
`;

const influence6 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Apply any external forces to the fluid
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density at current voxel
{
    return vec3(0.0);
}`;

const collide9 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable, static collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

float sdBoundingBox( vec3 p, vec3 b, float e )
{
      p = abs(p  )-b;
      vec3 q = abs(p+e)-e;
      return min(min(
            length(max(vec3(p.x,q.y,q.z),0.0))+min(max(p.x,max(q.y,q.z)),0.0),
            length(max(vec3(q.x,p.y,q.z),0.0))+min(max(q.x,max(p.y,q.z)),0.0)),
            length(max(vec3(q.x,q.y,p.z),0.0))+min(max(q.x,max(q.y,p.z)),0.0));
}

void rotateXZ(inout vec3 v, float angle)
{
    float C = cos(angle);
    float S = sin(angle);
    v = vec3(C*v.x + S*v.z, v.y, -S*v.x + C*v.z);
}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
  // Regions which are solid obstacles have SDF < 0.0
  vec3 C = L/2.0;
  float H = 0.3*L.y;
  vec3 E = vec3(H);

  float angle = radians(60.0);//time/10.0;
  vec3 dX = wsP - C;
  rotateXZ(dX, angle);
  return sdBoundingBox(dX, E, 0.02*L.x);
}
`;

const common11 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Injection geometry
uniform float inject_radius;              // {"name":"inject_radius",     "min":0.0, "max":0.2,    "step":0.01, "default":0.01}
uniform float inject_period;              // {"name":"inject_period",     "min":0.0, "max":400.0,  "step":0.01, "default":25.0}
uniform float inject_angle;               // {"name":"inject_angle",      "min":0.0, "max":360.0,  "step":0.01, "default":0.0}
uniform float inject_velocity;            // {"name":"inject_velocity",   "min":0.0, "max":10.0,   "step":0.01, "default":50.0}

// Ink
uniform float ink_inflow_rate;            // {"name":"ink_inflow_rate",  "min":0.0, "max":1.0,     "step":0.01, "default":1.0}

float length2(vec3 v) { return dot(v, v); }

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float cos60;
float sin60;
float M_PI = 3.1415926;

void init()
{
    // Any global constants defined here are available in all functions
     cos60 = 0.5;
    sin60 = sqrt(3.0)/2.0;

}`;

const initial6 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the initial conditions for the simulation,
// i.e. populate all the relevant fields (velocity, temperature, debris density/albedo) at time 0.0
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(0.0);
    T = vec4(0.0);
    medium = vec3(0.0);
    mediumAlbedo = vec3(0.0);
}`;

const inject9 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature and medium fields via:
//
//  - specification of boundary   inflow/outflow      due to Dirichlet BC (i.e. v, T are modified in-place)
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//////////////////////////////////////////////////////////////////////////////////////////////////////

void rotateXZ(inout vec3 v, float angle)
{
    float C = cos(angle);
      float S = sin(angle);
      v = vec3(C*v.x + S*v.z, v.y, -S*v.x + C*v.z);
}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo
{
    float scale = 0.2*L.x;
    vec3 origin = L/2.0;
    vec3 inject_center1 = origin + scale*vec3(-1.0, 0.0, 0.0);
    vec3 inject_center2 = origin + scale*vec3( 1.0, 0.0, 0.0);
      vec3 inject_center3 = origin + scale*vec3( cos60, 0.0, sin60);
    vec3 inject_center4 = origin + scale*vec3(-cos60, 0.0, sin60);
    vec3 inject_center5 = origin + scale*vec3(-cos60, 0.0,-sin60);
    vec3 inject_center6 = origin + scale*vec3( cos60, 0.0,-sin60);

      float R = 0.5*L.y * inject_radius;
    float R2 = R*R;
      vec3 center;
    vec3 color;
    bool hit = false;
      if      (length2(wsP - inject_center1) <= R2) { hit = true; center = inject_center1; color = vec3(1.0, 0.0, 0.0); }
    else if (length2(wsP - inject_center2) <= R2) { hit = true; center = inject_center2; color = vec3(1.0, 1.0, 0.0); }
    else if (length2(wsP - inject_center3) <= R2) { hit = true; center = inject_center3; color = vec3(0.0, 1.0, 0.0); }
    else if (length2(wsP - inject_center4) <= R2) { hit = true; center = inject_center4; color = vec3(0.0, 1.0, 1.0); }
    else if (length2(wsP - inject_center5) <= R2) { hit = true; center = inject_center5; color = vec3(0.0, 0.0, 1.0); }
      else if (length2(wsP - inject_center6) <= R2) { hit = true; center = inject_center6; color = vec3(1.0, 0.0, 1.0); }

    if (hit)
    {
        float swing_angle = radians(inject_angle) * sin(2.0*M_PI*time/inject_period);
        float r = length(wsP - center);
        float radial_falloff = max(0.0, 1.0 - r*r*(3.0 - 2.0*r));
        vInflow = normalize(origin-center) * inject_velocity * radial_falloff;
        rotateXZ(vInflow, swing_angle);

        // Also inject absorbing/scattering medium
          mediumInflow = color * ink_inflow_rate * radial_falloff;
        mediumAlbedo = vec3(1.0);
    }
}
`;

const influence7 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Apply any external forces to the fluid
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density (extinction) at current voxel
{
    return vec3(0.0);
}`;

const collide10 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable, static collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    // Regions which are solid obstacles have SDF < 0.0
    return 1.0e6;
}
`;

const common12 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Injection geometry
uniform float inject_radius;              // {"name":"inject_radius",     "min":0.0, "max":0.2,    "step":0.01, "default":0.01}
uniform float inject_period;              // {"name":"inject_period",     "min":0.0, "max":400.0,  "step":0.01, "default":25.0}
uniform float inject_angle;               // {"name":"inject_angle",      "min":0.0, "max":360.0,  "step":0.01, "default":0.0}
uniform float inject_velocity;            // {"name":"inject_velocity",   "min":0.0, "max":1000.0,  "step":0.01, "default":50.0}

// Ink
uniform float ink_inflow_rate;            // {"name":"ink_inflow_rate",  "min":0.0, "max":1.0,     "step":0.01, "default":1.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float cos60;
float sin60;
float M_PI = 3.1415926;

void init()
{
    // Any global constants defined here are available in all functions
     cos60 = 0.5;
    sin60 = sqrt(3.0)/2.0;

}`;

const inject10 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature and medium fields via:
//
//  - specification of boundary   inflow/outflow      due to Dirichlet BC (i.e. v, T are modified in-place)
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//////////////////////////////////////////////////////////////////////////////////////////////////////

void rotateXZ(inout vec3 v, float angle)
{
    float C = cos(angle);
      float S = sin(angle);
      v = vec3(C*v.x + S*v.z, v.y, -S*v.x + C*v.z);
}

float length2(vec2 v) { return dot(v, v); }

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo (defaults to 0.5)
{
    float scale = 0.333*L.x;
    vec3 origin = L/2.0;
    vec3 inject_center1 = origin + scale*vec3(-1.0, 0.0, 0.0);
    vec3 inject_center2 = origin + scale*vec3( 1.0, 0.0, 0.0);
      vec3 inject_center3 = origin + scale*vec3( cos60, 0.0, sin60);
    vec3 inject_center4 = origin + scale*vec3(-cos60, 0.0, sin60);
    vec3 inject_center5 = origin + scale*vec3(-cos60, 0.0,-sin60);
    vec3 inject_center6 = origin + scale*vec3( cos60, 0.0,-sin60);

      float R = 10.0*L.y * inject_radius;
    float R2 = R*R;
      vec3 center;
    vec3 color;
    bool hit = false;
      if      (length2(wsP.xz - inject_center1.xz) <= R2) { hit = true; center = inject_center1; color = vec3(1.0, 0.0, 0.0); }
    else if (length2(wsP.xz - inject_center2.xz) <= R2) { hit = true; center = inject_center2; color = vec3(1.0, 1.0, 0.0); }
    else if (length2(wsP.xz - inject_center3.xz) <= R2) { hit = true; center = inject_center3; color = vec3(0.0, 1.0, 0.0); }
    else if (length2(wsP.xz - inject_center4.xz) <= R2) { hit = true; center = inject_center4; color = vec3(0.0, 1.0, 1.0); }
    else if (length2(wsP.xz - inject_center5.xz) <= R2) { hit = true; center = inject_center5; color = vec3(0.0, 0.0, 1.0); }
      else if (length2(wsP.xz - inject_center6.xz) <= R2) { hit = true; center = inject_center6; color = vec3(1.0, 0.0, 1.0); }

    if (hit)
    {
        float swing_angle = radians(inject_angle) * (-time/inject_period);
        float r = length(wsP.xz - center.xz);
        float radial_falloff = max(0.0, 1.0 - r*r*(3.0 - 2.0*r));
        vInflow = normalize(origin-center) * inject_velocity * radial_falloff;
        rotateXZ(vInflow, swing_angle);

        // Also inject absorbing/scattering medium
          mediumInflow = color * ink_inflow_rate * radial_falloff;
        mediumAlbedo = vec3(1.0);
    }
}
`;

const collide11 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable, static collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    // Regions which are solid obstacles have SDF < 0.0
    return 1.0e6;
}
`;

const render5 = `
// Specify how the temperature is mapped to the local emission radiance
vec3 temperatureToEmission(in vec4 T)
{
      return vec3(0.0);
}

// Optionally remap the medium density (extinction) and albedo
void mediumRemap(inout vec3 medium,
                 inout vec3 mediumAlbedo)
{}

// Specify phase function of medium
float phaseFunction(float mu,         // cosine of angle between incident and scattered ray
                    float anisotropy) // anisotropy coefficient
{
    const float pi = 3.141592653589793;
    float g = anisotropy;
    float gSqr = g*g;
    return (1.0/(4.0*pi)) * (1.0 - gSqr) / pow(1.0 - 2.0*g*mu + gSqr, 1.5);
}`;

const common13 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Inflow geometry
uniform float inflow_spacing;              // {"name":"inflow_spacing",    "min":0.0, "max":1.0,    "step":0.001, "default":0.1}
uniform float inflow_velocity;             // {"name":"inflow_velocity",   "min":0.0, "max":10.0,   "step":0.01,  "default":50.0}

// Collider
uniform float collider_width;              // {"name":"collider_width",  "min":0.0, "max":1.0,   "step":0.01, "default":1.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float M_PI = 3.1415926;
void init()
{

}`;

const inject11 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature and medium fields via:
//
//  - specification of boundary   inflow/outflow      due to Dirichlet BC (i.e. v, T are modified in-place)
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo (defaults to 0.5)
{
    if (wsP.y <= 0.03*L.y)
    {
        v = vec3(0.0, 1.0, 0.0) * inflow_velocity;

        if (wsP.y >= 0.01*L.y)
        {
            float w = inflow_spacing*0.1*L.x;
            float ink = 0.0;
            float phase = 2.0*M_PI*wsP.x/w;
            if (cos(phase)>0.0)
              ink = 0.01; // * abs(sin(2.0* M_PI*time/500.0));

            vec3 color = vec3(abs(cos(0.1*phase)), abs(cos(0.2*phase)), abs(cos(0.3*phase)));
            mediumInflow = ink * color;
            mediumAlbedo = vec3(0.0);
        }

    }
}
`;

const collide12 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable, static collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

float sdBox(vec3 X, vec3 bmin, vec3 bmax)
{
  vec3 d = abs(X-0.5*(bmin+bmax)) - 0.5*(bmax-bmin);
  return min(max(d.x,max(d.y,d.z)),0.0) + length(max(d,0.0));
}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    // Return SDF of the collider surface.
    // (where the interior with SDF < 0.0 is a solid obstacle)
    vec3 C = vec3(L.x/2.0, L.y/5.0, 0.0);
    float W = 0.5*L.x*collider_width;
    float H =  0.01*L.y;
      vec3 E = vec3(W, H, 1.0e6);
    return sdBox(wsP, C-E, C+E);
}
`;

const common14 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Inflow geometry
uniform float inflow_spacing;              // {"name":"inflow_spacing",    "min":0.0, "max":1.0,    "step":0.001, "default":0.1}
uniform float inflow_velocity;             // {"name":"inflow_velocity",   "min":0.0, "max":10.0,   "step":0.01,  "default":50.0}

// Collider
uniform float collider_width;              // {"name":"collider_width",  "min":0.0, "max":1.0,   "step":0.01, "default":1.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float M_PI = 3.141592;
void init()
{

}`;

const inject12 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature and medium fields via:
//
//  - specification of boundary   inflow/outflow      due to Dirichlet BC (i.e. v, T are modified in-place)
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo (defaults to 0.5)
{
    if (wsP.y <= 0.03*L.y)
    {
        v = vec3(0.0, 1.0, 0.0) * inflow_velocity;
        if (wsP.y >= 0.01*L.y)
        {
            float w = inflow_spacing*0.1*L.x;
            float ink = 0.0;
            float phase = 2.0*M_PI*wsP.x/w;
            if (cos(phase)>0.0)
              ink = 1.0;
            vec3 color = vec3(abs(cos(0.1*phase)), abs(cos(0.2*phase)), abs(cos(0.3*phase)));
            mediumInflow = ink * color;
            mediumAlbedo = vec3(0.0);
        }
    }
}
`;

const inject13 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature and medium fields via:
//
//  - specification of boundary   inflow/outflow      due to Dirichlet BC (i.e. v, T are modified in-place)
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo (defaults to 0.5)
{
    if (wsP.y <= 0.03*L.y)
    {
        v = vec3(0.0, 1.0, 0.0) * inflow_velocity;
        if (wsP.y >= 0.01*L.y)
        {
            float w = inflow_spacing*0.1*L.x;
            float ink = 0.0;
            float phase = 2.0*M_PI*wsP.x/w;
            if (cos(phase)>0.0)
              ink = 1.0;
            vec3 color = vec3(abs(cos(0.05*phase)), abs(sin(0.5*phase)), abs(sin(0.08*phase)));
            mediumInflow = ink * color;
            mediumAlbedo = vec3(0.0);
        }
    }
}
`;

const inject14 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature and medium fields via:
//
//  - specification of boundary   inflow/outflow      due to Dirichlet BC (i.e. v, T are modified in-place)
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo (defaults to 0.5)
{
    if (wsP.y <= 0.03*L.y)
    {
        v = vec3(0.0, 1.0, 0.0) * inflow_velocity;

        if (wsP.y >= 0.01*L.y)
        {
            float w = inflow_spacing*0.1*L.x;
            float ink = 0.0;
            float phase = 2.0*M_PI*wsP.x/w;
            if (cos(phase)>0.0)
              ink = 0.01 * max(0.0, sin(2.0* M_PI*time/30.0));

            vec3 color = vec3(abs(cos(0.1*phase)), abs(cos(0.2*phase)), abs(cos(0.3*phase)));
            mediumInflow = ink * color;
            mediumAlbedo = vec3(0.0);
        }

    }
}
`;

const common15 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// "Physics"
uniform float gravity;                    // {"name":"gravity",           "min":0.0, "max":0.01,   "step":0.001, "default":0.05}
uniform float buoyancy;                   // {"name":"buoyancy",         "min":0.0, "max":0.01,   "step":0.001, "default":0.5}
uniform float radiationLoss;              // {"name":"radiationLoss",    "min":0.9, "max":1.0,    "step":0.01,  "default":0.999}

// Blast geometry
uniform float blast_height;               // {"name":"blast_height",     "min":0.0, "max":0.9,    "step":0.001, "default":0.25}
uniform float blast_radius;               // {"name":"blast_radius",     "min":0.0, "max":0.5,    "step":0.001, "default":0.1}
uniform float blast_velocity;             // {"name":"blast_velocity",   "min":0.0, "max":1.0,    "step":0.01,  "default":50.0}
uniform float blast_heat_flux;            // {"name":"blast_heat_flux",  "min":0.0, "max":500.0,  "step":1.0,   "default":100.0}
uniform float blast_duration;             // {"name":"blast_duration",   "min":0.0, "max":10.0,   "step":1.0,   "default":100.0}

// Dust
uniform float dust_inflow_rate;           // {"name":"dust_inflow_rate", "min":0.0, "max":10.0,   "step":0.01, "default":1.0}
uniform vec3  dust_absorption;            // {"name":"dust_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dust_scattering;            // {"name":"dust_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

// Rendering
uniform float TtoKelvin;                  // {"name":"TtoKelvin",        "min":0.0, "max":300.0,  "step":0.01, "default":10.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float Tambient;
float M_PI = 3.141592;

void init()
{
    // Any global constants defined here are available in all functions
     Tambient = 1.0;
}`;

const initial7 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the initial conditions for the simulation,
// i.e. populate all the relevant fields (velocity, temperature, debris density/albedo) at time 0.0
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(0.0);
    T.r = Tambient;
    if (wsP.y < L.y*0.05)
    {
          vec3 dust_extinction = dust_absorption + dust_scattering;
        medium = dust_extinction;
        mediumAlbedo = dust_scattering / dust_extinction;
    }
      else
    {
        medium = vec3(0.0);
        mediumAlbedo = vec3(0.0);
    }
}
`;

const inject15 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature and medium fields via:
//
//  - specification of boundary values due to Dirichlet BC (i.e. v, T are modified in-place)
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density (extinction) inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo (defaults to 0.5)
{
    vec3 blast_center = vec3(0.5*L.x, blast_height*L.y, 0.5*L.z);
    vec3 dir = wsP - blast_center;
    float r = length(dir);
    dir /= r;
    float rt = r/(blast_radius*L.y);
    if (rt <= 1.0 && time<=blast_duration)
    {
        // Within blast radius: inject velocity and temperature
        float radial_falloff = max(0.0, 1.0 - rt*rt*(3.0 - 2.0*rt));
        vInflow = sin(M_PI*time/blast_duration) * dir * blast_velocity * radial_falloff;
        Tinflow.r = time/blast_duration * blast_heat_flux * radial_falloff;
    }
      if (wsP.y < L.y*0.05)
    {
          vec3 dust_extinction = dust_absorption + dust_scattering;
        mediumInflow = dust_inflow_rate * dust_extinction;
        mediumAlbedo = dust_scattering / dust_extinction;
    }

    // Apply thermal relaxation due to "radiation loss"
    T.r *= radiationLoss;
}
`;

const influence8 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Apply any external forces to the fluid
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density (extinction) at current voxel
{
    // Boussinesq approximation (a la Fedkiw & Stam)
    float densityAvg = (medium.r + medium.g + medium.b)/3.0;
    float buoyancy_force = -densityAvg*gravity + buoyancy*(T.r - Tambient);
    return vec3(0.0, buoyancy_force, 0.0);
}`;

const render6 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the fluid emission field and phase function
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Approximate map from temperature in Kelvin to blackbody emission color.
// Valid from 1000 to 40000 K (and additionally 0 for pure full white)
vec3 colorTemperatureToRGB(const in float temperature)
{
    mat3 m = (temperature <= 6500.0) ? mat3(vec3(0.0, -2902.1955373783176, -8257.7997278925690),
                                            vec3(0.0, 1669.5803561666639, 2575.2827530017594),
                                            vec3(1.0, 1.3302673723350029, 1.8993753891711275)) :
                                        mat3(vec3(1745.0425298314172, 1216.6168361476490, -8257.7997278925690),
                                            vec3(-2666.3474220535695, -2173.1012343082230, 2575.2827530017594),
                                            vec3(0.55995389139931482, 0.70381203140554553, 1.8993753891711275));
    return mix(clamp(vec3(m[0] / (vec3(clamp(temperature, 1000.0, 40000.0)) + m[1]) + m[2]), vec3(0.0), vec3(1.0)),
                vec3(1.0),
                smoothstep(1000.0, 0.0, temperature));
}

/******************************************************/
/*                 mandatory functions                */
/******************************************************/

// Specify how the temperature is mapped to the local emission radiance
vec3 temperatureToEmission(in vec4 T)
{
    vec3 emission = colorTemperatureToRGB(T.r * TtoKelvin) * pow(T.r/100.0, 4.0);
      return emission;
}

// Optionally remap the medium density (extinction) and albedo
void mediumRemap(inout vec3 medium,
                 inout vec3 mediumAlbedo)
{}

// Specify phase function of medium
float phaseFunction(float mu,         // cosine of angle between incident and scattered ray
                    float anisotropy) // anisotropy coefficient
{
    const float pi = 3.141592653589793;
    float g = anisotropy;
    float gSqr = g*g;
    return (1.0/(4.0*pi)) * (1.0 - gSqr) / pow(1.0 - 2.0*g*mu + gSqr, 1.5);
}
`;

const common16 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Bind UI parameters to uniforms used in the various programs
//////////////////////////////////////////////////////////////////////////////////////////////////////

// "Physics"
uniform float gravity;                    // {"name":"gravity",           "min":0.0, "max":0.1,    "step":0.001, "default":0.05}
uniform float buoyancy;                   // {"name":"buoyancy",         "min":0.0, "max":2.0,    "step":0.001, "default":0.5}
uniform float radiationLoss;              // {"name":"radiationLoss",    "min":0.9, "max":1.0,    "step":0.01,  "default":0.999}

// Blast geometry
uniform float blast_height;               // {"name":"blast_height",     "min":0.0, "max":0.9,    "step":0.001, "default":0.25}
uniform float blast_radius;               // {"name":"blast_radius",     "min":0.0, "max":0.5,    "step":0.001, "default":0.1}
uniform float blast_velocity;             // {"name":"blast_velocity",   "min":0.0, "max":1.0,    "step":0.01,  "default":50.0}
uniform float blast_heat_flux;            // {"name":"blast_heat_flux",  "min":0.0, "max":500.0,  "step":1.0,   "default":100.0}
uniform float blast_duration;             // {"name":"blast_duration",   "min":0.0, "max":10.0,   "step":1.0,   "default":100.0}

// Dust
uniform float dust_inflow_rate;           // {"name":"dust_inflow_rate", "min":0.0, "max":10.0,   "step":0.01, "default":1.0}
uniform vec3  dust_absorption;            // {"name":"dust_absorption",  "default":[0.5,0.5,0.5], "scale":1.0}
uniform vec3  dust_scattering;            // {"name":"dust_scattering",  "default":[0.5,0.5,0.5], "scale":1.0}

// Rendering
uniform float TtoKelvin;                  // {"name":"TtoKelvin",        "min":0.0, "max":300.0,  "step":0.01, "default":10.0}

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float Tambient;
float M_PI = 3.141592;

void init()
{
    // Any global constants defined here are available in all functions
     Tambient = 1.0;
}`;

const influence9 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Apply any external forces to the fluid
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density (extinction) at current voxel
{
    float buoyancy_force = gravity*buoyancy*(T.r - Tambient);
    return vec3(0.0, buoyancy_force, 0.0);
}`;

const render7 = `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the fluid emission field and phase function
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Approximate map from temperature in Kelvin to blackbody emission color.
// Valid from 1000 to 40000 K (and additionally 0 for pure full white)
vec3 colorTemperatureToRGB(const in float temperature)
{
    mat3 m = (temperature <= 6500.0) ? mat3(vec3(0.0, -2902.1955373783176, -8257.7997278925690),
                                            vec3(0.0, 1669.5803561666639, 2575.2827530017594),
                                            vec3(1.0, 1.3302673723350029, 1.8993753891711275)) :
                                        mat3(vec3(1745.0425298314172, 1216.6168361476490, -8257.7997278925690),
                                            vec3(-2666.3474220535695, -2173.1012343082230, 2575.2827530017594),
                                            vec3(0.55995389139931482, 0.70381203140554553, 1.8993753891711275));
    return mix(clamp(vec3(m[0] / (vec3(clamp(temperature, 1000.0, 40000.0)) + m[1]) + m[2]), vec3(0.0), vec3(1.0)),
                vec3(1.0),
                smoothstep(1000.0, 0.0, temperature));
}

/******************************************************/
/*                 mandatory functions                */
/******************************************************/

// Specify how the temperature is mapped to the local emission radiance
vec3 temperatureToEmission(in vec4 T)
{
    vec3 emission = colorTemperatureToRGB(T.r * TtoKelvin) * pow(T.r/100.0, 4.0);
      return emission;
}

// Optionally remap the medium density (extinction) and albedo
void mediumRemap(inout vec3 medium,
                 inout vec3 mediumAlbedo)
{}

// Specify phase function of medium
float phaseFunction(float mu,         // cosine of angle between incident and scattered ray
                    float anisotropy) // anisotropy coefficient
{
    const float pi = 3.141592653589793;
    float g = anisotropy;
    float gSqr = g*g;
    return (1.0/(4.0*pi)) * (1.0 - gSqr) / pow(1.0 - 2.0*g*mu + gSqr, 1.5);
}`;

Presets.add('Basic plume', {
    group: 'Smoke and fire',
    solver: { Nx: 128, Ny: 512, Nz: 128, timestep: 1, max_timesteps: 200, vorticity_scale: 0.4476, expansion: 0.03, ambient_inflow: true, drag: 0.03 },
    renderer: { extinctionScale: -0.596, emissionScale: 2.159, anisotropy: 0.5438, skyColor: [0, 0, 0], sunColor: [0.5489, 0.5489, 0.5489], sunPower: -0.02259, sunLatitude: 76.73, sunLongitude: 138.9, colliderSpec: [0.5, 0.5, 0.5], colliderDiffuse: [0.8, 0.2, 0.2], colliderRoughness: 0.2, exposure: 2.351, gamma: 1.82, saturation: 1.026, show_bounds: true },
    parameters: { gravity: 0.3152, buoyancy: 0.06192, radiationLoss: 0.999, blast_height: 0.1, blast_radius: 0.02252, blast_velocity: 100, blast_heat_flux: 81.06, dust_inflow_rate: 4.962, dust_absorption: [0.2439, 0.2744, 0.0134], dust_scattering: [0.7156, 0.7156, 0.7156], TtoKelvin: 97.95 },
    camera: { pos: [-624.1, 283.3, 553], tar: [42.57, 272.7, 82.67], near: 1, far: 20000 },
    programs: { common: common1, initial: initial1, inject: inject1, influence: influence1, collide: collide1, render: render1 }
});

Presets.add('Plume + sphere collider I', {
    group: 'Smoke and fire',
    solver: { Nx: 128, Ny: 256, Nz: 128, timestep: 1, max_timesteps: 500, vorticity_scale: 0.1115, expansion: 0, ambient_inflow: true, drag: 0.03 },
    renderer: { extinctionScale: -2.4, emissionScale: -1.9, anisotropy: 0.5438, skyColor: [0, 0, 0], sunColor: [0.5489, 0.5489, 0.5489], sunPower: 1.188, sunLatitude: 25.13, sunLongitude: 273.9, colliderSpec: [0.6667, 0.6013, 0.6013], colliderDiffuse: [0.2157, 0.2157, 0.2157], colliderRoughness: 0.3419, exposure: 0.6, gamma: 1.323, saturation: 0.8601, show_bounds: true },
    parameters: { gravity: 0.01407, buoyancy: 0.005629, radiationLoss: 1, blast_height: 0.1176, blast_radius: 0.1, blast_velocity: 0, blast_heat_flux: 141.9, dust_inflow_rate: 9.57, dust_absorption: [0.3676, 0.3391, 0.8235], dust_scattering: [0.4515, 0.6657, 0.7549], TtoKelvin: 43.91, collider_radius: 0.4616 },
    camera: { pos: [302.4, 225.4, -301.2], tar: [46.2, 119.7, 108.9], near: 1, far: 20000 },
    programs: { common: common2, initial: initial2, inject: inject2, influence: influence2, collide: collide2, render: render2 }
});

Presets.add('Plume + sphere collider II', {
    group: 'Smoke and fire',
    solver: { Nx: 160, Ny: 200, Nz: 160, timestep: 1, max_timesteps: 150, vorticity_scale: 0.1419, expansion: 0.02, ambient_inflow: true, drag: 0.03 },
    renderer: { extinctionScale: -1.136, emissionScale: 1.69, anisotropy: 0.5438, skyColor: [0, 0, 0], sunColor: [0.5489, 0.5489, 0.5489], sunPower: -0.1549, sunLatitude: 25.13, sunLongitude: 273.9, colliderSpec: [0.6667, 0.6013, 0.6013], colliderDiffuse: [1, 0, 0], colliderRoughness: 0.3419, exposure: 2.351, gamma: 1.323, saturation: 0.8601, show_bounds: true },
    parameters: { gravity: 0.008271, buoyancy: 0.02702, radiationLoss: 0.9948, blast_height: 0.1, blast_radius: 0.07279, blast_velocity: 0, blast_heat_flux: 51.83, dust_inflow_rate: 4.962, dust_absorption: [0.5248, 0.5783, 0.119], dust_scattering: [0.9412, 0.6458, 0.6458], TtoKelvin: 76.09, collider_radius: 0.386 },
    camera: { pos: [-94.28, 113.3, -230], tar: [82.28, 103.1, 87.96], near: 1, far: 20000 },
    programs: { common: common3, initial: initial2, inject: inject2, influence: influence2, collide: collide3, render: render2 }
});

Presets.add('Plume + walls', {
    group: 'Smoke and fire',
    solver: { Nx: 32, Ny: 512, Nz: 180, timestep: 1, max_timesteps: 500, vorticity_scale: 0, expansion: 0, ambient_inflow: true, drag: 0.03 },
    renderer: { extinctionScale: -0.4418, emissionScale: -0.07467, anisotropy: 0.5438, skyColor: [0, 0, 0], sunColor: [0.5489, 0.5489, 0.5489], sunPower: 1.188, sunLatitude: 25.13, sunLongitude: 273.9, colliderSpec: [0.6667, 0.6013, 0.6013], colliderDiffuse: [0.2157, 0.2157, 0.2157], colliderRoughness: 0.3419, exposure: 2.351, gamma: 1.323, saturation: 0.8601, show_bounds: true },
    parameters: { gravity: 0, buoyancy: 0.00772, radiationLoss: 1, blast_height: 0.1, blast_radius: 0.03529, blast_velocity: 16.54, blast_heat_flux: 148.9, dust_inflow_rate: 0.6617, dust_absorption: [0.3676, 0.3391, 0.8235], dust_scattering: [0.2191, 0.5904, 0.7451], TtoKelvin: 33.08, collider_width: 0.01, collider_length: 0.2, collider_angle: 30 },
    camera: { pos: [725.8, 297.5, 99.85], tar: [53.67, 258.3, 96.53], near: 1, far: 20000 },
    programs: { common: common4, initial: initial2, inject: inject2, influence: influence2, collide: collide4, render: render2 }
});

Presets.add('Moving fireball', {
    group: 'Smoke and fire',
    solver: { Nx: 160, Ny: 160, Nz: 160, timestep: 1, max_timesteps: 500, vorticity_scale: 0.4367, expansion: 0.03, ambient_inflow: true, drag: 0.03 },
    renderer: { extinctionScale: -1.501, emissionScale: 1.028, anisotropy: 0.5438, skyColor: [0, 0, 0], sunColor: [0.5489, 0.5489, 0.5489], sunPower: 1.367, sunLatitude: 76.73, sunLongitude: 138.9, colliderSpec: [0.6667, 0.6013, 0.6013], colliderDiffuse: [1, 0, 0], colliderRoughness: 0.3419, exposure: 0.3665, gamma: 1.555, saturation: 1.026, show_bounds: true },
    parameters: { gravity: 0.02978, buoyancy: 0.009925, radiationLoss: 0.997, blast_height: 0.1, blast_radius: 0.08933, blast_velocity: 48.52, blast_heat_flux: 49.63, animation_period: 13.23, dust_inflow_rate: 4.962, dust_absorption: [0.7024, 0.7452, 0.8235], dust_scattering: [0.5613, 0.5613, 0.7843], TtoKelvin: 52.94 },
    camera: { pos: [428.5, 231.2, -137.9], tar: [95.48, 48.26, 85.76], near: 1, far: 20000 },
    programs: { common: common5, initial: initial1, inject: inject3, influence: influence1, collide: collide5, render: render1 }
});

Presets.add('Moving fireball II', {
    group: 'Smoke and fire',
    solver: { Nx: 128, Ny: 200, Nz: 128, timestep: 1, max_timesteps: 500, vorticity_scale: 0.2235, expansion: 0.005, ambient_inflow: true, drag: 0.03 },
    renderer: { extinctionScale: -2.2, emissionScale: -2.501, anisotropy: 0.5438, skyColor: [0, 0, 0], sunColor: [0.5489, 0.5489, 0.5489], sunPower: 2.318, sunLatitude: 60.52, sunLongitude: 0, colliderSpec: [0.6667, 0.6013, 0.6013], colliderDiffuse: [0.6148, 0.6481, 0.8039], colliderRoughness: 0.3419, exposure: 0.3665, gamma: 0.9594, saturation: 1.489, show_bounds: true },
    parameters: { gravity: 0.004411, buoyancy: 0.04411, radiationLoss: 0.9435, blast_height: 0.1, blast_radius: 0.08602, blast_velocity: 51.83, blast_heat_flux: 200, animation_period: 24.26, dust_inflow_rate: 5.185, dust_absorption: [0, 0, 0], dust_scattering: [0.8675, 0.8787, 0.9314], TtoKelvin: 2.509 },
    camera: { pos: [419.7, 221.5, -184.4], tar: [43.19, 66.65, 85.67], near: 1, far: 20000 },
    programs: { common: common6, initial: initial3, inject: inject3, influence: influence3, collide: collide5, render: render1 }
});

Presets.add('Moving fireball III', {
    group: 'Smoke and fire',
    solver: { Nx: 64, Ny: 256, Nz: 128, timestep: 1, max_timesteps: 1000, vorticity_scale: 0.1529, expansion: 0, ambient_inflow: true, drag: 0.03 },
    renderer: { extinctionScale: -2.03, emissionScale: -1.839, anisotropy: -0.05158, skyColor: [0, 0, 0], sunColor: [0.5489, 0.5489, 0.5489], sunPower: 1.698, sunLatitude: -12.58, sunLongitude: 91.31, colliderSpec: [0.6667, 0.6013, 0.6013], colliderDiffuse: [0.6148, 0.6481, 0.8039], colliderRoughness: 0.3419, exposure: 0.3665, gamma: 0.9594, saturation: 1.489, show_bounds: true },
    parameters: { gravity: 0.0003308, buoyancy: 0.001213, radiationLoss: 0.986, blast_height: 0.4882, blast_radius: 0.08271, blast_velocity: 1.434, blast_heat_flux: 44.11, animation_period: 15.44, dust_inflow_rate: 1.985, dust_absorption: [0.466, 0.466, 0.4706], dust_scattering: [0.8224, 0.8411, 0.902], TtoKelvin: 13.23 },
    camera: { pos: [410.6, 162.7, 69.49], tar: [-28.38, 122.7, 76.18], near: 1, far: 20000 },
    programs: { common: common7, initial: initial1, inject: inject4, influence: influence1, collide: collide5, render: render1 }
});

Presets.add('Dust devil', {
    group: 'Dust devils',
    solver: { Nx: 160, Ny: 256, Nz: 160, timestep: 1, max_timesteps: 200, vorticity_scale: 0.9062, expansion: 0, ambient_inflow: true, drag: 0.03, solid_floor: true },
    renderer: { extinctionScale: -2.956, emissionScale: 1.689, anisotropy: 0.3013, skyColor: [0, 0, 0], sunColor: [0.7255, 0.679, 0.4623], sunPower: 1.698, sunLatitude: 19.18, sunLongitude: 230.3, colliderSpec: [0.3431, 0.3431, 0.3431], colliderDiffuse: [0.8, 0.2, 0.2], colliderRoughness: 0.3308, exposure: 1.69, gamma: 1.489, saturation: 1.026, show_bounds: true },
    parameters: { viscosity: 0.2757, circulation: 0.408, buoyancy: 0.6727, A: 0.4, B: 0, scale_height: 0.1621, dust_inflow_rate: 10, dust_absorption: [0.8333, 0.8213, 0.6291], dust_scattering: [0.4608, 0.2036, 0.06324], TtoKelvin: 82.71 },
    camera: { pos: [-370.2, 316.6, -129.5], tar: [90.1, 125.2, 81.48], near: 1, far: 20000 },
    programs: { common: common8, initial: initial4, inject: inject5, influence: influence4, collide: collide6, render: render3 }
});

Presets.add('Dust devil II', {
    group: 'Dust devils',
    solver: { Nx: 160, Ny: 256, Nz: 160, timestep: 1, max_timesteps: 200, vorticity_scale: 0.1, expansion: 0, ambient_inflow: true, drag: 0.03, solid_floor: true },
    renderer: { extinctionScale: -1.501, emissionScale: 1.689, anisotropy: 0.3013, skyColor: [0, 0, 0], sunColor: [0.7255, 0.679, 0.4623], sunPower: 1.698, sunLatitude: 72.78, sunLongitude: 135, colliderSpec: [0.3431, 0.3431, 0.3431], colliderDiffuse: [0.8, 0.2, 0.2], colliderRoughness: 0.3308, exposure: 1.69, gamma: 1.489, saturation: 1.026, show_bounds: true },
    parameters: { viscosity: 0.1213, circulation: 0.02, buoyancy: 0.09925, A: 0.772, B: 3.419, scale_height: 0.0794, dust_inflow_rate: 10, dust_absorption: [0.8333, 0.8213, 0.6291], dust_scattering: [0.4608, 0.2036, 0.06324], TtoKelvin: 82.71 },
    camera: { pos: [-287.8, 290.1, 434.4], tar: [83.14, 110.8, 83.32], near: 1, far: 20000 },
    programs: { common: common8, initial: initial4, inject: inject6, influence: influence4, collide: collide6, render: render3 }
});

Presets.add('Dust devil III', {
    group: 'Dust devils',
    solver: { Nx: 128, Ny: 400, Nz: 128, timestep: 1, max_timesteps: 200, vorticity_scale: 0.1, expansion: 0, ambient_inflow: true, drag: 0.03, solid_floor: true },
    renderer: { extinctionScale: -0.1771, emissionScale: 1.689, anisotropy: -0.05158, skyColor: [0, 0, 0], sunColor: [1, 1, 1], sunPower: 1.235, sunLatitude: 19.18, sunLongitude: 218.4, colliderSpec: [0.3431, 0.3431, 0.3431], colliderDiffuse: [0.8, 0.2, 0.2], colliderRoughness: 0.3308, exposure: 1.69, gamma: 1.489, saturation: 1.026, show_bounds: true },
    parameters: { viscosity: 0.0772, circulation: 0.0375, buoyancy: 0.2316, A: 1.765, scale_height: 0.04301, dust_inflow_rate: 0.4411, dust_absorption: [0.04748, 0.3725, 0.3534], dust_scattering: [0.5588, 0.2398, 0.06574], TtoKelvin: 82.71 },
    camera: { pos: [492.7, 321.7, -377.8], tar: [78.41, 210.2, 41.29], near: 1, far: 20000 },
    programs: { common: common9, initial: initial4, inject: inject6, influence: influence4, collide: collide7, render: render3 }
});

Presets.add('Dye collision', {
    group: 'Ink and dye',
    solver: { Nx: 400, Ny: 160, Nz: 160, timestep: 1, max_timesteps: 1764, vorticity_scale: 0.2948, expansion: 0.02, ambient_inflow: true, drag: 0.03 },
    renderer: { extinctionScale: -1.368, emissionScale: -10, anisotropy: 0.566, skyColor: [0, 0, 0], sunColor: [1, 1, 1], sunPower: 1.235, sunLatitude: 48.95, sunLongitude: 166.7, colliderSpec: [0.3824, 0.3524, 0.3524], colliderDiffuse: [0.5, 0.09343, 0.03922], colliderRoughness: 0.09925, exposure: 2.351, gamma: 1.323, saturation: 0.9594, show_bounds: true },
    parameters: { inject_radius: 0.1654, inject_offset: 0, inject_period: 100, inject_velocity: 1.2, swing_angle: 19.85, swing_period: 49.63, dye_inflow_rate: 12, dye1_absorption: [0, 0, 0], dye1_scattering: [1, 1, 1], dye2_absorption: [0.6275, 0.6275, 0.6275], dye2_scattering: [0.1801, 0.5294, 0.07266] },
    camera: { pos: [205.9, 371.6, -545], tar: [202, 71.91, 71.51], near: 1, far: 20000 },
    programs: { common: common10, initial: initial5, inject: inject7, influence: influence5, collide: collide8, render: render4 }
});

Presets.add('Dye collision II', {
    group: 'Ink and dye',
    solver: { Nx: 400, Ny: 160, Nz: 160, timestep: 1, max_timesteps: 1764, vorticity_scale: 0.2691, expansion: 0.02, ambient_inflow: true, drag: 0.03 },
    renderer: { extinctionScale: -0.6321, emissionScale: -10, anisotropy: -0.4927, skyColor: [0, 0, 0], sunColor: [1, 1, 1], sunPower: 1.235, sunLatitude: 53.88, sunLongitude: 166.2, colliderSpec: [0.3824, 0.3524, 0.3524], colliderDiffuse: [0.5, 0.09343, 0.03922], colliderRoughness: 0.09925, exposure: 2.351, gamma: 1.092, saturation: 0.9594, show_bounds: true },
    parameters: { inject_radius: 0.1416, inject_offset: 0.2775, inject_period: 100, inject_velocity: 1.4, swing_angle: 59.79, swing_period: 54.93, dye_inflow_rate: 20, dye1_absorption: [1, 1, 1], dye1_scattering: [0.08824, 0.01557, 0.01557], dye2_absorption: [0.4804, 0.4804, 0.4804], dye2_scattering: [0.1471, 0.1471, 0.1471] },
    camera: { pos: [206.5, 504.8, 602.5], tar: [206.6, 63.2, 78.23], near: 1, far: 20000 },
    programs: { common: common10, initial: initial5, inject: inject8, influence: influence6, collide: collide9, render: render4 }
});

Presets.add('Ink mix', {
    group: 'Ink and dye',
    solver: { Nx: 400, Ny: 64, Nz: 400, timestep: 1.213, max_timesteps: 500, vorticity_scale: 0.05459, expansion: 0, ambient_inflow: true, drag: 0.01 },
    renderer: { extinctionScale: 0.2199, emissionScale: -10, anisotropy: 0.5438, skyColor: [0, 0, 0], sunColor: [0.5489, 0.5489, 0.5489], sunPower: 0.6393, sunLatitude: 31.08, sunLongitude: 83.37, colliderSpec: [0.3824, 0.3524, 0.3524], colliderDiffuse: [0.5, 0.09343, 0.03922], colliderRoughness: 0.09925, exposure: 2.572, gamma: 1.323, saturation: 1, show_bounds: true },
    parameters: { inject_radius: 0.15, inject_period: 400, inject_angle: 360, inject_velocity: 1, ink_inflow_rate: 0.05 },
    camera: { pos: [-136.6, 607.3, -289.6], tar: [195.4, -7.663, 179.4], near: 1, far: 20000 },
    programs: { common: common11, initial: initial6, inject: inject9, influence: influence7, collide: collide10, render: render4 }
});

Presets.add('Ink mix II', {
    group: 'Ink and dye',
    solver: { Nx: 512, Ny: 3, Nz: 512, timestep: 1.213, max_timesteps: 1000, vorticity_scale: 0.1747, expansion: 0, ambient_inflow: true, drag: 0.01 },
    renderer: { extinctionScale: -0.3095, emissionScale: -10, anisotropy: -0.2721, skyColor: [0, 0, 0], sunColor: [1, 1, 1], sunPower: 2.294, sunLatitude: 29.1, sunLongitude: 190.6, colliderSpec: [0.3824, 0.3524, 0.3524], colliderDiffuse: [0.5, 0.09343, 0.03922], colliderRoughness: 0.09925, exposure: 3.234, gamma: 1.323, saturation: 0.9925, show_bounds: true },
    parameters: { inject_radius: 0.05955, inject_period: 163.2, inject_angle: 186.6, inject_velocity: 4, ink_inflow_rate: 0.15 },
    camera: { pos: [754.6, 607.8, 256.6], tar: [274.6, -83.47, 255], near: 1, far: 20000 },
    programs: { common: common12, initial: initial4, inject: inject10, influence: influence7, collide: collide11, render: render5 }
});

Presets.add('Vortex street', {
    group: 'Vortex streets',
    solver: { Nx: 512, Ny: 1024, Nz: 4, timestep: 1, max_timesteps: 10000, vorticity_scale: 0.07643, expansion: 0, ambient_inflow: true },
    renderer: { extinctionScale: 1.808, emissionScale: -3.163, anisotropy: -0.05158, skyColor: [0.5098, 0.4448, 0.4448], sunColor: [0.5489, 0.5489, 0.5489], sunPower: 1.301, sunLatitude: 25.13, sunLongitude: 273.9, colliderSpec: [0.3431, 0.3431, 0.3431], colliderDiffuse: [0.8, 0.2, 0.2], colliderRoughness: 0.3308, exposure: 3.454, gamma: 1.224, saturation: 1, show_bounds: true },
    parameters: { inflow_spacing: 0.2095, inflow_velocity: 5.6, collider_width: 0.2316 },
    camera: { pos: [245.6, 418.5, -1373], tar: [248.8, 506.9, 49.19], near: 1, far: 20000 },
    programs: { common: common13, initial: initial4, inject: inject11, influence: influence7, collide: collide12, render: render3 }
});

Presets.add('Vortex street II', {
    group: 'Vortex streets',
    solver: { Nx: 512, Ny: 1024, Nz: 2, timestep: 1, max_timesteps: 10000, vorticity_scale: 0.07643, expansion: 0, ambient_inflow: true },
    renderer: { extinctionScale: 0.2, emissionScale: -3.163, anisotropy: -0.05158, skyColor: [0.5098, 0.4448, 0.4448], sunColor: [0.5489, 0.5489, 0.5489], sunPower: 1.301, sunLatitude: 25.13, sunLongitude: 273.9, colliderSpec: [0.3431, 0.3431, 0.3431], colliderDiffuse: [0.8, 0.2, 0.2], colliderRoughness: 0.3308, exposure: 2.572, gamma: 1.753, saturation: 1, show_bounds: true },
    parameters: { inflow_spacing: 0.2095, inflow_velocity: 5.5, collider_width: 0.08 },
    camera: { pos: [248.3, 559.3, -1378], tar: [237.9, 530.3, 46.09], near: 1, far: 20000 },
    programs: { common: common14, initial: initial4, inject: inject12, influence: influence7, collide: collide12, render: render3 }
});

Presets.add('Vortex street III', {
    group: 'Vortex streets',
    solver: { Nx: 512, Ny: 1024, Nz: 2, timestep: 1, max_timesteps: 10000, vorticity_scale: 0.07643, expansion: 0, ambient_inflow: true },
    renderer: { extinctionScale: 0.4845, emissionScale: -3.163, anisotropy: -0.05158, skyColor: [0.5098, 0.4448, 0.4448], sunColor: [0.5489, 0.5489, 0.5489], sunPower: 1.301, sunLatitude: 25.13, sunLongitude: 273.9, colliderSpec: [0.5, 0.5, 0.5], colliderDiffuse: [0.8, 0.2, 0.2], colliderRoughness: 0.2, exposure: 3.454, gamma: 1.489, saturation: 0.6286, show_bounds: true },
    parameters: { inflow_spacing: 0.1654, inflow_velocity: 8.602, collider_width: 0.2095 },
    camera: { pos: [252.8, 477.5, -1270], tar: [249.6, 511.3, 15.64], near: 1, far: 20000 },
    programs: { common: common14, initial: initial4, inject: inject13, influence: influence7, collide: collide12, render: render3 }
});

Presets.add('Vortex street IV', {
    group: 'Vortex streets',
    solver: { Nx: 512, Ny: 1024, Nz: 4, timestep: 1, max_timesteps: 10000, vorticity_scale: 0, expansion: 0, ambient_inflow: true },
    renderer: { extinctionScale: 2.205, emissionScale: -3.163, anisotropy: -0.05158, skyColor: [0.5098, 0.4448, 0.4448], sunColor: [0.5489, 0.5489, 0.5489], sunPower: 1.301, sunLatitude: 25.13, sunLongitude: 273.9, colliderSpec: [0.3431, 0.3431, 0.3431], colliderDiffuse: [0.8, 0.2, 0.2], colliderRoughness: 0.3308, exposure: 3.454, gamma: 1.224, saturation: 1, show_bounds: true },
    parameters: { inflow_spacing: 0.2095, inflow_velocity: 4.963, collider_width: 0.08823 },
    camera: { pos: [263.8, 466, -1370], tar: [259.7, 528.3, 53.61], near: 1, far: 20000 },
    programs: { common: common13, initial: initial4, inject: inject14, influence: influence7, collide: collide12, render: render3 }
});

Presets.add('Nuke', {
    group: 'Early nukes',
    solver: { Nx: 128, Ny: 300, Nz: 128, timestep: 1, max_timesteps: 170, vorticity_scale: 0.613, expansion: 0.003, ambient_inflow: true, drag: 0.03, solid_floor: true },
    renderer: { extinctionScale: 2.376, emissionScale: 2.384, anisotropy: 0.5438, skyColor: [0.09496, 0.1603, 0.3725], sunColor: [1, 1, 1], sunPower: 0.7716, sunLatitude: 31.09, sunLongitude: 170.7, colliderSpec: [0.3431, 0.3431, 0.3431], colliderDiffuse: [0.8, 0.2, 0.2], colliderRoughness: 0.3308, exposure: 2.351, gamma: 1.82, saturation: 1.059, show_bounds: true, multiple_scattering: 0.4 },
    parameters: { gravity: 0.0005629, buoyancy: 0.0008823, radiationLoss: 0.9957, blast_height: 0.09925, blast_radius: 0.08271, blast_velocity: 0.01103, blast_heat_flux: 500, blast_duration: 1.238, dust_inflow_rate: 0.3308, dust_absorption: [0.3172, 0.4902, 0.4698], dust_scattering: [0.7451, 0.7, 0.4894], TtoKelvin: 158.7 },
    camera: { pos: [-276.5, 175.3, 535.4], tar: [50.42, 153.7, 81.1], near: 1, far: 20000 },
    programs: { common: common15, initial: initial7, inject: inject15, influence: influence8, collide: collide11, render: render6 }
});

Presets.add('Nuke II', {
    group: 'Early nukes',
    solver: { Nx: 192, Ny: 256, Nz: 192, timestep: 1, max_timesteps: 170, vorticity_scale: 0.99, expansion: 0.0075, ambient_inflow: true, drag: 0.03, solid_floor: true },
    renderer: { extinctionScale: 1.411, emissionScale: -0.5158, anisotropy: 0.5438, skyColor: [0.09496, 0.1603, 0.3725], sunColor: [1, 1, 1], sunPower: 0.7716, sunLatitude: 31.09, sunLongitude: 170.7, colliderSpec: [0.3431, 0.3431, 0.3431], colliderDiffuse: [0.8, 0.2, 0.2], colliderRoughness: 0.3308, exposure: 2.351, gamma: 1.82, saturation: 1.059, show_bounds: true, multiple_scattering: 0.4 },
    parameters: { gravity: 0.009925, buoyancy: 0.06617, radiationLoss: 0.9915, blast_height: 0.1092, blast_radius: 0.09374, blast_velocity: 1, blast_heat_flux: 170.9, blast_duration: 5.404, dust_inflow_rate: 4.962, dust_absorption: [0.3172, 0.4902, 0.4698], dust_scattering: [0.692, 0.8488, 0.8824], TtoKelvin: 29.78 },
    camera: { pos: [-295, 313.3, -185.3], tar: [93.78, 93.03, 110.9], near: 1, far: 20000 },
    programs: { common: common16, initial: initial7, inject: inject15, influence: influence9, collide: collide11, render: render6 }
});

Presets.add('Nuke III', {
    group: 'Early nukes',
    solver: { Nx: 200, Ny: 400, Nz: 200, timestep: 1, max_timesteps: 170, vorticity_scale: 0.8953, expansion: 0.03, ambient_inflow: true, drag: 0.03, solid_floor: true },
    renderer: { extinctionScale: 0.8816, emissionScale: 1.91, anisotropy: 0.5438, skyColor: [0, 0, 0], sunColor: [0.5489, 0.5489, 0.5489], sunPower: 1.169, sunLatitude: 33.07, sunLongitude: 222.3, colliderSpec: [0.5, 0.5, 0.5], colliderDiffuse: [0.8, 0.2, 0.2], colliderRoughness: 0.2, exposure: 2.351, gamma: 1.82, saturation: 1.026, show_bounds: true, multiple_scattering: 0.4 },
    parameters: { gravity: 0.009925, buoyancy: 0.4191, radiationLoss: 0.9893, blast_height: 0.06948, blast_radius: 0.04963, blast_velocity: 0.1434, blast_heat_flux: 55, blast_duration: 5.404, dust_inflow_rate: 4.962, dust_absorption: [0.4912, 0.5176, 0.7157], dust_scattering: [0.3845, 0.3845, 0.7843], TtoKelvin: 82.71 },
    camera: { pos: [411.5, 270, 805.9], tar: [100, 200, 100], near: 1, far: 20000 },
    programs: { common: common16, initial: initial7, inject: inject15, influence: influence9, collide: collide11, render: render7 }
});

})();
