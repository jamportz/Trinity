//////////////////////////////////////////////////////////////////////////////////////////////////////
// Drawing the city (see structure-common.glsl)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D blocks_sampler;     // is there anything in each brick?
uniform sampler3D map_sampler;
uniform sampler3D colors_sampler;     // colors of the walls in each column
uniform sampler3D around_sampler;     // what covers the surrounding area: (water, plants, anything else)
uniform float uAroundWidth;           // width of that in meters, or zero if it is not known
uniform vec2  uFlattened;             // distances from the center within which the shock wave has flattened and damaged whatever is outside the map

// Normal of the side of a box through which a ray passes, given its direction, and the distances at which it crosses each of the three planes
vec3 sideNormal(in vec3 dir, in vec3 crossing, in float t)
{
    return (crossing.x == t) ? vec3(-sign(dir.x), 0.0, 0.0) : (crossing.y == t) ? vec3(0.0, -sign(dir.y), 0.0) : vec3(0.0, 0.0, -sign(dir.z));
}

#ifdef HAS_MODEL
// How far (in meters) a block has moved from where it started
vec3 displacement(in ivec3 X)
{
    uvec4 tile = texelFetch(structure_table, X >> 3, 0);
    return uStructureH*vec3(unpackMoved(texelFetch(origin_sampler, ivec3(tile.xyz)*8 + (X & 7), 0)));
}

ivec3 cellAt(in vec3 s) { return ivec3(floor(s/uStructureH + vec3(0.5, 0.0, 0.5)*vec3(uStructureN))); }
vec3 cellCenter(in ivec3 X) { return (vec3(X) + 0.5 - vec3(0.5, 0.0, 0.5)*vec3(uStructureN))*uStructureH; }

float modelDistance(in vec3 s)
{
    int material;
    float shade, fuel;
    return evaluateModel(s, material, shade, fuel);
}

// The direction in which the distance from the surface of the object increases
vec3 modelNormal(in vec3 s)
{
    const vec2 e = vec2(1.0, -1.0);
    float h = 0.12*uStructureH;
    return normalize(e.xyy*modelDistance(s + h*e.xyy) + e.yyx*modelDistance(s + h*e.yyx) + e.yxy*modelDistance(s + h*e.yxy) + e.xxx*modelDistance(s + h*e.xxx) + 1.0e-9);
}

// Blocks are drawn with the shape of the part of the object which they came from, rather than as cubes. So given that a ray enters a solid voxel V
// at a distance t, look for the surface nearby. Returns false if the ray just misses it. Otherwise the distance and normal are updated, unless
// this is where something broke off, in which case the side of the voxel is as good as any other surface
bool refineSurface(in vec3 s, in vec3 dir, in ivec3 V, inout float t, inout vec3 normal)
{
    float h = uStructureH;
    vec3 moved = displacement(V);
    s -= moved;
    float a = max(0.0, t - 1.2*h);
    if (modelDistance(s + a*dir) < ((a > 0.0) ? 0.0 : -0.1*h)) return true;
    const int STEPS = 9;
    float dt = (t + 1.8*h - a)/float(STEPS);
    for (int n=ZERO; n<STEPS; ++n)
    {
        float b = a + dt;
        if (modelDistance(s + b*dir) < 0.0)
        {
            for (int i=0; i<5; ++i)
            {
                float middle = 0.5*(a + b);
                if (modelDistance(s + middle*dir) < 0.0) b = middle; else a = middle;
            }
            // Is this part of the surface still there, next to V?
            vec3 p = s + b*dir;
            ivec3 C = cellAt(p + moved);
            bool stored;
            if (C != V && (structureState(C, stored).r <= 0.0 || distance(displacement(C), moved) > 0.5*h) && modelDistance(cellCenter(C) - moved) < OUTSIDE*h) return true;
            t = b;
            normal = modelNormal(p);
            return true;
        }
        a = b;
    }
    return false;
}
#endif

