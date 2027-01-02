// Sparks (see js/sparks.js). Each instance is a small quad around the streak which one of them leaves on the film while the shutter is open
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D paths_sampler;   // one row for each fragment: when it sets off, how long it lasts for, and its radius; its color, and how much redder that becomes; then points along its path
uniform sampler2D scene_sampler;   // distance to whatever solid thing the camera sees, in the alpha channel
uniform sampler2D gas_sampler;     // the same for the gas, but negative
uniform vec2  uImageSize;          // size of these two, in pixels
uniform int   uFirst;              // number of the first fragment to draw
uniform int   uEach;               // number of instances for each: itself, and the sparks which it sheds
uniform float uTime;
uniform float uShutter;            // how long the shutter is open for
uniform float uHidden;             // how far into the gas they can still be seen
uniform vec3  uOrigin;             // center of the floor
uniform vec3  uWind;

uniform vec2  uResolution;
uniform vec3  uCamPos;
uniform vec3  uCamDir;
uniform vec3  uCamX;
uniform vec3  uCamY;
uniform float uTanHalfFov;
uniform vec3  uAirScattering;
uniform float uHazeExtinction;

uniform float uGlow;               // (see Sparks.defaults)
uniform float uSparkGlow;
uniform float uSparkSize;
uniform vec3  uSparkColor;
uniform vec2  uLasts;
uniform float uSpeed;
uniform float uKeeps;
uniform float uDrag;
uniform float uFalls;
uniform float uGlitter;

flat out vec3  vLight;
flat out vec4  vEnds;              // of the streak, in pixels
flat out float vRadius;

const int SAMPLES = 24;
const int HEADER = 2;

vec4 random4(in ivec2 seed)
{
    uvec4 v = uvec4(seed.x, seed.y, seed.x + 5531*seed.y, 77)*1664525u + 1013904223u;
    v.x += v.y*v.w; v.y += v.z*v.x; v.z += v.x*v.y; v.w += v.y*v.z;
    v ^= v >> 16u;
    v.x += v.y*v.w; v.y += v.z*v.x; v.z += v.x*v.y; v.w += v.y*v.z;
    return vec4(v >> 8u)/16777216.0;
}

// Where a fragment is after a given fraction of its life, and how strongly it is burning
vec4 pathAt(in int piece, in float fraction)
{
    float f = clamp(fraction, 0.0, 1.0);
    int i = min(int(sqrt(f)*float(SAMPLES - 1)), SAMPLES - 2);
    vec2 t = vec2(i, i + 1)/float(SAMPLES - 1);
    t *= t;
    return mix(texelFetch(paths_sampler, ivec2(HEADER + i, piece), 0), texelFetch(paths_sampler, ivec2(HEADER + i + 1, piece), 0), clamp((f - t.x)/(t.y - t.x), 0.0, 1.0));
}

// Pixel coordinates, and the distance in front of the camera
vec3 project(in vec3 p)
{
    vec3 d = p - uCamPos;
    float z = dot(d, uCamDir);
    vec2 ndc = vec2(dot(d, uCamX)*uResolution.y/uResolution.x, dot(d, uCamY))/(uTanHalfFov*max(1.0e-3, z));
    return vec3((0.5*ndc + 0.5)*uResolution, z);
}

