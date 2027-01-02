//////////////////////////////////////////////////////////////////////////////////////////////////////
// Detail finer than the grid, on the surface of dense smoke.
//
// Smoke which is rising or mixing quickly is covered in billows at all scales. The simulation makes the large ones. The rest are added here, by cutting
// creases into the surface, between the balls of a pattern which moves along with the gas (see sim-billows.glsl and sim-coordinates.glsl).
// This is like the "pyroclastic" noise used in films. See also evaluateMedium, in render-medium.glsl.
//////////////////////////////////////////////////////////////////////////////////////////////////////

#define HAS_BILLOWS

uniform sampler3D billows_sampler;
uniform sampler3D surface_sampler;    // (see sim-surface.glsl)
uniform sampler3D height_sampler;
uniform sampler3D offsets0_sampler;
uniform sampler3D offsets1_sampler;
uniform vec2  uBillowWeights;         // of the two sets of coordinates
uniform vec3  uBillowShift0;
uniform vec3  uBillowShift1;
uniform float uBillowSize;            // size of the largest, in units of the smallest voxels of the coarse grid
uniform float uBillowDepth;           // depth of the creases relative to that
uniform float uBillowContrast;        // how much the parts which stick out have cooled, as a fraction of their temperature

// Given a point in texture coordinates, returns how far to shift it to find which smoke to put there. Also returns how
// deep this is within a crease, from zero to about one, whether there is a surface nearby, and which way is out of it.
vec3 billows(in vec3 uvw, out float deep, out float near, out vec3 outwards)
{
    deep = 0.0;
    near = 0.0;
    outwards = vec3(0.0);
    vec4 surface = textureLod(surface_sampler, uvw, 0.0);
    if (surface.w*uBillowDepth < 0.01) return vec3(0.0);
    near = surface.w;
    outwards = surface.xyz;

    // Look up the pattern closer to the surface. (If this used all of the height, each billow would have vertical sides. Without it, some would float in the air)
    vec3 x = uvw*vec3(uN);
    vec3 size = voxelSize(x);
    vec3 p = trueScale(x);
    float height = textureLod(height_sampler, uvw, 0.0).x;
    float floor_ = p.y - height*surface.y; // (and how far is the surface above the floor of the domain?)
    p -= 0.8*height*surface.xyz;
    x = inVoxels(p);
    vec4 offset0 = textureLod(offsets0_sampler, x/vec3(uN), 0.0);
    vec4 offset1 = textureLod(offsets1_sampler, x/vec3(uN), 0.0);
    vec3 c0 = (p + offset0.xyz)/(8.0*uBillowSize) + uBillowShift0;
    vec3 c1 = (p + offset1.xyz)/(8.0*uBillowSize) + uBillowShift1;

    // (where the sets overlap, old billows sink as new ones swell up. There is no point in details which are smaller than the voxels)
    vec2 lod = log2(16.0/(uBillowSize*float(uScale))) + vec2(offset0.w, offset1.w);
#ifdef NEARBY
    lod += float(brickLevel);
#endif
    vec3 large = max(uBillowWeights.x*textureLod(billows_sampler, c0, lod.x).xyz, uBillowWeights.y*textureLod(billows_sampler, c1, lod.y).xyz);
    lod += log2(6.1);
    vec3 small = max(uBillowWeights.x*textureLod(billows_sampler, 6.1*c0.zxy, lod.x).xyz, uBillowWeights.y*textureLod(billows_sampler, 6.1*c1.zxy, lod.y).xyz);
    deep = dot(1.0 - large, vec3(0.50, 0.27, 0.14)) + dot(1.0 - small.xy, vec2(0.08, 0.04));
    float shift = (deep - 0.33)*surface.w*uBillowDepth*uBillowSize; // (on average, the surface stays where it was)
    shift = min(shift, 0.6*max(0.0, floor_)/max(0.25, surface.y));  // (creases should not go all the way through a layer of dust)
    deep *= surface.w*min(1.0, uBillowDepth);
    return shift*surface.xyz/(size*vec3(uN));
}
