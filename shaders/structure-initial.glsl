#ifdef HAS_MODEL
// Fill in the object defined by the scene's "collide" program

void kernel(in ivec3 X, out vec4 state_out, out vec4 origin_out, out vec4 motion_out)
{
    vec3 s = (vec3(X) + 0.5 - vec3(0.5, 0.0, 0.5)*vec3(uStructureN))*uStructureH;
    int material;
    float shade, fuel;
    float distance = evaluateModel(s, material, shade, fuel);
    state_out = vec4(0.0);
    if (distance < OUTSIDE*uStructureH && material > 0)
        state_out = vec4((float(material*32) + clamp(floor(shade*31.0 + 0.5), 0.0, 31.0))/255.0, 0.0, 0.0, fuel);
    origin_out = (state_out.r > 0.0) ? packMoved(ivec3(0), false) : vec4(0.0);
    motion_out = vec4(0.0);
}
#else
// Extrude the map of a city into voxels

uniform sampler3D map_sampler;   // (height, material, kind of ground plus 0.9 times shade, level of the ground), as a texture one layer deep
uniform float uStructureH;

void kernel(in ivec3 X, out vec4 state_out)
{
    vec4 map = texelFetch(map_sampler, ivec3(X.x, X.z, 0), 0);
    int material = int(map.y + 0.5);
    float shade = fract(map.z)/0.9;
    float y = (float(X.y) + 0.5)*uStructureH;
    float top = map.w + map.x;
    bool filled = (map.x > 0.0 && y < top && y > map.w - 1.5*uStructureH);
    if (material == 6) filled = (y > top - max(uStructureH, 5.0) && y < max(top, map.w + uStructureH)); // the deck of a bridge
    if (!filled)
    {
        state_out = vec4(0.0);
        return;
    }
    float code = float(material*32) + clamp(floor(shade*31.0 + 0.5), 0.0, 31.0);
    float fuel = (material == 4) ? 1.0 : (material == 5) ? 0.5 : (material == 3) ? 0.6 : (material == 6) ? 0.0 : 0.4;
    state_out = vec4(code/255.0, 0.0, 0.0, fuel);
}
#endif