// Find the first solid voxel along a ray, whose origin is relative to the center of the floor
bool traceStructure(in vec3 s, in vec3 dir, in float tmax, out float t, out ivec3 cell, out vec3 normal)
{
    vec3 N = vec3(uStructureN);
    vec3 x = s/uStructureH + vec3(0.5, 0.0, 0.5)*N;
    dir += vec3(lessThan(abs(dir), vec3(1.0e-6)))*1.0e-6;
    vec3 inv = 1.0/dir;
    vec3 ahead = step(vec3(0.0), dir);
    vec3 enter = min(-x*inv, (N - x)*inv);
    vec3 leave = max(-x*inv, (N - x)*inv);
    float t1 = min(min(leave.x, min(leave.y, leave.z)), tmax/uStructureH);
    t = max(enter.x, max(enter.y, enter.z));
    normal = sideNormal(dir, enter, t);
    t = max(t, 0.0);
    ivec3 brick = ivec3(-1);
    ivec3 corner = ivec3(0);
    for (int n=ZERO; n<1100; ++n)
    {
        if (t >= t1) return false;
        vec3 p = x + (t + 2.0e-3)*dir;
        ivec3 V = ivec3(floor(p));
        ivec3 B = V >> 3;
        vec3 edge;
        if (texelFetch(blocks_sampler, B, 0).r < 0.5) edge = (vec3(B) + ahead)*8.0;
        else
        {
            if (B != brick)
            {
                brick = B;
                corner = ivec3(texelFetch(structure_table, B, 0).xyz)*8;
            }
            if (texelFetch(structure_sampler, corner + (V & 7), 0).r > 0.0)
            {
                cell = V;
            #ifdef HAS_MODEL
                float hit = t*uStructureH;
                if (refineSurface(s, dir, V, hit, normal)) { t = hit; return true; }
            #else
                t *= uStructureH;
                return true;
            #endif
            }
            edge = vec3(V) + ahead;
        }
        vec3 next = (edge - x)*inv;
        next += 1.0e9*vec3(lessThanEqual(next, vec3(t))); // (rounding can put a ray along a boundary on the wrong side of it)
        t = min(next.x, min(next.y, next.z));
        normal = sideNormal(dir, next, t);
    }
    return false;
}

/////////////////////////////// outskirts ///////////////////////////////

// Outside the area whose buildings are known, there is only a low resolution map of what covers the land. So fill it with plausible buildings: a grid of
// streets and lots, each of which has a box of random size on it.

const float LOT = 26.0;       // size of each lot, in meters
const float TALLEST = 72.0;
const mat2 STREETS = mat2(0.878, 0.479, -0.479, 0.878); // direction of the streets

vec3 hash3(in ivec2 cell)
{
    uvec3 q = uvec3(ivec3(cell, cell.x - cell.y) + 70000)*1664525u + 1013904223u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    q ^= q >> 16u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    return vec3(q >> 8u)/16777216.0;
}

// What covers the land, from the low resolution map (which carries on beyond its edges as its own mirror image)
vec4 landCover(in vec2 xz)
{
    vec2 uv = xz/max(1.0, uAroundWidth) + 0.5;
    return (uAroundWidth > 0.0) ? textureLod(around_sampler, vec3(1.0 - abs(1.0 - mod(uv, 2.0)), 0.5), 0.0) : vec4(0.0, 1.0, 0.0, 0.0);
}

bool onMap(in vec2 xz) { return all(lessThan(abs(xz), 0.5*uStructureH*vec2(uStructureN.xz))); }

// Height of the building on a lot, or zero if there is none. Also returns its corners, and the height of the ground there
float lotBuilding(in ivec2 cell, out vec4 corners, out float base)
{
    vec3 r = hash3(cell);
    vec2 center = (vec2(cell) + 0.5)*LOT;
    vec2 street = vec2((cell.x & 3) == 0 ? 7.0 : 0.0, cell.y % 7 == 0 ? 8.0 : 0.0);
    corners = vec4(center - 0.5*LOT + 1.0 + 4.0*r.x + street, center + 0.5*LOT - 1.0 - 5.0*r.y);
    vec2 xz = center*STREETS; // (the transpose, i.e. the inverse)
    base = 0.0;
    if (onMap(xz)) return 0.0;
    vec4 cover = landCover(xz);
    if (cover.x > 0.2 || cover.y > 0.25 + 0.5*r.z) return 0.0;
    base = groundLevel(xz);
    float height = 6.0 + 10.0*r.z*r.z + (r.x > 0.988 ? 50.0*r.y : 0.0);
    float distance = length(xz);
    if (distance < uFlattened.x) height *= 0.08 + 0.3*r.x*r.x;
    else if (distance < uFlattened.y) height *= mix(1.0, 0.3, step(r.y, 0.5*(uFlattened.y - distance)/max(1.0, uFlattened.y - uFlattened.x)));
    return height;
}

