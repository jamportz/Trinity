//////////////////////////////////////////////////////////////////////////////////////////////////////
// Builds up a detailed image while everything is moving.
//
// There is only time to take a few samples for each new image, and they are noisy. So they are spread out on a coarser grid of pixels, which is shifted
// slightly each time. This combines them with the previous result, after moving that to allow for the motion of the camera and the gas. If it no longer
// agrees with the new samples nearby, it is brought into their range. (See "A Survey of Temporal Antialiasing Techniques", Yang, Liu & Salvi, 2020)
//////////////////////////////////////////////////////////////////////////////////////////////////////

layout(location = 0) out vec4 result_out; // the color, and how many samples went into it (up to a limit)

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

uniform sampler3D V_sampler;         // velocity of the gas
uniform vec3  uVolMin;
uniform vec3  uL;
uniform float uElapsed;              // time simulated since the previous result

// Average in a space where the brightest samples do not count for more than what can be seen of them
float gain;
vec3 squash(in vec3 c)   { return c/(1.0 + gain*max(c.r, max(c.g, c.b))); }
vec3 unsquash(in vec3 c) { return c/max(1.0e-4, 1.0 - gain*max(c.r, max(c.g, c.b))); }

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
    return max(vec4(0.0), sum/(w12.x*(w0.y + w12.y + w3.y) + (w0.x + w3.x)*w12.y));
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
    vec3 mean = vec3(0.0), square = vec3(0.0), close = vec3(0.0);
    float total = 0.0, weight = 0.0, depth = 0.0;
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

            // Only those which are really within this pixel, or nearly, are added to the result
            d *= ratio;
            w = exp(-2.0*dot(d, d));
            close += w*c;
            weight += w;
            if (i == 0 && j == 0) depth = s.a;
        }
    mean /= total;
    vec3 deviation = sqrt(max(vec3(0.0), square/total - mean*mean));

    // Where was this before?
    float aspect = uOutputSize.x/uOutputSize.y;
    vec2 ndc = 2.0*gl_FragCoord.xy/uOutputSize - 1.0;
    vec3 x = uCamPos + abs(depth)*normalize(uCamDir + uTanHalfFov*(ndc.x*aspect*uCamX + ndc.y*uCamY));
    if (depth < 0.0) x -= uElapsed*textureLod(V_sampler, (x - uVolMin)/uL, 0.0).xyz;
    x -= uOldPos;
    float z = dot(x, uOldDir);
    vec2 before = (0.5 + 0.5*vec2(dot(x, uOldX)/aspect, dot(x, uOldY))/(max(z, 1.0e-6)*uOldTanHalfFov))*uOutputSize;

    vec3 result = vec3(0.0);
    float count = 0.0;
    if (uKeep && z > 0.0 && all(greaterThan(before, vec2(0.0))) && all(lessThan(before, uOutputSize)))
    {
        vec2 motion = before - gl_FragCoord.xy;
        vec4 history = (dot(motion, motion) < 0.01) ? texelFetch(history_sampler, ivec2(gl_FragCoord.xy), 0) : sampleHistory(before);
        vec3 previous = squash(history.rgb);
        vec3 range = 1.3*deviation + 0.004;
        result = clamp(previous, mean - range, mean + range);
        float changed = length(result - previous)/(length(range) + 0.02);
        count = min(history.a, (depth < 0.0) ? 4.0 : 8.0)/(1.0 + 2.0*changed);
    }

    // Until there are enough, make up the rest from further away
    float missing = max(0.0, 0.5 - count - weight);
    result = (result*count + close + mean*missing)/(count + weight + missing);
    result_out = vec4(clamp(unsquash(result), vec3(0.0), vec3(6.0e4)), count + weight);
    if (any(isnan(result_out))) result_out = vec4(0.0);
}
