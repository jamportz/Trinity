//////////////////////////////////////////////////////////////////////////////////////////////////////
// Access to the refined flow (see js/flow.js).
//
// Near the surface of the smoke, the flow is solved for at twice the resolution. This is done in blocks of 8^3 voxels of the coarse grid, i.e. 16^3 fine ones. Each
// is stored as a tile of 18^3 texels in a pool, in the same way as the smoke (see bricks.glsl). What is stored there is the difference between the
// velocity and that of the coarse grid (interpolated), on the lower faces of the fine voxels. So it is zero everywhere else.
//
// Positions are given in voxels of the coarse grid, as usual, unless they are called X, which are in fine voxels.
//////////////////////////////////////////////////////////////////////////////////////////////////////

const int FLOW_BRICK = 16;
const int FLOW_TILE = 18;

// Is the flow refined at this point? If so, where is that in the pool, in texels?
bool findFlow(in usampler3D table, in vec3 x, out vec3 p)
{
    vec3 X = 2.0*clamp(x, vec3(0.0), vec3(uN));
    ivec3 brick = min(ivec3(X)/FLOW_BRICK, (2*uN - 1)/FLOW_BRICK);
    uvec4 tile = texelFetch(table, brick, 0);
    p = vec3(ivec3(tile.xyz)*FLOW_TILE + 1 - brick*FLOW_BRICK) + X;
    return tile.a != 0u;
}

vec3 axisVector(in int axis) { return vec3(axis == 0, axis == 1, axis == 2); }

// The difference between the velocity at some point and that of the coarse grid
vec3 sampleDetail(in sampler3D pool, in usampler3D table, in vec3 x)
{
    vec3 p;
    if (!findFlow(table, x, p)) return vec3(0.0);
    vec3 texel = 1.0/vec3(textureSize(pool, 0));
    return vec3(textureLod(pool, (p + vec3(0.5, 0.0, 0.0))*texel, 0.0).x,
                textureLod(pool, (p + vec3(0.0, 0.5, 0.0))*texel, 0.0).y,
                textureLod(pool, (p + vec3(0.0, 0.0, 0.5))*texel, 0.0).z);
}

// Just one of its components
float sampleDetail(in sampler3D pool, in usampler3D table, in vec3 x, in int axis)
{
    vec3 p;
    if (!findFlow(table, x, p)) return 0.0;
    return textureLod(pool, (p + 0.5*axisVector(axis))/vec3(textureSize(pool, 0)), 0.0)[axis];
}

// The same component of a velocity on the coarse grid
float sampleComponent(in sampler3D V, in vec3 x, in int axis)
{
    return textureLod(V, (x + 0.5*axisVector(axis))/vec3(uN), 0.0)[axis];
}
