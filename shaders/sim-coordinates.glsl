//////////////////////////////////////////////////////////////////////////////////////////////////////
// Advect the coordinates used to look up the noise (stored as offsets from the position of each voxel), so that the pattern moves
// along with the gas. Over time the flow stretches the coordinates out of shape, so there are two
// sets which are reset alternately, and faded in and out to hide this, as in:
//   "Advected Textures", Neyret (2003)
//
// Until then, the last channel records how much they have been squeezed together in any direction (the log to base 2), so that
// details which that made too small for the grid can be left out.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D back_sampler;
uniform sampler3D offsets0_sampler;
uniform sampler3D offsets1_sampler;
uniform vec2 uKeep;   // zero for the set to be reset, otherwise one

void offsets(in ivec3 X, out vec3 offset0, out vec3 offset1)
{
    vec3 back = texelFetch(back_sampler, min(X, uN - 1), 0).xyz;
    vec3 uvw = (vec3(X) + 0.5 + back)/vec3(uN);
    offset0 = textureLod(offsets0_sampler, uvw, 0.0).xyz + back;
    offset1 = textureLod(offsets1_sampler, uvw, 0.0).xyz + back;
}

void kernel(in ivec3 X, out vec4 offsets0_out, out vec4 offsets1_out)
{
    vec3 a, b;
    offsets(X, a, b);
    vec2 longest = vec2(1.0);
    for (int n=ZERO; n<3; ++n)
    {
        ivec3 e = ivec3(n == 0, n == 1, n == 2);
        vec3 a1, b1;
        offsets(X + e, a1, b1);
        longest = max(longest, vec2(length(a1 - a + vec3(e)), length(b1 - b + vec3(e))));
    }
    offsets0_out = toHalf(vec4(uKeep.x*a, uKeep.x*log2(longest.x)));
    offsets1_out = toHalf(vec4(uKeep.y*b, uKeep.y*log2(longest.y)));
}
