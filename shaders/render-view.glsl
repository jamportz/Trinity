//////////////////////////////////////////////////////////////////////////////////////////////////////
// Shared by the passes which draw the image (render-scene and render-volume): the camera, and the air between it and whatever it sees
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform vec2  uResolution;
uniform vec3  uCamPos;
uniform vec3  uCamDir;
uniform vec3  uCamX;
uniform vec3  uCamY;
uniform float uTanHalfFov;
uniform int   uSampleIndex;
uniform vec2  uJitter;             // where to take the sample within each pixel, or negative to choose at random
uniform bool  uTransparent;        // leave out the background, and store the opacity of the volume

uniform vec3  uAirScattering;      // extinction by the air at the ground, for each color, per meter
uniform float uHazeExtinction;     // the same for haze (both are zero if there is none)

uint rngState;

float rand()
{
    // PCG, see "Hash Functions for GPU Rendering", Jarzynski & Olano (2020)
    rngState = rngState*747796405u + 2891336453u;
    uint w = ((rngState >> ((rngState >> 28u) + 4u)) ^ rngState)*277803737u;
    w = (w >> 22u) ^ w;
    return float(w >> 8u)/16777216.0;
}

// A random number for this pixel which is as different as possible from those of its neighbors, and from the last few images. So the
// noise cancels out when they are averaged (see "Next Generation Post Processing in Call of Duty: Advanced Warfare", Jimenez, 2014)
vec2 dithers() // (two of them, which are independent)
{
    vec2 p = floor(gl_FragCoord.xy) + 5.588238*float(uSampleIndex % 64);
    return fract(52.9829189*fract(vec2(dot(p, vec2(0.06711056, 0.00583715)), dot(p, vec2(0.00583715, 0.06711056)))));
}

float dither() { return dithers().x; }

// Direction of the ray through this pixel. It is jittered for antialiasing (in the same way by both passes)
vec3 cameraRay()
{
    rngState = (uint(gl_FragCoord.x)*1973u + uint(gl_FragCoord.y)*9277u + uint(uSampleIndex)*26699u) | 1u;
    rand();
    vec2 jitter = vec2(rand(), rand());
    if (uJitter.x >= 0.0) jitter = uJitter;
    vec2 ndc = 2.0*(floor(gl_FragCoord.xy) + jitter)/uResolution - 1.0;
    return normalize(uCamDir + uTanHalfFov*(ndc.x*uResolution.x/uResolution.y*uCamX + ndc.y*uCamY));
}

// Integral along part of a ray of something whose density falls off exponentially with height
float column(in float height, in float slope, in float t, in float scale)
{
    float a = slope*t/scale;
    return exp(-max(0.0, height)/scale)*t*(abs(a) < 1.0e-3 ? 1.0 - 0.5*a : (1.0 - exp(-clamp(a, -60.0, 60.0)))/a);
}

// Fraction of light (of each color) which gets through the air between two points. The air thins out with height, and the haze sooner
vec3 airTransmittance(in vec3 pos, in vec3 dir, in float t)
{
    float height = pos.y - uVolMin.y;
    return exp(-uAirScattering*column(height, dir.y, t, 8.0e3) - uHazeExtinction*column(height, dir.y, t, 1.2e3));
}

// What can be seen through an infinite distance of haze, in a given direction. Nearer things fade towards this
vec3 horizonRadiance(in vec3 dir)
{
    return skyRadiance(normalize(vec3(dir.x, 0.012*length(dir.xz), dir.z)));
}