bool traceOutskirts(in vec3 s, in vec3 dir, in float tmax, in int steps, out float t, out ivec2 cell, out vec3 normal)
{
    vec2 x = STREETS*s.xz/LOT;
    vec2 d = STREETS*dir.xz/LOT;
    d += vec2(lessThan(abs(d), vec2(1.0e-8)))*1.0e-8;
    vec2 inv = 1.0/d;

    // Skip the part over the map
    t = 0.0;
    vec2 size = 0.5*uStructureH*vec2(uStructureN.xz);
    vec2 flat_ = dir.xz + vec2(lessThan(abs(dir.xz), vec2(1.0e-8)))*1.0e-8;
    vec2 a = (-size - s.xz)/flat_, b = (size - s.xz)/flat_;
    float enter = max(min(a.x, b.x), min(a.y, b.y)), leave = min(max(a.x, b.x), max(a.y, b.y));
    if (enter < leave && enter <= t && t < leave) t = leave;

    float closing = max(1.0e-3, uHills.y*length(dir.xz) - dir.y); // (see traceGround)
    for (int n=0; n<steps; ++n)
    {
        if (t >= tmax) return false;

        // Leap ahead if this is far above any roof
        float y = s.y + t*dir.y;
        if (dir.y >= 0.0 && y > uHills.x + TALLEST) return false;
        float gap = y - groundLevel(s.xz + t*dir.xz) - TALLEST;
        if (gap > 0.0) { t += max(gap/closing, 0.3*LOT); continue; }

        vec2 p = x + (t + 1.0e-3*LOT)*d;
        cell = ivec2(floor(p));
        vec4 corners;
        float base;
        float height = lotBuilding(cell, corners, base);
        vec2 edge = (vec2(cell) + step(vec2(0.0), d) - x)*inv;
        float next = min(edge.x, edge.y);
        if (height > 0.0 && s.y + dir.y*(dir.y < 0.0 ? next : t) < base + height)
        {
            corners /= LOT;
            vec3 lo = vec3((corners.xy - x)*inv, (base + height - s.y)/dir.y).xzy;
            vec3 hi = vec3((corners.zw - x)*inv, (base - 8.0 - s.y)/dir.y).xzy;
            vec3 near = min(lo, hi), far = max(lo, hi);
            float hit = max(near.x, max(near.y, near.z));
            if (hit > max(t - 1.0, 1.0e-3) && hit < min(far.x, min(far.y, far.z)))
            {
                vec3 side = sideNormal(vec3(d.x, dir.y, d.y), near, hit);
                normal = vec3(side.xz*STREETS, side.y).xzy;
                t = hit;
                return true;
            }
        }
        t = next;
    }
    return false;
}

/////////////////////////////// light ///////////////////////////////

bool inShadow(in vec3 s, in vec3 dir, in float tmax)
{
    float t;
    ivec3 cell;
    vec3 normal;
    return traceStructure(s, dir, tmax, t, cell, normal);
}

// Irradiance from the part of the sky which can be seen between the buildings. This looks through the summary of the city along a few cones, and returns
// the fraction of the view which is open
vec3 skyIrradiance(in vec3 s, in vec3 normal, out float open)
{
    vec3 u = normalize((abs(normal.y) > 0.5) ? vec3(1.0, 0.0, 0.3) : cross(normal, vec3(0.0, 1.0, 0.0)));
    vec3 v = cross(normal, u);
    float h = 4.0*uStructureH;
    float angle = 1.5708*rand();
    vec3 sum = vec3(0.0);
    open = 0.0;
    for (int n=ZERO; n<5; ++n)
    {
        float a = angle + 1.5708*float(n);
        vec3 dir = (n == 4) ? normal : normalize(normal + 1.15*(cos(a)*u + sin(a)*v));
        float weight = (n == 4) ? 0.32 : 0.17;
        if (dir.y < 0.02) { open += 0.5*weight; continue; } // (this one sees the ground)
        float Tr = 1.0;
        float t = 0.9*h;
        for (int i=0; i<4; ++i)
        {
            vec3 q = s + t*dir;
            if (q.y > uStructureH*float(uStructureN.y)) break;
            Tr *= clamp(1.15 - 1.5*textureLod(summary_sampler, structureCoordinates(q), log2(max(1.0, 0.8*t/h))).r, 0.0, 1.0);
            t *= 2.2;
        }
        sum += weight*Tr*skyRadiance(dir);
        open += weight*Tr;
    }
    return PI_*sum;
}

