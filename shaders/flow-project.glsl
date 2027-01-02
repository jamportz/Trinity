// Finally, subtract the gradient of that pressure

uniform sampler3D flow_sampler;         // the result of flow-detail.glsl
uniform sampler3D pressure_sampler;     // the result of flow-pressure.glsl
uniform usampler3D flow_table_sampler;

// The pressure in any voxel
float fetchPressure(in ivec3 X)
{
    ivec3 Y = clamp(X, ivec3(0), 2*uN - 1);
    ivec3 brick = Y/FLOW_BRICK;
    uvec4 tile = texelFetch(flow_table_sampler, brick, 0);
    return (tile.a == 0u) ? 0.0 : texelFetch(pressure_sampler, ivec3(tile.xyz)*FLOW_TILE + 1 - brick*FLOW_BRICK + Y, 0).x;
}

// The detail fades out towards the sides of a tile, unless there is another one next to it
float fade()
{
    float result = 1.0;
    for (int axis=ZERO; axis<3; ++axis)
    {
        float inside = float(min(flowLocal[axis], FLOW_TILE - 1 - flowLocal[axis]));
        if (inside > 4.0) continue;
        ivec3 brick = brickIndex + (2*flowLocal[axis] < FLOW_TILE ? -1 : 1)*ivec3(axis == 0, axis == 1, axis == 2);
        if (any(lessThan(brick, ivec3(0))) || any(greaterThanEqual(brick, textureSize(flow_table_sampler, 0)))) continue;
        if (texelFetch(flow_table_sampler, brick, 0).a == 0u) result *= inside/4.0;
    }
    return result;
}

void kernel(in ivec3 X, out vec4 flow_out)
{
    findTile(X);
    vec4 detail = fetchOwn(flow_sampler, ivec3(0));
    vec3 size = voxelSize(0.5*(vec3(X) + 0.5));
    float here = fetchPressure(X);
    flow_out = vec4(0.0);
    for (int axis=ZERO; axis<3; ++axis)
    {
        ivec3 e = ivec3(axis == 0, axis == 1, axis == 2);
        float lower = fetchOwn(flow_sampler, -e).w;
        if (detail.w <= 0.0 || lower <= 0.0) continue; // (there is no flow through solid surfaces)
        flow_out[axis] = detail[axis] - 2.0*detail.w*lower/(detail.w + lower)*(here - fetchPressure(X - e))/size[axis];
    }
    flow_out = toHalf(fade()*flow_out);
}
