//////////////////////////////////////////////////////////////////////////////////////////////////////
// How visible is the gas in each brick of the fine grid? This is written to a 2D image, with the horizontal slices of the grid
// of bricks laid out side by side, which is read back by the CPU to decide which bricks to store (see js/bricks.js).
//
//   red:    0 if there is nothing to see, 1 if only just, otherwise increases by 8 for each doubling of the visibility (up to about 70, since there is no point in
//           telling opaque gas from even denser gas, or anything which is brighter than daylight from a fireball)
//   green:  optical depth of the brick
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform int uScale;
uniform ivec3 uBricks;
uniform int uColumns;
uniform float uThreshold;
uniform int uMargin;       // include bricks this close to anything visible, in coarse voxels
uniform sampler3D activity_sampler;

layout(location = 0) out vec4 importance_out;

void main()
{
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 slice = p/uBricks.xy;
    ivec3 brick = ivec3(p - slice*uBricks.xy, slice.x + slice.y*uColumns);
    float visible = 0.0;
    float depth = 0.0;
    if (brick.z < uBricks.z)
    {
        int size = 16/uScale;
        for (int k=-uMargin; k<size+uMargin; ++k)
        for (int j=-uMargin; j<size+uMargin; ++j)
        for (int i=-uMargin; i<size+uMargin; ++i)
        {
            ivec3 o = ivec3(i, j, k);
            vec2 a = texelFetch(activity_sampler, clamp(brick*size + o, ivec3(0), uN - 1), 0).xy;
            visible = max(visible, a.x);
            if (all(equal(clamp(o, ivec3(0), ivec3(size - 1)), o))) depth += a.y;
        }
        depth /= float(size*size);
    }
    visible /= 1.0 + 0.3*visible;
    float code = 0.0;
    if (visible > uThreshold) code = 2.0 + clamp(8.0*log2(visible/uThreshold), 0.0, 253.0);
    else if (visible > 0.4*uThreshold) code = 1.0;
    importance_out = vec4(floor(code)/255.0, 1.0 - exp(-0.25*depth), 0.0, 1.0);
}
