//////////////////////////////////////////////////////////////////////////////////////////////////////
// Burning fragments which fly through the air (see js/fragments.js). This fills the voxels which they passed through during a step with burning gas.
//
// The result is combined with what is there already: for each of the fields, the larger of the two is kept.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler2D paths_sampler; // one column for each of them: its position at the start and at the end of the step, relative to the center of the floor, and how
                                 // strongly it was burning. Then the radius of the trail
uniform int  uFragments;         // how many there are
uniform vec4 uGives;             // the fields in the middle of a trail

const float UNCHANGED = -6.0e4;

float lumps(in vec3 p)
{
    ivec3 i = ivec3(floor(p));
    vec3 f = p - vec3(i);
    f = f*f*(3.0 - 2.0*f);
    float sum = 0.0;
    for (int n=0; n<8; ++n)
    {
        ivec3 o = ivec3(n & 1, (n >> 1) & 1, n >> 2);
        uvec3 q = uvec3(i + o + 4096)*1664525u + 1013904223u;
        q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
        q ^= q >> 16u;
        q.x += q.y*q.z;
        vec3 w = mix(1.0 - f, f, vec3(o));
        sum += w.x*w.y*w.z*float(q.x >> 8u)/16777216.0;
    }
    return sum;
}

void kernel(in ivec3 X, out vec4 result)
{
    vec3 x = (vec3(X) + 0.5)*brickVoxel();
    vec3 wsP = worldPosition(x);
    vec3 s = wsP - GRID_CENTER*uL;
    float voxel = brickVoxel()*uDL*dot(voxelSize(x), vec3(1.0/3.0));
    float most = 0.0;
    for (int n=ZERO; n<uFragments; ++n)
    {
        vec4 a = texelFetch(paths_sampler, ivec2(n, 0), 0);
        vec4 b = texelFetch(paths_sampler, ivec2(n, 1), 0);
        float width = texelFetch(paths_sampler, ivec2(n, 2), 0).x;
        vec3 along = b.xyz - a.xyz;
        float t = clamp(dot(s - a.xyz, along)/max(1.0e-9, dot(along, along)), 0.0, 1.0);
        float strength = mix(a.w, b.w, t);
        float d = distance(s, a.xyz + t*along);
        if (strength <= 0.0 || d > 1.5*max(width, 1.3*voxel)) continue;

        // (the trail is never thinner than the grid can resolve, but then it contains less)
        float radius = width*(0.4 + 0.6*strength)*(0.5 + lumps(s/(2.5*width) + 7.0*float(n)));
        float wide = max(radius, 1.3*voxel);
        most = max(most, smoothstep(1.0, 0.25, d/wide)*min(1.0, strength*2.0)*min(1.0, radius/wide + 0.3));
    }
    result = vec4(UNCHANGED);
    if (most > 0.0) result = toHalf(mix(packFields(most*uGives, wsP.y), vec4(UNCHANGED), equal(uGives, vec4(0.0))));
}