// Light falling on a surface at a given point: from the sun, the sky, and the fireball and fires. The last two
// are known only as the total passing through each point in the gas, which is assumed to come from the center of the fireball.
vec3 cityIrradiance(in vec3 pos, in vec3 normal, out vec3 facing)
{
    vec3 origin = pos + 0.03*uStructureH*normal;
    vec3 s = fromCenter(origin);
    vec3 sun = uSunLight*sunThroughClouds(origin);
    float cosine = dot(uSunDir, normal);
    vec3 E = vec3(0.0);
    if (cosine > 0.0 && uSunDir.y > 0.0 && !inShadow(s, uSunDir, 1.0e5) && !behindHill(s))
    {
    #ifdef HAS_MODEL
        E += cosine*sun*sunTransmittance(origin);
    #else
        float t;
        ivec2 lot;
        vec3 n;
        if (onMap(s.xz) || !traceOutskirts(s, uSunDir, 400.0, 10, t, lot, n)) E += cosine*sun*sunTransmittance(origin);
    #endif
    }

    // Light from the sky, and that reflected by sunlit buildings nearby
    float open;
    vec3 sky = skyIrradiance(s, normal, open);
    vec3 above = skyRadiance(vec3(0.0, 1.0, 0.0));
    E += sky + (1.0 - open)*0.16*(sun*max(0.0, uSunDir.y) + PI_*above);

    // Outside the domain of the gas, the light of the fireball falls off with the square of the distance
    facing = vec3(0.0);
    vec3 center = texelFetch(fireball_sampler, ivec2(0), 0).xyz;
    vec3 ray = center - origin;
    float distance = length(ray);
    ray /= distance;
    float t0, t1;
    intersectBox(origin, ray, uVolMin, uVolMax, t0, t1);
    t0 = clamp(t0 + 0.5*uDL, 0.0, distance);
    vec3 uvw = clamp((origin + t0*ray - uVolMin)/uL, vec3(0.5/vec3(uLightN)), vec3(1.0));
    float falloff = (distance - t0)/distance;
    vec3 fluence = textureLod(fluence_sampler, uvw, 0.0).rgb;
    vec3 glow = falloff*falloff*max(vec3(0.0), fluence - 7.0*above - 0.6*uSunLight*max(0.0, uSunDir.y));
    if (dot(ray, normal) > 0.0 && max(glow.r, max(glow.g, glow.b)) > 0.01*max(E.r, E.g) && !inShadow(s, ray, distance)) facing = glow*dot(ray, normal);
    E += facing + 0.12*glow*open;
    return E;
}

/////////////////////////////// materials ///////////////////////////////

// How much of a repeating pattern of windows covers a pixel, given the position in units of its period, the size of a pixel in the same
// units, and the fraction which is window
float pattern(in float x, in float width, in float cover)
{
    float f = abs(fract(x) - 0.5);
    float w = max(width, 0.02);
    float sharp = clamp((0.5*cover - f)/w + 0.5, 0.0, 1.0);
    return mix(sharp, cover, smoothstep(0.3, 1.0, width));
}

// The arrangement of windows on a wall, in one of several styles. Returns the fraction of the pixel covered by glass, and a random number for each window.
//    at:     horizontal and vertical position, in meters
//    shade:  a random number for each building
float windows(in vec2 at, in float pixel, in int material, in float shade, out float pane)
{
    float style = fract(7.31*shade);
    vec2 period = vec2(2.3 + 0.9*fract(3.7*shade), 3.4);      // rows of separate windows
    vec2 cover = vec2(0.46, 0.54);
    if (material == GLASS) { period = vec2(1.6, 3.9); cover = vec2(0.92, 0.80); }          // all glass
    else if (material == WOOD) { period = vec2(3.1, 2.9); cover = vec2(0.34, 0.45); }
    else if (material == CONCRETE && style < 0.35) { period = vec2(6.0, 3.6); cover = vec2(0.96, 0.46); } // continuous bands
    else if (material == CONCRETE && style < 0.55) { period = vec2(1.9, 3.6); cover = vec2(0.52, 0.90); } // vertical ribs
    vec2 x = at/period;
    pane = mix(hash2(floor(x) + 61.0*shade), 0.5, smoothstep(0.25, 0.8, pixel/period.x));
    return pattern(x.x, pixel/period.x, cover.x)*pattern(x.y, pixel/period.y, cover.y);
}

