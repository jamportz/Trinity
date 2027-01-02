// In which bricks of a city could something happen during this step? Most of it stands still most of the time, so the others are left out. This is
// written to a texture with one texel for each brick:
//
//      1    anything can happen here
//      0.5  there is only a fire, or the light of the flash. That is slow enough to update these bricks in turn, every few steps
//      0    nothing

uniform sampler3D blocks_sampler;  // what each brick contains, see structure-blocks.glsl
uniform int uTurn;                 // whose turn is it?
const int TURNS = 4;

void kernel(in ivec3 X, out vec4 busy_out)
{
    busy_out = vec4(0.0);
    if (texelFetch(structure_table, X, 0).a == 0u) return;

    // Whatever is in the next brick can spread to this one
    vec4 near = vec4(0.0);
    for (int n=ZERO; n<27; ++n)
        near = max(near, texelFetch(blocks_sampler, clamp(X + ivec3(n % 3, (n/3) % 3, n/9) - 1, ivec3(0), textureSize(blocks_sampler, 0) - 1), 0));
    float busy = near.g;

    // The strongest load on any part of this brick. (Rubble can also be blown about by the wind)
    float least = (near.a > 0.0) ? 120.0 : 0.5*LEAST_LOAD;
    for (int n=ZERO; n<9; ++n)
    {
        if (busy > 0.0) break;
        ivec3 P = 8*X + ((n == 8) ? ivec3(4) : 7*ivec3(n & 1, (n >> 1) & 1, n >> 2));
        float acting;
        if (pressureAt(P, gasPosition(P), acting) > least) busy = 1.0;
    }
    if (length(groundPosition(8*X + 4).xz) < uCrater.x + 6.0*uStructureH) busy = 1.0;

    bool lit = (1.3*uFlashEnergy.y*exposureAt(vec3(8*X + 4)) > LEAST_EXPOSURE);
    if (busy == 0.0 && (near.b > 0.0 || lit) && (X.x + 2*X.y + 3*X.z + uTurn) % TURNS == 0) busy = 0.5;
    busy_out = vec4(busy);
}
