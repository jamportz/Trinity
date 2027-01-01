//////////////////////////////////////////////////////////////////////////////////////////////////////
// Access to the sparse high resolution grid (see js/bricks.js).
//
// The fine grid has uScale times the resolution of the velocity grid, and is divided into bricks of 16^3 voxels. Only those
// containing something visible are stored, each as a tile of 18^3 texels in a "pool" texture. The extra layer of
// voxels all round duplicates the edges of the neighboring bricks, so that trilinear filtering works within each tile.
// The table gives the position of each brick in the pool (or zero in the last channel if it is not stored).
//
// Anywhere else, lookups fall back to the coarse version of the field.
//
// Looking something up in another tile takes much longer than in the same one, because it is usually far away in memory. So kernels which update
// the tiles avoid it where they can: they use the extra voxels if possible, and only update the others (see sim-aprons.glsl).
//////////////////////////////////////////////////////////////////////////////////////////////////////

const int BRICK = 16;
const int TILE = 18;

uniform int uScale;

ivec3 brickTexel; // (in kernels which update bricks: the texel being written,
ivec3 brickIndex; // and the brick which that tile holds)

uvec4 findBrick(in usampler3D table, in ivec3 brick)
{
    return texelFetch(table, clamp(brick, ivec3(0), textureSize(table, 0) - 1), 0);
}

// Interpolated value at any point, given in units of coarse voxels
vec4 sampleBricks(in sampler3D pool, in usampler3D table, in sampler3D coarse, in vec3 x)
{
    vec3 X = clamp(x, vec3(0.0), vec3(uN))*float(uScale);
    ivec3 brick = min(ivec3(X)/BRICK, uN*uScale/BRICK - 1);
    uvec4 tile = findBrick(table, brick);
    if (tile.a == 0u) return textureLod(coarse, x/vec3(uN), 0.0);
    vec3 texel = vec3(ivec3(tile.xyz)*TILE + 1 - brick*BRICK) + X;
    return textureLod(pool, texel/vec3(textureSize(pool, 0)), 0.0);
}

// The same, in kernels which update bricks, for points which are likely to be in the same brick or right next to it
vec4 sampleNearby(in sampler3D pool, in usampler3D table, in sampler3D coarse, in vec3 x)
{
    uvec4 tile = findBrick(table, brickIndex);
    vec3 local = clamp(x, vec3(0.0), vec3(uN))*float(uScale) + 1.0 - vec3(brickIndex*BRICK);
    if (tile.a != 0u && all(greaterThanEqual(local, vec3(0.5))) && all(lessThanEqual(local, vec3(TILE) - 0.5)))
        return textureLod(pool, (vec3(ivec3(tile.xyz)*TILE) + local)/vec3(textureSize(pool, 0)), 0.0);
    return sampleBricks(pool, table, coarse, x);
}

// Value at the center of a voxel of the fine grid
vec4 fetchBricks(in sampler3D pool, in usampler3D table, in sampler3D coarse, in ivec3 X)
{
    ivec3 Y = clamp(X, ivec3(0), uN*uScale - 1);
    ivec3 brick = Y/BRICK;
    uvec4 tile = findBrick(table, brick);
    if (tile.a == 0u) return textureLod(coarse, (vec3(Y) + 0.5)/vec3(uN*uScale), 0.0);
    return texelFetch(pool, ivec3(tile.xyz)*TILE + 1 - brick*BRICK + Y, 0);
}
