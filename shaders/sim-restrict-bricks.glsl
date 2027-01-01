// Update the coarse field from the fine one, by averaging over the fine voxels within each coarse voxel

uniform sampler3D T_sampler;       // coarse field, kept where there are no bricks
uniform sampler3D pool_sampler;
uniform usampler3D table_sampler;

void kernel(in ivec3 X, out vec4 T_out)
{
    ivec3 F = X*uScale;
    ivec3 brick = F/BRICK;
    uvec4 tile = findBrick(table_sampler, brick);
    if (tile.a == 0u)
    {
        T_out = texelFetch(T_sampler, X, 0);
        return;
    }

    // each lookup averages 2^3 fine voxels
    vec3 corner = vec3(ivec3(tile.xyz)*TILE + 1 + F - brick*BRICK);
    vec3 size = vec3(textureSize(pool_sampler, 0));
    int taps = uScale/2;
    vec4 sum = vec4(0.0);
    for (int k=0; k<taps; ++k)
    for (int j=0; j<taps; ++j)
    for (int i=0; i<taps; ++i)
        sum += textureLod(pool_sampler, (corner + 2.0*vec3(i, j, k) + 1.0)/size, 0.0);
    T_out = toHalf(sum/float(taps*taps*taps));
}
