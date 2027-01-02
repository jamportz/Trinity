//////////////////////////////////////////////////////////////////////////////////////////////////////
// The shape of the ground. It is flat at the floor of the domain, except in cities with hills, and where an explosion has made a crater.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform vec2 uCrater;               // radius and depth, in meters
#ifdef HAS_STRUCTURE
uniform sampler3D terrain_sampler;  // height of the ground (one layer deep)
uniform float uTerrainWidth;        // of the area which it covers, in meters
#endif

// Height of the ground, given a position relative to the center of the floor. (This can also be used by the user's programs)
float groundLevel(in vec2 xz)
{
    float level = 0.0;
#ifdef HAS_STRUCTURE
    vec2 uv = xz/uTerrainWidth;
    level = textureLod(terrain_sampler, vec3(uv + 0.5, 0.5), 0.0).r*smoothstep(0.5, 0.45, max(abs(uv.x), abs(uv.y)));
#endif
    if (uCrater.x > 0.0)
    {
        // A bowl, surrounded by a low rim of whatever was thrown out of it
        float r = length(xz)/uCrater.x;
        level += uCrater.y*((r < 1.0) ? 1.25*r*r - 1.0 : 0.25/(r*r*r*r));
    }
    return level;
}