// Roofs are covered in clutter: plant rooms, vents, water tanks and so on. Returns a factor for the color of the roof
float roofClutter(in vec2 xz, in float pixel, in float shade)
{
    float result = 0.82 + 0.36*noise2(xz/4.0 + 90.0*shade);
    for (int n=ZERO; n<2; ++n)
    {
        float size = (n == 0) ? 9.0 : 4.3;
        float visible = smoothstep(0.7, 0.2, pixel/size);
        if (visible <= 0.0) break;
        vec2 cell = floor(xz/size);
        float h = hash2(cell + float(n)*17.0 + 31.0*shade);
        if (h < 0.45) continue;
        vec2 f = (xz/size - cell - 0.5) + 0.25*(vec2(h*7.0, h*13.0) - floor(vec2(h*7.0, h*13.0)) - 0.5);
        vec2 extent = vec2(0.13 + 0.17*fract(h*23.0), 0.13 + 0.17*fract(h*41.0));
        vec2 shadow = f + 0.16*uSunDir.xz/max(0.3, uSunDir.y); // (each has a shadow next to it)
        if (all(lessThan(abs(f), extent))) result = mix(result, 0.75 + 0.9*fract(h*57.0), visible);
        else if (all(lessThan(abs(shadow), extent))) result = mix(result, 0.38, 0.8*visible);
    }
    return result;
}

// Light coming from a window, given the light falling on it
vec3 windowRadiance(in vec3 pos, in vec3 dir, in vec3 E, in vec3 facing, in Surface surface)
{
    // Behind them are dark rooms, and some blinds and curtains
    if (surface.broken) return 0.012*E/PI_;
    float pane = surface.pane;
    vec3 L = mix(vec3(0.025, 0.028, 0.03), vec3(0.30, 0.28, 0.25), step(0.72, pane)*0.8)*E/PI_;

    // They reflect the sky, other buildings, and the fireball. No two panes are quite parallel
    vec3 r = reflect(dir, surface.normal);
    r = normalize(r + 0.05*(vec3(pane, fract(7.0*pane), fract(13.0*pane)) - 0.5));
    float fresnel = surface.polish + (1.0 - surface.polish)*pow(1.0 - clamp(-dot(dir, surface.normal), 0.0, 1.0), 5.0);
    vec3 s = fromCenter(pos);
    float clear = (r.y < 0.0) ? 0.15 : 1.0;
    float t = 5.0*uStructureH;
    for (int n=ZERO; n<3; ++n)
    {
        clear *= clamp(1.1 - 1.4*textureLod(summary_sampler, structureCoordinates(s + t*r), float(n)).r, 0.0, 1.0);
        t *= 2.3;
    }
    vec3 city = 0.20*(uSunLight*max(0.15, uSunDir.y)*0.6 + PI_*skyRadiance(vec3(0.0, 1.0, 0.0)))/PI_;
    vec3 ray = normalize(texelFetch(fireball_sampler, ivec2(0), 0).xyz - pos);
    return L + fresnel*(mix(city, skyRadiance(normalize(vec3(r.x, abs(r.y) + 0.01, r.z))), clear)
                        + uSunLight*sunThroughClouds(pos)*clear*25.0*smoothstep(0.9985, 0.9998, dot(r, uSunDir))
                        + facing*6.0*pow(max(0.0, dot(r, ray)), 40.0));
}

