// Where the flow is refined, replace the velocity on the coarse grid by the average over the four fine faces which make up each of its faces

uniform sampler3D V_sampler;
uniform sampler3D flow_sampler;
uniform usampler3D flow_table_sampler;

void kernel(in ivec3 X, out vec4 V_out)
{
    V_out = texelFetch(V_sampler, X, 0);
    ivec3 block = X/(FLOW_BRICK/2);
    uvec4 own = texelFetch(flow_table_sampler, block, 0);
    for (int axis=ZERO; axis<3; ++axis)
    {
        ivec3 brick = block;
        uvec4 tile = own;
        if (tile.a == 0u && X[axis] == brick[axis]*(FLOW_BRICK/2) && X[axis] > 0)
        {
            // (this could be the upper side of the next block)
            brick -= ivec3(axis == 0, axis == 1, axis == 2);
            tile = texelFetch(flow_table_sampler, brick, 0);
        }
        if (tile.a == 0u) continue;
        vec3 p = vec3(ivec3(tile.xyz)*FLOW_TILE + 1 - brick*FLOW_BRICK + 2*X) + 1.0 - 0.5*axisVector(axis);
        V_out[axis] = textureLod(flow_sampler, p/vec3(textureSize(flow_sampler, 0)), 0.0)[axis];
    }
    V_out = toHalf(V_out);
}
