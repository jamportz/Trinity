// The smoke in the tiles where the flow is refined follows that (see sim-advect-scalars.glsl and sim-correct-scalars.glsl)

#define REFINED_FLOW

uniform usampler3D flow_table_sampler;
uniform sampler3D flow_back_sampler;
uniform sampler3D flow_forward_sampler;

// Displacement of the gas at a point in the brick which is being updated, or right next to it
vec3 sampleFlow(in sampler3D pool, in vec3 x)
{
    ivec3 block = (brickIndex << brickLevel)*BRICK/(uScale*FLOW_BRICK/2);
    uvec4 tile = texelFetch(flow_table_sampler, block, 0);
    vec3 local = clamp(2.0*x - vec3(block*FLOW_BRICK) + 1.0, 0.5, float(FLOW_TILE) - 0.5);
    return textureLod(pool, (vec3(ivec3(tile.xyz)*FLOW_TILE) + local)/vec3(textureSize(pool, 0)), 0.0).xyz;
}
