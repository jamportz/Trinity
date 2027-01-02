// Blend a level of the bloom pyramid with the (already blended) next coarser one, upsampled with a tent filter

in vec2 vTexCoord;
layout(location = 0) out vec4 color_out;
uniform sampler2D image_sampler;
uniform sampler2D coarse_sampler;
uniform float uSpread;

void main()
{
    vec2 e = 1.0/vec2(textureSize(coarse_sampler, 0));
    #define S(x, y) texture(coarse_sampler, vTexCoord + vec2(x, y)*e)
    vec4 coarse = (4.0*S(0, 0) + 2.0*(S(-1, 0) + S(1, 0) + S(0, -1) + S(0, 1)) + S(-1, -1) + S(1, -1) + S(-1, 1) + S(1, 1))/16.0;
    color_out = mix(texture(image_sampler, vTexCoord), coarse, uSpread);
}
