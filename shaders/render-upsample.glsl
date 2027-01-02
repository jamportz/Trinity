//////////////////////////////////////////////////////////////////////////////////////////////////////
// Builds up a detailed image while everything is moving.
//
// There is only time to take a few samples for each new image, and they are noisy. So they are spread out on a coarser grid of pixels, which is shifted
// slightly each time. This combines them with the previous result, after moving that to allow for the motion of the camera and the gas. If it no longer
// agrees with the new samples nearby, it is brought into their range. (See "A Survey of Temporal Antialiasing Techniques", Yang, Liu & Salvi, 2020)
//
// The light and the finest details only change when a new timestep has been worked out. On a slow machine there can be many images before the next one,
// so these changes are spread out over all of them.
//////////////////////////////////////////////////////////////////////////////////////////////////////

layout(location = 0) out vec4 result_out; // the color, and how many samples went into it (up to a limit, and negative for gas)

uniform sampler2D image_sampler;     // the new samples, and the distance to what they show (negative if that is gas)
uniform sampler2D history_sampler;   // the previous result
uniform sampler2D exposure_sampler;
uniform bool  uAutoExposure;
uniform float uExposure;
uniform vec2  uImageSize;            // in pixels
uniform vec2  uOutputSize;
uniform vec2  uJitter;               // where the new samples are within their pixels
uniform bool  uKeep;                 // is the previous result any use?

uniform vec3  uCamPos;               // the camera, now and for the previous result
uniform vec3  uCamDir;
uniform vec3  uCamX;
uniform vec3  uCamY;
uniform float uTanHalfFov;
uniform vec3  uOldPos;
uniform vec3  uOldDir;
uniform vec3  uOldX;
uniform vec3  uOldY;
uniform float uOldTanHalfFov;

uniform float uMoved;                // time simulated since then, in timesteps
uniform float uFade;                 // how much of the change due to the last timestep is still to come
uniform sampler3D motion_sampler;    // how the gas moves (see render-volume.glsl)
uniform float uBehind;
uniform vec3  uOldVolMin;
uniform float uOldDL;

// Average in a space where the brightest samples do not count for more than what can be seen of them, and with the brightness separate from the hue
float gain;
vec3 squash(in vec3 c)
{
    c /= 1.0 + gain*max(c.r, max(c.g, c.b));
    return vec3(0.25*(c.r + c.b) + 0.5*c.g, 0.5*(c.r - c.b), 0.5*c.g - 0.25*(c.r + c.b));
}
vec3 unsquash(in vec3 c)
{
    c = max(vec3(0.0), vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z));
    return c/max(1.0e-4, 1.0 - gain*max(c.r, max(c.g, c.b)));
}

// Sharper than bilinear interpolation (this is a Catmull-Rom spline, without its corners, see "Filmic SMAA", Jimenez, 2016)
vec4 sampleHistory(in vec2 x)
{
    vec2 center = floor(x - 0.5) + 0.5;
    vec2 f = x - center;
    vec2 w0 = f*(-0.5 + f*(1.0 - 0.5*f));
    vec2 w1 = 1.0 + f*f*(-2.5 + 1.5*f);
    vec2 w2 = f*(0.5 + f*(2.0 - 1.5*f));
    vec2 w3 = f*f*(-0.5 + 0.5*f);
    vec2 w12 = w1 + w2;
    vec2 a = (center - 1.0)/uOutputSize, b = (center + w2/w12)/uOutputSize, c = (center + 2.0)/uOutputSize;
    vec4 sum = textureLod(history_sampler, vec2(b.x, a.y), 0.0)*w12.x*w0.y + textureLod(history_sampler, vec2(a.x, b.y), 0.0)*w0.x*w12.y +
               textureLod(history_sampler, b, 0.0)*w12.x*w12.y + textureLod(history_sampler, vec2(c.x, b.y), 0.0)*w3.x*w12.y +
               textureLod(history_sampler, vec2(b.x, c.y), 0.0)*w12.x*w3.y;
    return vec4(max(vec3(0.0), sum.rgb/(w12.x*(w0.y + w12.y + w3.y) + (w0.x + w3.x)*w12.y)), texelFetch(history_sampler, ivec2(x), 0).a);
}

