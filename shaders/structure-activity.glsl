// Copy whether there is anything in each brick to an image, with the horizontal slices laid out side by side, for the CPU to read

uniform sampler3D blocks_sampler;
uniform ivec3 uBricks;
uniform int uColumns;
layout(location = 0) out vec4 activity_out;

void main()
{
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 slice = p/uBricks.xy;
    ivec3 brick = ivec3(p - slice*uBricks.xy, slice.x + slice.y*uColumns);
    activity_out = (brick.z < uBricks.z) ? texelFetch(blocks_sampler, brick, 0) : vec4(0.0);
}
