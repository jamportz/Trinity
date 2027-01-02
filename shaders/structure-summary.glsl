// Summarize the state of the buildings at a quarter of the resolution (see structure-common.glsl)

#ifdef HAS_MODEL
uniform sampler3D motion_sampler;
#else
uniform sampler3D map_sampler;
uniform sampler3D busy_sampler;
uniform bool uAll; // or only the bricks which could have changed? (see structure-busy.glsl)

// Is a loose block about to fall, or be squashed by others on top of it?
bool unsettled(in ivec3 X)
{
    bool stored;
    vec4 below = structureState(X - ivec3(0, 1, 0), stored);
    if (below.r > 0.0) return below.g >= 1.0;
    return stored && X.y > int(floor(texelFetch(map_sampler, ivec3(X.xz, 0), 0).w/uStructureH));
}
#endif
#ifdef HAS_MODEL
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
#ifndef HAS_MODEL
    if (!uAll && texelFetch(busy_sampler, X >> 1, 0).r == 0.0)
    {
        // Leave it as it is
    #ifdef CPU
        summary_out = texelFetch(summary_sampler, X, 0);
        return;
    #else
        discard;
    #endif
    }
    bool loose = false, moving = false;
#endif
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
    #else
        if (state.r > 0.0 && state.g >= 1.0) { loose = true; if (!moving) moving = unsettled(4*X + p - corner); }
        else if (state.g > (state.r > 0.0 ? 0.55 : 0.0)) moving = true; // (a frame which could give way, or something which just turned to dust)
    #endif
    }
    summary_out = vec4(vec3(solid_, 1.5*dust, fire)/64.0, solid_ > 0.0 ? 1.0 : 0.0);
#ifndef HAS_MODEL
    summary_out.a = moving ? 1.0 : loose ? 0.75 : (solid_ > 0.0) ? 0.5 : 0.0;
#endif
}
