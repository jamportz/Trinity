//////////////////////////////////////////////////////////////////////////////////////////////////////
// Advect the coordinates used to look up the noise (stored as offsets from the position of each voxel), so that the pattern moves
// along with the gas. Over time the flow stretches the coordinates out of shape, so there are two
// sets which are reset alternately, and faded in and out to hide this, as in:
//   "Advected Textures", Neyret (2003)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D back_sampler;
uniform sampler3D W_sampler;
uniform sampler3D offsets0_sampler;
uniform sampler3D offsets1_sampler;
uniform vec2 uKeep;   // zero for the set to be reset, otherwise one

// (There is also room here for the strength of the vortices at each voxel, which are wanted at the same time)

void kernel(in ivec3 X, out vec4 offsets0_out, out vec4 offsets1_out)
{
    vec3 back = texelFetch(back_sampler, X, 0).xyz;
    vec3 uvw = (vec3(X) + 0.5 + back)/vec3(uN);
    offsets0_out = toHalf(vec4(uKeep.x*(textureLod(offsets0_sampler, uvw, 0.0).xyz + back), texelFetch(W_sampler, X, 0).w));
    offsets1_out = toHalf(vec4(uKeep.y*(textureLod(offsets1_sampler, uvw, 0.0).xyz + back), 0.0));
}
