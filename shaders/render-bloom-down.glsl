// Halve the resolution of an image, with a filter wide enough not to shimmer:
//   "Next Generation Post Processing in Call of Duty: Advanced Warfare", Jimenez (2014)

in vec2 vTexCoord;
layout(location = 0) out vec4 color_out;
uniform sampler2D image_sampler;

void main()
{
    vec2 e = 1.0/vec2(textureSize(image_sampler, 0));
    #define S(x, y) texture(image_sampler, vTexCoord + vec2(x, y)*e)
    vec4 inner = S(-1, -1) + S(1, -1) + S(-1, 1) + S(1, 1);
    vec4 cross = S(0, -2) + S(-2, 0) + S(2, 0) + S(0, 2);
    vec4 corner = S(-2, -2) + S(2, -2) + S(-2, 2) + S(2, 2);
    color_out = 0.125*inner + 0.0625*cross + 0.03125*corner + 0.125*S(0, 0);
}
