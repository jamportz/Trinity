//////////////////////////////////////////////////////////////////////////////////////////////////////
// Access to the sparse high resolution grid (see js/bricks.js).
//
// The fine grid has uScale times the resolution of the velocity grid, and is divided into bricks of 16^3 voxels. Only those
// containing something visible are stored, each as a tile of 18^3 texels in a "pool" texture. The extra layer of
// voxels all round duplicates the edges of the neighboring bricks, so that trilinear filtering works within each tile.
//
// Where the detail matters less, one tile holds a block of 2^3 bricks instead, at half the resolution. This is called level 1, and the finest is level 0.
//
// The table has one entry for each brick, which gives the position of the tile containing it in the pool, and in the last channel its level plus one
// (or zero if the brick is not stored). Anywhere else, lookups fall back to the coarse version of the field.
//
// Looking something up in another tile takes much longer than in the same one, because it is usually far away in memory. So kernels which update
// the tiles avoid it where they can: they use the extra voxels if possible, and only update the others (see sim-aprons.glsl).
//////////////////////////////////////////////////////////////////////////////////////////////////////

const int BRICK = 16;
const int TILE = 18;

uniform int uScale;

ivec3 brickTexel; // (in kernels which update bricks: the texel being written,
ivec3 brickIndex; // the brick which that tile holds, counted in units of its size,
int   brickLevel; // and its level)

// Size of the voxels of that tile, relative to those of the coarse grid
float brickVoxel() { return float(1 << brickLevel)/float(uScale); }

uvec4 findBrick(in usampler3D table, in ivec3 brick)
{
    return texelFetch(table, clamp(brick, ivec3(0), textureSize(table, 0) - 1), 0);
}

// The brick which contains a point, given in units of the finest voxels
ivec3 brickAt(in vec3 X) { return min(ivec3(X)/BRICK, uN*uScale/BRICK - 1); }

// Position of a point in the pool, in texels, given the brick which contains it and the entry for that in the table
vec3 inPool(in uvec4 tile, in ivec3 brick, in vec3 X)
{
    int level = int(tile.a) - 1;
    return vec3(ivec3(tile.xyz)*TILE + 1 - (brick >> level)*BRICK) + X/float(1 << level);
}

// Interpolated value at any point, given in units of coarse voxels
vec4 sampleBricks(in sampler3D pool, in usampler3D table, in sampler3D coarse, in vec3 x)
{
    vec3 X = clamp(x, vec3(0.0), vec3(uN))*float(uScale);
    ivec3 brick = brickAt(X);
    uvec4 tile = findBrick(table, brick);
    if (tile.a == 0u) return textureLod(coarse, x/vec3(uN), 0.0);
    return textureLod(pool, inPool(tile, brick, X)/vec3(textureSize(pool, 0)), 0.0);
}

// The same, in kernels which update bricks, for points which are likely to be in the same brick or right next to it
vec4 sampleNearby(in sampler3D pool, in usampler3D table, in sampler3D coarse, in vec3 x)
{
    uvec4 tile = findBrick(table, brickIndex << brickLevel);
    if (int(tile.a) == brickLevel + 1)
    {
        vec3 local = clamp(x, vec3(0.0), vec3(uN))/brickVoxel() + 1.0 - vec3(brickIndex*BRICK);
        if (all(greaterThanEqual(local, vec3(0.5))) && all(lessThanEqual(local, vec3(TILE) - 0.5)))
            return textureLod(pool, (vec3(ivec3(tile.xyz)*TILE) + local)/vec3(textureSize(pool, 0)), 0.0);
    }
    return sampleBricks(pool, table, coarse, x);
}

// The value at the center of one of the voxels of that brick, given its position in the grid
vec4 fetchNearby(in sampler3D pool, in usampler3D table, in sampler3D coarse, in ivec3 X)
{
    uvec4 tile = findBrick(table, brickIndex << brickLevel);
    if (int(tile.a) == brickLevel + 1) return texelFetch(pool, ivec3(tile.xyz)*TILE + 1 - brickIndex*BRICK + X, 0);
    return sampleBricks(pool, table, coarse, (vec3(X) + 0.5)*brickVoxel());
}
