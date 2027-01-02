// Copy an image, enlarging it if necessary
in vec2 vTexCoord;
layout(location = 0) out vec4 color_out;
uniform sampler2D image_sampler;

void main()
{
    color_out = texture(image_sampler, vTexCoord);
}
