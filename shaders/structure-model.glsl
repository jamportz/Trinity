//////////////////////////////////////////////////////////////////////////////////////////////////////
// An object defined by the scene, rather than a city: whatever is inside the distance function structureSDF, in its "collide" program.
// Positions are relative to the center of the floor, in meters. This comes after that program.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D origin_sampler;   // how far each block has moved from where it started (see structure-pieces.glsl)

// Voxels are solid if their center is no further outside the object than this fraction of their size. So nearly all those which contain any
// of its surface are
const float OUTSIDE = 0.45;

// This is in voxels, as three numbers of 10 bits each whose highest bits are in the last channel
ivec3 unpackMoved(in vec4 origin)
{
    ivec4 c = ivec4(origin*255.0 + 0.5);
    return c.rgb + 256*(ivec3(c.a, c.a >> 2, c.a >> 4) & 3) - 512;
}

// Is it just a loose bit of rubble, rather than part of a larger piece? (This is stored along with that)
bool isRubble(in vec4 origin) { return (int(origin.a*255.0 + 0.5) & 64) != 0; }

vec4 packMoved(in ivec3 moved, in bool rubble)
{
    ivec3 c = clamp(moved + 512, ivec3(0), ivec3(1023));
    ivec3 high = c >> 8;
    return vec4(vec3(c & 255), float(high.x + 4*high.y + 16*high.z + (rubble ? 64 : 0)))/255.0;
}

// Returns the distance from the surface, and finds the material (see structure-common.glsl), its shade, and how much of it can burn
float evaluateModel(in vec3 s, out int material, out float shade, out float fuel)
{
    material = CONCRETE;
    shade = 0.5;
    fuel = -1.0;
    float distance = structureSDF(s, material, shade, fuel);
    if (fuel < 0.0) fuel = (material == WOOD) ? 1.0 : (material == TREE) ? 0.5 : 0.0;
    return distance;
}
