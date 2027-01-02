// Copy the tiles of the sparse grid from one pool to another, while filling in the extra layer of voxels all round each of them from its neighbors

uniform sampler3D pool_sampler;    // (where this layer is missing)
uniform usampler3D table_sampler;
uniform sampler3D T_sampler;       // what to use next to bricks which are not stored: this, at lower resolution,
uniform bool uExtend;              // or the nearest voxel of the same brick

void kernel(in ivec3 X, out vec4 result)
{
    ivec3 Y = clamp(X, ivec3(0), ((uN*uScale) >> brickLevel) - 1);
    ivec3 own = clamp(Y, brickIndex*BRICK, brickIndex*BRICK + BRICK - 1);
    if (Y != own)
    {
        ivec3 brick = (Y << brickLevel)/BRICK;
        uvec4 tile = findBrick(table_sampler, brick);
        int level = int(tile.a) - 1;
        if (level == brickLevel)
        {
            result = texelFetch(pool_sampler, ivec3(tile.xyz)*TILE + 1 - (brick >> level)*BRICK + Y, 0);
            return;
        }
        vec3 x = (vec3(Y) + 0.5)*brickVoxel();
        if (level >= 0)
        {
            // (the same layer is missing there, so stay within the rest of that tile)
            vec3 corner = vec3(ivec3(tile.xyz)*TILE);
            vec3 p = clamp(inPool(tile, brick, x*float(uScale)), corner + 1.5, corner + float(TILE) - 1.5);
            result = toHalf(textureLod(pool_sampler, p/vec3(textureSize(pool_sampler, 0)), 0.0));
            return;
        }
        if (!uExtend)
        {
            result = toHalf(textureLod(T_sampler, x/vec3(uN), 0.0));
            return;
        }
    }
    result = texelFetch(pool_sampler, brickTexel + own - X, 0);
}