void main()
{
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // (out of sight)
    vLight = vec3(0.0);
    vEnds = vec4(0.0);
    vRadius = 1.0;

    int piece = uFirst + gl_InstanceID/uEach;
    int n = gl_InstanceID % uEach;
    vec4 when = texelFetch(paths_sampler, ivec2(0, piece), 0);
    vec4 color = texelFetch(paths_sampler, ivec2(1, piece), 0);
    float age = uTime - when.x;
    float life = when.y;
    float radius = when.z;
    if (age <= 0.0) return;

    vec3 a, b, light;
    if (n == 0)
    {
        // The fragment itself
        float before = max(0.0, age - uShutter);
        if (before >= life) return;
        vec4 p = pathAt(piece, before/life), q = pathAt(piece, age/life);
        a = p.xyz;
        b = q.xyz;
        float bright = random4(ivec2(piece, 0)).x; // (those made of hot metal are not all as hot)
        light = uGlow*max(p.w, q.w)*mix(1.0, 0.15 + 1.5*bright*bright, color.a)*color.rgb*mix(vec3(1.0), vec3(1.0, 0.50, 0.25), color.a*min(1.0, age/life));
    }
    else
    {
        // A spark which it shed somewhere along its way
        vec4 r = random4(ivec2(piece, n));
        vec4 s = random4(ivec2(piece + 7919, n));
        float shed = (float(n - 1) + r.x)/float(uEach - 1)*life;
        float old = age - shed;
        float lasts = mix(uLasts.x, uLasts.y, r.y*r.y);
        if (old <= 0.0 || old >= lasts) return;
        float dt = 0.02*life;
        vec4 start = pathAt(piece, shed/life);
        vec3 velocity = uKeeps*(pathAt(piece, (shed + dt)/life).xyz - start.xyz)/dt;
        float y = 2.0*r.z - 1.0, angle = 6.2831853*r.w;
        velocity += uSpeed*(0.3 + 1.2*s.x)*vec3(sqrt(1.0 - y*y)*vec2(cos(angle), sin(angle)), y).xzy;
        vec3 final = uWind - vec3(0.0, uFalls*(0.5 + s.y), 0.0);
        float before = max(0.0, old - uShutter);
        a = start.xyz + final*before + (velocity - final)*(1.0 - exp(-uDrag*before))/uDrag;
        b = start.xyz + final*old + (velocity - final)*(1.0 - exp(-uDrag*old))/uDrag;
        float f = old/lasts;
        float flicker = mix(1.0, 2.2*pow(random4(ivec2(piece*131 + n, int(floor(uTime*24.0 + 9.0*s.z)))).x, 3.0), uGlitter);
        light = uSparkGlow*(0.4 + 1.2*s.w)*min(1.0, 2.0*start.w)*(1.0 - f*f)*flicker*uSparkColor*mix(vec3(1.0), vec3(1.0, 0.45, 0.22), f);
        radius *= uSparkSize;
    }
    a += uOrigin;
    b += uOrigin;
    if (max(a.y, b.y) < uOrigin.y) return;

    // Is it in front of everything else?
    vec3 p = project(a), q = project(b);
    if (min(p.z, q.z) < 0.02) return;
    ivec2 texel = ivec2(q.xy/uResolution*uImageSize);
    if (any(lessThan(texel, ivec2(0))) || any(greaterThanEqual(texel, ivec2(uImageSize)))) return;
    float distance = length(b - uCamPos);
    if (texelFetch(scene_sampler, texel, 0).a < distance) return;
    float gas = texelFetch(gas_sampler, texel, 0).a;
    if (gas < 0.0) light *= exp(-max(0.0, distance + gas)/uHidden);
    light *= exp(-distance*(uAirScattering + uHazeExtinction));

    // Those which are smaller than a pixel are fainter instead
    float pixels = radius*uResolution.y/(2.0*uTanHalfFov*q.z);
    vRadius = max(0.85, pixels);
    vLight = light*min(1.0, pixels/vRadius);
    vEnds = vec4(p.xy, q.xy);

    vec2 along = q.xy - p.xy;
    along = (dot(along, along) > 1.0e-4) ? normalize(along) : vec2(1.0, 0.0);
    vec2 corner = vec2((gl_VertexID & 1) == 0 ? -1.0 : 1.0, (gl_VertexID & 2) == 0 ? -1.0 : 1.0);
    vec2 pixel = ((corner.x < 0.0) ? p.xy : q.xy) + 2.0*vRadius*(corner.x*along + corner.y*vec2(-along.y, along.x));
    gl_Position = vec4(2.0*pixel/uResolution - 1.0, 0.0, 1.0);
}