#ifdef HAS_MODEL
Surface structureSurface(in vec3 pos, in float dist, in ivec3 cell, in vec3 normal)
{
    bool stored;
    vec4 state = structureState(cell, stored);
    float shade;
    int material = describe(state.r, shade);
    vec3 moved = displacement(cell);
    vec3 s = fromCenter(pos) - moved;
    ivec3 from = cellAt(s);
    float variation = hash2(vec2(from.xz)*0.71 + float(from.y)*3.17);

    // Is this the original surface, or where something broke?
    int actual;
    float tone, fuel;
    bool raw = evaluateModel(s - 0.02*uStructureH*normal, actual, tone, fuel) < -0.15*uStructureH;
    if (!raw && actual > 0) { material = actual; shade = tone; }

    vec3 albedo = (material == GLASS)    ? vec3(0.03, 0.035, 0.04) :
                  (material == CONCRETE) ? mix(vec3(0.30, 0.29, 0.28), vec3(0.62, 0.60, 0.56), shade) :
                  (material == MASONRY)  ? mix(vec3(0.33, 0.17, 0.12), vec3(0.58, 0.52, 0.43), shade) :
                  (material == WOOD)     ? mix(vec3(0.22, 0.14, 0.08), vec3(0.62, 0.58, 0.50), shade) :
                  (material == TREE)     ? mix(vec3(0.035, 0.06, 0.018), vec3(0.085, 0.11, 0.035), shade) : mix(vec3(0.16, 0.17, 0.18), vec3(0.55, 0.56, 0.58), shade);
#ifdef HAS_STRUCTURE_COLOR
    if (!raw) albedo = structureColor(s, normal, material, shade);
#endif
    if (raw) albedo = mix(0.9*albedo, vec3(0.34, 0.31, 0.27), 0.3)*(0.65 + 0.6*variation);
    else if (state.g > 0.05) albedo *= mix(1.0, 0.7 + 0.5*variation, 0.6*smoothstep(0.05, 0.6, state.g));
    if (dot(moved, moved) > 0.0) albedo = mix(albedo, vec3(0.36, 0.33, 0.29), 0.25); // (dusty)

    // Whatever has burned is charred
    float other, full;
    evaluateModel(cellCenter(cell) - moved, actual, other, full);
    albedo = mix(albedo, vec3(0.025), clamp((state.b > 0.0 ? 0.5 : 0.0) + 1.6*(full - state.a), 0.0, 0.95));
    vec3 embers = vec3(0.0);
    if (state.b > 0.0) embers = vec3(3.2, 0.9, 0.16)*state.b*(0.25 + 1.3*noise2(vec2(s.x + s.z, s.y - 0.6*uTime)*2.3 + variation));
    return Surface(normal, albedo, embers, 0.0, (material == GLASS && !raw) ? 1.0 : 0.0, 0.4, 0.08, state.g > 0.3);
}
#else
Surface structureSurface(in vec3 pos, in float dist, in ivec3 cell, in vec3 normal)
{
    bool stored;
    vec4 state = structureState(cell, stored);
    float shade;
    int material = describe(state.r, shade);
    vec3 s = fromCenter(pos);
    float pixel = 2.0*dist*uTanHalfFov/uResolution.y;
    float variation = hash2(vec2(cell.xz)*0.71 + float(cell.y)*3.17);

    vec3 wall = (material == GLASS)    ? mix(vec3(0.20, 0.25, 0.29), vec3(0.34, 0.31, 0.27), shade) :
                (material == CONCRETE) ? mix(vec3(0.38, 0.37, 0.35), vec3(0.55, 0.52, 0.46), shade) :
                (material == MASONRY)    ? mix(vec3(0.33, 0.17, 0.12), vec3(0.47, 0.37, 0.28), shade) :
                (material == WOOD)     ? mix(vec3(0.44, 0.41, 0.36), vec3(0.58, 0.55, 0.49), shade) :
                (material == TREE)     ? mix(vec3(0.035, 0.06, 0.018), vec3(0.085, 0.11, 0.035), variation) : vec3(0.33, 0.33, 0.33);
    vec4 actual = texelFetch(colors_sampler, ivec3(cell.xz, 0), 0);
    bool colored = (actual.a > 0.5 && material != TREE && material != BRIDGE);
    if (colored) wall = 0.78*pow(actual.rgb, vec3(2.2));
    vec3 albedo = (material == BRIDGE && normal.y > 0.5) ? vec3(0.11) : wall;
    float window = 0.0;
    float pane = 0.5;
    bool broken = (state.g > 0.05);
    bool loose = (state.g >= 1.0);
    if (!loose && material != TREE && material != BRIDGE)
    {
        if (normal.y == 0.0)
        {
            window = windows(vec2((normal.x != 0.0) ? s.z : s.x, s.y), pixel, material, shade, pane);
            albedo *= 0.86 + 0.28*noise2(vec2(s.x + s.z, s.y)/11.0 + 40.0*shade); // (weathering)
        }
        else
        {
            vec3 tar = vec3(0.10, 0.10, 0.105), gravel = vec3(0.36, 0.345, 0.32), white = vec3(0.62, 0.61, 0.59);
            float kind = fract(11.7*shade + 0.13*float(material));
            albedo = (kind < 0.35) ? tar : (kind < 0.8) ? gravel : white;
            albedo = mix(albedo, wall, 0.25);
            if (material == WOOD) albedo = mix(vec3(0.16, 0.13, 0.11), vec3(0.28, 0.17, 0.12), shade);
            albedo *= roofClutter(s.xz, pixel, shade);
        }
    }

    // Damage: first the windows and walls go, which leaves a bare frame of floors and columns, covered in dust
    if (broken) albedo = mix(albedo, vec3(0.30, 0.27, 0.23), 0.55*smoothstep(0.05, 0.6, state.g))*(0.72 + 0.5*variation);
    if (!loose && state.g >= 0.49 && normal.y == 0.0)
    {
        vec2 at = vec2((normal.x != 0.0) ? s.z : s.x, s.y)/vec2(5.5, 3.6);
        window = pattern(at.x, pixel/5.5, 0.86)*pattern(at.y, pixel/3.6, 0.84);
    }
    if (loose) albedo = mix(vec3(0.23, 0.21, 0.19), wall, 0.3)*(0.6 + 0.7*variation);

    // Soot, from fires or the flash
    float burnt = (state.b > 0.0) ? 0.55 : 0.0;
    albedo *= 1.0 - burnt;

    // Flames inside
    vec3 flames = vec3(0.0);
    if (state.b > 0.0)
    {
        float flicker = 0.5 + 0.8*noise2(vec2(s.x + s.z, s.y*0.7 - 6.0*uTime)*0.35 + float(cell.x + cell.z));
        flames = vec3(3.2, 1.15, 0.28)*state.b*flicker*(window > 0.0 || normal.y != 0.0 ? 1.0 : 0.35);
    }
    return Surface(normal, albedo, flames, 0.0, window, pane, (material == GLASS) ? 0.14 : 0.06, broken);
}
#endif