void main()
{
    float stops = uExposure;
    if (uAutoExposure) stops += log2(0.18) - texelFetch(exposure_sampler, ivec2(0), 0).x/log(2.0);
    gain = exp2(stops);

    // The new samples around here
    vec2 ratio = uOutputSize/uImageSize;
    vec2 p = gl_FragCoord.xy/ratio;
    ivec2 center = ivec2(floor(p - uJitter + 0.5));
    ivec2 last = ivec2(uImageSize) - 1;
    float depth = texelFetch(image_sampler, clamp(center, ivec2(0), last), 0).a;
    bool gas = (depth < 0.0);
    vec3 mean = vec3(0.0), square = vec3(0.0), close = vec3(0.0);
    float total = 0.0, weight = 0.0;
    for (int j=-1; j<=1; ++j)
        for (int i=-1; i<=1; ++i)
        {
            ivec2 q = center + ivec2(i, j);
            vec4 s = texelFetch(image_sampler, clamp(q, ivec2(0), last), 0);
            vec3 c = squash(s.rgb);
            vec2 d = vec2(q) + uJitter - p;
            float w = exp(-1.5*dot(d, d));
            mean += w*c;
            square += w*c*c;
            total += w;

            // Only those which are really within this pixel, or nearly, are added to the result. (Gas is noisier, and not so sharp)
            d *= gas ? min(ratio, vec2(1.3)) : ratio;
            w = exp(-2.0*dot(d, d));
            close += w*c;
            weight += w;
        }
    mean /= total;
    vec3 deviation = sqrt(max(vec3(0.0), square/total - mean*mean));

    // Where was this before?
    float aspect = uOutputSize.x/uOutputSize.y;
    vec2 ndc = 2.0*gl_FragCoord.xy/uOutputSize - 1.0;
    vec3 x = uCamPos + abs(depth)*normalize(uCamDir + uTanHalfFov*(ndc.x*aspect*uCamX + ndc.y*uCamY));
    if (gas && uMoved > 0.0)
    {
        vec3 uvw = toVolume(x);
        vec3 motion = textureLod(motion_sampler, uvw - uBehind*textureLod(motion_sampler, uvw, 0.0).xyz/vec3(uN), 0.0).xyz;
        x = uOldVolMin + (trueScale(uvw*vec3(uN) + uMoved*motion) + GRID_CENTER*uL/uDL)*uOldDL;
    }
    x -= uOldPos;
    float z = dot(x, uOldDir);
    vec2 before = (0.5 + 0.5*vec2(dot(x, uOldX)/aspect, dot(x, uOldY))/(max(z, 1.0e-6)*uOldTanHalfFov))*uOutputSize;

    vec3 result = vec3(0.0);
    float known = 0.0, count = 0.0;
    if (uKeep && z > 0.0 && all(greaterThan(before, vec2(0.0))) && all(lessThan(before, uOutputSize)))
    {
        vec2 motion = before - gl_FragCoord.xy;
        vec4 history = (dot(motion, motion) < 0.01) ? texelFetch(history_sampler, ivec2(gl_FragCoord.xy), 0) : sampleHistory(before);
        vec3 previous = squash(history.rgb) - mean;
        vec3 range = deviation*(1.0 + 4.0*uFade) + 0.003 + 0.03*uFade;
        vec3 outside = abs(previous)/range;
        float excess = max(1.0, max(outside.x, max(outside.y, outside.z)));
        result = mean + previous/excess;
        known = min(abs(history.a), 16.0)/excess;
        if (gas != (history.a < 0.0)) known *= 0.3;
        count = min(known, max(gas ? 4.0 : 8.0, 1.2*uFade/max(0.05, 1.0 - uFade)));
    }

    // Until there are enough, make up the rest from further away
    float missing = max(0.0, 0.5 - count - weight);
    result = (result*count + close + mean*missing)/(count + weight + missing);
    result_out = vec4(min(unsquash(result), vec3(6.0e4)), gas ? -known - weight : known + weight);
    if (any(isnan(result_out))) result_out = vec4(0.0);
}
