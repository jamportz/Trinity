// Automatic exposure: adapts over time to a mixture of the average brightness of the image, and that of its brightest parts

layout(location = 0) out vec4 exposure_out;
uniform sampler2D image_sampler;     // a very low resolution version of the image
uniform sampler2D exposure_sampler;  // previous state
uniform float uAdaptation;           // fraction to move towards the target this frame
uniform float uHighlights;           // weight given to the brightest parts

void main()
{
    ivec2 size = textureSize(image_sampler, 0);
    float sumLog = 0.0;
    float sumSquare = 0.0;
    for (int j=0; j<size.y; ++j)
    for (int i=0; i<size.x; ++i)
    {
        float Y = max(1.0e-6, dot(texelFetch(image_sampler, ivec2(i, j), 0).rgb, vec3(0.2126, 0.7152, 0.0722)));
        sumLog += log(Y);
        sumSquare += Y*Y;
    }
    float n = float(size.x*size.y);
    float target = mix(sumLog/n, 0.5*log(sumSquare/n), uHighlights);
    float previous = texelFetch(exposure_sampler, ivec2(0), 0).x;
    exposure_out = vec4(mix(previous, target, uAdaptation), 0.0, 0.0, 1.0);
}