// The same for one of the made up buildings outside the map
Surface outskirtsSurface(in vec3 pos, in float dist, in ivec2 cell, in vec3 normal)
{
    vec3 s = fromCenter(pos);
    vec3 r = hash3(cell + 977);
    float pixel = 2.0*dist*uTanHalfFov/uResolution.y;

    // Borrow the color of some building on the map
    vec4 actual = texelFetch(colors_sampler, ivec3(ivec2(r.xy*vec2(uStructureN.xz)), 0), 0);
    vec3 wall = (actual.a > 0.5) ? 0.78*pow(actual.rgb, vec3(2.2)) : mix(vec3(0.33, 0.20, 0.15), vec3(0.47, 0.42, 0.35), r.z);
    vec3 albedo = wall;
    float window = 0.0;
    float pane = 0.5;
    bool ruined = length(s.xz) < mix(uFlattened.x, uFlattened.y, 0.5*r.x);
    if (normal.y > 0.5)
        albedo = mix((r.z < 0.35) ? vec3(0.10) : (r.z < 0.8) ? vec3(0.36, 0.345, 0.32) : vec3(0.62, 0.61, 0.59), wall, 0.25)*roofClutter(s.xz, pixel, r.x);
    else
        window = windows(vec2(dot(s.xz, vec2(-normal.z, normal.x)), s.y), pixel, MASONRY, r.z, pane);
    if (ruined) albedo = mix(vec3(0.23, 0.21, 0.19), wall, 0.2)*(0.6 + 0.7*r.y);
    if (normal.y < 0.5) albedo *= smoothstep(-6.0, 9.0, s.y - groundLevel(s.xz)); // (darker towards the bottom)
    vec3 flames = (ruined && r.y < 0.12) ? vec3(3.2, 1.15, 0.28)*(0.4 + 0.8*noise2(vec2(s.x + s.z, s.y - 6.0*uTime)*0.25 + 9.0*r.x)) : vec3(0.0);
    return Surface(normal, albedo, flames, 0.0, ruined ? 0.0 : window, pane, 0.06, ruined);
}

