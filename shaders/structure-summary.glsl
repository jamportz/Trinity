// Summarize the state of the buildings at a quarter of the resolution (see structure-common.glsl)

#ifdef HAS_MODEL
uniform sampler3D motion_sampler;
void kernel(in ivec3 X, out vec4 summary_out, out vec4 movement_out)
#else
void kernel(in ivec3 X, out vec4 summary_out)
#endif
{
    summary_out = vec4(0.0);
#ifdef HAS_MODEL
    movement_out = vec4(0.0);
#endif
    uvec4 tile = texelFetch(structure_table, X >> 1, 0);
    if (tile.a == 0u) return;
    ivec3 corner = ivec3(tile.xyz)*8 + (X & 1)*4;
    float solid_ = 0.0;
    float dust = 0.0;
    float fire = 0.0;
    for (int n=ZERO; n<64; ++n)
    {
        ivec3 p = corner + ivec3(n & 3, (n >> 2) & 3, n >> 4);
        vec4 state = texelFetch(structure_sampler, p, 0);
        if (state.r > 0.0) solid_ += 1.0;
        else dust += state.g;
        fire += state.b;
    #ifdef HAS_MODEL
        if (state.r > 0.0 && state.g >= 1.0) movement_out += vec4(texelFetch(motion_sampler, p, 0).xyz, 1.0)/64.0;
    #endif
    }
    summary_out = vec4(vec3(solid_, 1.5*dust, fire)/64.0, solid_ > 0.0 ? 1.0 : 0.0);
}
