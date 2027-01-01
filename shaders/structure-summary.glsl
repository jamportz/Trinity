// Summarize the state of the buildings at a quarter of the resolution (see structure-common.glsl)

void kernel(in ivec3 X, out vec4 summary_out)
{
    summary_out = vec4(0.0);
    uvec4 tile = texelFetch(structure_table, X >> 1, 0);
    if (tile.a == 0u) return;
    ivec3 corner = ivec3(tile.xyz)*8 + (X & 1)*4;
    float solid_ = 0.0;
    float dust = 0.0;
    float fire = 0.0;
    for (int n=0; n<64; ++n)
    {
        vec4 state = texelFetch(structure_sampler, corner + ivec3(n & 3, (n >> 2) & 3, n >> 4), 0);
        if (state.r > 0.0) solid_ += 1.0;
        else dust += state.g;
        fire += state.b;
    }
    summary_out = vec4(vec3(solid_, 1.5*dust, fire)/64.0, solid_ > 0.0 ? 1.0 : 0.0);
}