// Color of the ground between the buildings, and how much of it is water. (The position is relative to the center, and pixel is the size of one there)
vec3 cityGround(in vec2 xz, in vec3 elsewhere, in float pixel, out float water)
{
    const vec3 WATER = vec3(0.02, 0.035, 0.04);
    const vec3 PARK = vec3(0.075, 0.105, 0.04);
    const vec3 PAVED = vec3(0.22, 0.21, 0.195);

    // Far away, buildings are too small to draw, except as a texture
    vec3 far = elsewhere;
    water = 0.0;
    if (uAroundWidth > 0.0)
    {
        vec4 cover = mix(landCover(xz), vec4(0.3, 0.3, 0.0, 0.0), smoothstep(400.0, 2500.0, pixel));
        float speckle = 0.45*mix(hash2(floor(xz/19.0)), 0.5, smoothstep(6.0, 19.0, pixel)) + 0.35*mix(hash2(floor(xz/43.0) + 7.3), 0.5, smoothstep(14.0, 43.0, pixel))
                      + 0.3*mix(noise2(xz/260.0), 0.5, smoothstep(90.0, 260.0, pixel)) + 0.3*mix(noise2(xz/900.0 + 3.7), 0.5, smoothstep(300.0, 900.0, pixel));
        vec3 built = mix(mix(vec3(0.10, 0.10, 0.10), PARK, 0.3), mix(vec3(0.07, 0.065, 0.06), vec3(0.40, 0.37, 0.34), clamp(speckle - 0.15, 0.0, 1.0)), smoothstep(3.0, 14.0, pixel));
        if (length(xz) < uFlattened.x) built = vec3(0.20, 0.185, 0.165)*(0.6 + 0.8*speckle);
        water = smoothstep(0.35, 0.65, cover.x);
        far = mix(mix(built, PARK*(0.7 + 0.6*noise2(xz/130.0))*(0.7 + 0.6*noise2(xz/23.0)), smoothstep(0.3, 0.7, cover.y)), WATER, water);
    }

    vec2 p = xz/uStructureH + 0.5*vec2(uStructureN.xz) - 0.5;
    if (any(lessThan(p, vec2(-1.0))) || any(greaterThan(p, vec2(uStructureN.xz)))) return far;
    vec2 i = floor(p);
    vec2 f = smoothstep(vec2(0.25), vec2(0.75), p - i);
    vec3 sum = vec3(0.0);
    float wet = 0.0;
    float road = 0.0;
    for (int n=ZERO; n<4; ++n)
    {
        ivec2 o = ivec2(n & 1, n >> 1);
        ivec2 q = ivec2(i) + o;
        vec4 color = vec4(far, water);
        float weight = mix(1.0 - f.x, f.x, float(o.x))*mix(1.0 - f.y, f.y, float(o.y));
        if (all(greaterThanEqual(q, ivec2(0))) && all(lessThan(q, uStructureN.xz)))
        {
            int kind = int(texelFetch(map_sampler, ivec3(q, 0), 0).z + 0.05);
            color.rgb = (kind == 1) ? vec3(0.075, 0.075, 0.08) : (kind == 2) ? PARK*(0.65 + 0.7*noise2(xz/9.0)) : (kind == 3) ? WATER : (kind == 5) ? vec3(0.13, 0.11, 0.095) : (kind == 6) ? vec3(0.50, 0.43, 0.32) : PAVED;
            color.a = (kind == 3) ? 1.0 : 0.0;
            if (kind == 1) road += weight;
        }
        sum += weight*color.rgb;
        wet += weight*color.a;
    }
    water = wet;

    // Cars
    float visible = road*smoothstep(4.0, 1.0, pixel);
    if (visible > 0.3)
    {
        vec2 spot = floor(xz/vec2(2.4, 2.4));
        float car = hash2(spot);
        if (car > 0.90) sum = mix(sum, (car > 0.975) ? vec3(0.45) : (car > 0.95) ? vec3(0.03) : (car > 0.935) ? vec3(0.45, 0.28, 0.03) : vec3(0.14, 0.15, 0.17), 0.8*visible);
    }
    return sum;
}

// Find the first building along a ray, before it reaches the ground. Returns whether there is one, how far away it is, and what it is like there
bool traceCity(in vec3 pos, in vec3 dir, in float tmax, inout float t, out Surface surface)
{
    vec3 s = fromCenter(pos);
    vec3 normal;
    float hit;
    ivec3 cell;
    if (traceStructure(s, dir, tmax, hit, cell, normal))
    {
        t = hit;
        surface = structureSurface(pos + hit*dir, hit, cell, normal);
        return true;
    }
#ifndef HAS_MODEL
    ivec2 lot;
    if (uAroundWidth > 0.0 && traceOutskirts(s, dir, min(tmax, min(0.5*uAroundWidth, 0.45*LOT*uResolution.y/uTanHalfFov)), 120, hit, lot, normal))
    {
        t = hit;
        surface = outskirtsSurface(pos + hit*dir, hit, lot, normal);
        return true;
    }
#endif
    return false;
}
