// For the kernels which update the tiles of the refined flow

ivec3 flowOrigin;  // the lowest corner of the tile being written, in texels of the pool
ivec3 flowLocal;   // and the position of the voxel within it (from 0 to 17, of which the first and last belong to the neighbors)

void findTile(in ivec3 X)
{
    flowLocal = X - brickIndex*FLOW_BRICK + 1;
    flowOrigin = brickTexel - flowLocal;
}

// Interpolate a field which is stored at the centers of the voxels, in the same tile
vec3 sampleOwn(in sampler3D pool, in vec3 X)
{
    vec3 local = clamp(X - vec3(brickIndex*FLOW_BRICK) + 1.0, 0.5, float(FLOW_TILE) - 0.5);
    return textureLod(pool, (vec3(flowOrigin) + local)/vec3(textureSize(pool, 0)), 0.0).xyz;
}

vec4 fetchOwn(in sampler3D pool, in ivec3 offset) { return texelFetch(pool, flowOrigin + clamp(flowLocal + offset, ivec3(0), ivec3(FLOW_TILE - 1)), 0); }
