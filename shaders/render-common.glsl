//////////////////////////////////////////////////////////////////////////////////////////////////////
// Shared by all the rendering passes: the geometry of the volume, and the environment which lights it.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform vec3  uVolMin;       // world-space bounds of the volume
uniform vec3  uVolMax;
uniform vec3  uL;            // world-space extents of the volume
uniform float uDL;           // size of the (smallest) voxels of the velocity grid
uniform ivec3 uN;            // resolution of the velocity grid
uniform float uTime;

uniform vec3  uSunDir;       // direction towards the sun
uniform vec3  uSunLight;     // irradiance of the sun at the ground (on a surface facing it)
uniform vec3  uSkyColor;     // radiance of the sky, if it is uniform, otherwise a scale factor
uniform bool  uAtmosphere;   // is the sky that of a physical atmosphere?
uniform sampler2D sky_sampler;

uniform bool  uGround;       // is there a ground plane, at the floor of the volume?
uniform vec3  uGroundColor;

const float PI_ = 3.141592653589793;
const float FAINT = 1.0e-5;  // (see render-emission.glsl)

// The light of the fireball is tabulated by direction, on an octahedron which is unfolded so that the lower half is in the middle
const float FIREBALL_RADIUS = 1.7;  // of the part which is taken into account, relative to the root mean square

vec2 directionToMap(in vec3 dir)
{
    dir /= abs(dir.x) + abs(dir.y) + abs(dir.z);
    vec2 f = (dir.y > 0.0) ? (1.0 - abs(dir.zx))*vec2(dir.x < 0.0 ? -1.0 : 1.0, dir.z < 0.0 ? -1.0 : 1.0) : dir.xz;
    return 0.5 + 0.5*f;
}

vec3 mapToDirection(in vec2 uv)
{
    vec2 f = 2.0*uv - 1.0;
    float y = abs(f.x) + abs(f.y) - 1.0;
    if (y > 0.0) f = (1.0 - abs(f.yx))*vec2(f.x < 0.0 ? -1.0 : 1.0, f.y < 0.0 ? -1.0 : 1.0);
    return normalize(vec3(f.x, y, f.y));
}

// The sky is tabulated by azimuth relative to the sun, and elevation (with more resolution near the horizon)
uniform vec3 uSkyGlow; // light of a city at night, scattered by the air above it
vec3 skyRadiance(in vec3 dir)
{
    if (!uAtmosphere) return uSkyColor;
    vec2 a = dir.xz;
    vec2 b = uSunDir.xz;
    float c = clamp(dot(a, b)/max(1.0e-6, length(a)*length(b)), -1.0, 1.0);
    vec2 uv = vec2(acos(c)/PI_, sqrt(asin(clamp(dir.y, 0.0, 1.0))/(0.5*PI_)));
    return uSkyColor*textureLod(sky_sampler, uv, 0.0).rgb + uSkyGlow*(0.25 + 0.75*exp(-6.0*max(0.0, dir.y)));
}

// Distances along a ray at which it enters and leaves a box
bool intersectBox(in vec3 pos, in vec3 dir, in vec3 lo, in vec3 hi, out float t0, out float t1)
{
    vec3 inv = 1.0/(dir + vec3(equal(dir, vec3(0.0)))*1.0e-12);
    vec3 a = (lo - pos)*inv;
    vec3 b = (hi - pos)*inv;
    vec3 tmin = min(a, b);
    vec3 tmax = max(a, b);
    t0 = max(max(tmin.x, tmin.y), tmin.z);
    t1 = min(min(tmax.x, tmax.y), tmax.z);
    return t1 > max(t0, 0.0);
}
