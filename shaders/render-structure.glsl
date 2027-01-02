//////////////////////////////////////////////////////////////////////////////////////////////////////
// Drawing the city (see structure-common.glsl)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D blocks_sampler;     // is there anything in each brick?
uniform sampler3D map_sampler;
uniform sampler3D colors_sampler;     // colors of the walls in each column
uniform sampler3D around_sampler;     // what covers the surrounding area: (water, plants, anything else)
uniform float uAroundWidth;           // width of that in meters, or zero if it is not known
uniform float uLights;                // brightness of windows and streets at night
uniform float uSharpness;             // size of the pixels of the final image, relative to those of this one (see render-upsample.glsl)
uniform vec2  uFlattened;             // distances from the center within which the shock wave has flattened and damaged whatever is outside the map

// Normal of the side of a box through which a ray passes, given its direction, and the distances at which it crosses each of the three planes
vec3 sideNormal(in vec3 dir, in vec3 crossing, in float t)
{
    return (crossing.x == t) ? vec3(-sign(dir.x), 0.0, 0.0) : (crossing.y == t) ? vec3(0.0, -sign(dir.y), 0.0) : vec3(0.0, 0.0, -sign(dir.z));
}

vec3 hash3(in ivec3 cell)
{
    uvec3 q = uvec3(cell + 70000)*1664525u + 1013904223u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    q ^= q >> 16u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    return vec3(q >> 8u)/16777216.0;
}

vec3 rotate(in vec3 v, in vec3 axis, in vec2 angle) { return v*angle.x + cross(axis, v)*angle.y + axis*dot(axis, v)*(1.0 - angle.x); }

// Rubble is drawn as broken pieces at all angles, rather than as cubes. Does a ray hit the one in a voxel V, which it enters at a distance t? If so, this
// updates the distance and the normal. (This is all in voxels. Each piece turns as it moves)
bool hitRubble(in vec3 x, in vec3 dir, in ivec3 V, in int material, in ivec3 moved, inout float t, inout vec3 normal)
{
    vec3 random = hash3(V - moved);
    vec3 axis = normalize(random - 0.5 + 1.0e-3);
    float turned = 6.2832*fract(7.7*random.x + 3.3*random.y) + length(vec3(moved))*(0.4 + random.z);
    vec2 angle = vec2(cos(turned), sin(turned));
    vec3 size = ((material == WOOD)  ? vec3(0.50, 0.24, 0.09) :
                 (material == GLASS) ? vec3(0.40, 0.36, 0.05) :
                 (material == TREE)  ? vec3(0.45, 0.40, 0.36) : vec3(0.46, 0.37, 0.25))*(0.7 + 0.35*random.yzx);
    vec3 p = rotate(x - vec3(V) - 0.5, axis, vec2(angle.x, -angle.y));
    vec3 q = rotate(dir, axis, vec2(angle.x, -angle.y));
    q += vec3(lessThan(abs(q), vec3(1.0e-6)))*1.0e-6;
    vec3 lo = (-size - p)/q, hi = (size - p)/q;
    vec3 near = min(lo, hi), far = max(lo, hi);
    float hit = max(near.x, max(near.y, near.z));
    if (hit < max(0.0, t - 0.5) || hit > min(far.x, min(far.y, far.z))) return false;
    t = hit;
    normal = rotate(sideNormal(q, near, hit), axis, angle);
    return true;
}

#ifdef HAS_MODEL
vec4 originAt(in ivec3 X)
{
    uvec4 tile = texelFetch(structure_table, X >> 3, 0);
    return texelFetch(origin_sampler, ivec3(tile.xyz)*8 + (X & 7), 0);
}

// How far (in meters) a block has moved from where it started
vec3 displacement(in ivec3 X) { return uStructureH*vec3(unpackMoved(originAt(X))); }

ivec3 cellAt(in vec3 s) { return ivec3(floor(s/uStructureH + vec3(0.5, 0.0, 0.5)*vec3(uStructureN))); }
vec3 cellCenter(in ivec3 X) { return (vec3(X) + 0.5 - vec3(0.5, 0.0, 0.5)*vec3(uStructureN))*uStructureH; }

float modelDistance(in vec3 s)
{
    int material;
    float shade, fuel;
    return evaluateModel(s, material, shade, fuel);
}

// Corners of a tetrahedron
vec3 corner(in int n) { return (n == 0) ? vec3(1.0, -1.0, -1.0) : (n == 1) ? vec3(-1.0, -1.0, 1.0) : (n == 2) ? vec3(-1.0, 1.0, -1.0) : vec3(1.0); }

// Blocks are drawn with the shape of the part of the object which they came from, rather than as cubes. So given that a ray enters a solid voxel V
// at a distance t, look for the surface nearby. Returns false if the ray just misses it. Otherwise the distance and normal are updated, unless
// this is where something broke off, in which case the side of the voxel is as good as any other surface.
// (All of this is in one loop, since compilers write out the whole distance function again for each place which uses it. They are also slow to
// deal with returning from inside loops)
bool refineSurface(in vec3 s, in vec3 dir, in ivec3 V, inout float t, inout vec3 normal)
{
    const int STEPS = 9, HALVINGS = 5;
    const int START = 0, STEP = 1, HALVE = 2, NEIGHBOR = 3, SLOPE = 4, HIT = 5, MISS = 6;
    float h = uStructureH;
    vec3 moved = displacement(V);
    s -= moved;
    float a = max(0.0, t - 1.2*h);
    float b = a;
    float dt = (t + 1.8*h - a)/float(STEPS);
    int stage = START;
    int count = 0;
    vec3 p = s + a*dir;
    vec3 at = p;
    vec3 slope = vec3(0.0);
    for (int n=ZERO; n<1 + STEPS + HALVINGS + 1 + 4 && stage < HIT; ++n)
    {
        float d = modelDistance(at);
        bool found = false;
        if (stage == START)
        {
            stage = (d < ((a > 0.0) ? 0.0 : -0.1*h)) ? HIT : STEP;
            b = a + dt;
            at = s + b*dir;
        }
        else if (stage == STEP)
        {
            if (d < 0.0)
            {
                stage = HALVE;
                count = 0;
                at = s + 0.5*(a + b)*dir;
            }
            else
            {
                if (++count == STEPS) stage = MISS;
                a = b;
                b += dt;
                at = s + b*dir;
            }
        }
        else if (stage == HALVE)
        {
            if (d < 0.0) b = 0.5*(a + b); else a = 0.5*(a + b);
            at = s + 0.5*(a + b)*dir;
            if (++count == HALVINGS)
            {
                // Is this part of the surface still there, next to V?
                p = s + b*dir;
                ivec3 C = cellAt(p + moved);
                bool stored;
                found = (C == V || (structureState(C, stored).r > 0.0 && distance(displacement(C), moved) <= 0.5*h));
                stage = NEIGHBOR;
                at = cellCenter(C) - moved;
            }
        }
        else if (stage == NEIGHBOR)
        {
            if (d < OUTSIDE*h) stage = HIT; else found = true;
        }
        else
        {
            slope += d*corner(count);
            ++count;
            at = p + 0.12*h*corner(count);
            if (count == 4)
            {
                t = b;
                normal = normalize(slope + 1.0e-9);
                stage = HIT;
            }
        }
        if (found)
        {
            stage = SLOPE;
            count = 0;
            at = p + 0.12*h*corner(0);
        }
    }
    return stage == HIT;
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
    bool found = false;
    cell = ivec3(0);
    for (int n=ZERO; n<1100 && t < t1; ++n)
    {
        vec3 p = x + (t + 2.0e-3)*dir;
        ivec3 V = ivec3(floor(p));
        ivec3 B = V >> 3;
        vec3 edge = (vec3(B) + ahead)*8.0;
        if (texelFetch(blocks_sampler, B, 0).r >= 0.5)
        {
            edge = vec3(V) + ahead;
            if (B != brick)
            {
                brick = B;
                corner = ivec3(texelFetch(structure_table, B, 0).xyz)*8;
            }
            vec4 state = texelFetch(structure_sampler, corner + (V & 7), 0);
            if (state.r > 0.0)
            {
                cell = V;
                found = true;
                bool rubble = (state.g >= 1.0);
                ivec3 moved = ivec3(0);
            #ifdef HAS_MODEL
                if (rubble)
                {
                    vec4 origin = originAt(V);
                    rubble = isRubble(origin);
                    moved = unpackMoved(origin);
                }
                if (!rubble)
                {
                    float hit = t*uStructureH;
                    found = refineSurface(s, dir, V, hit, normal);
                    if (found) t = hit/uStructureH;
                }
            #endif
                float shade;
                if (rubble) found = hitRubble(x, dir, V, describe(state.r, shade), moved, t, normal);
                if (found) break;
            }
        }
        vec3 next = (edge - x)*inv;
        next += 1.0e9*vec3(lessThanEqual(next, vec3(t))); // (rounding can put a ray along a boundary on the wrong side of it)
        t = min(next.x, min(next.y, next.z));
        normal = sideNormal(dir, next, t);
    }
    t *= uStructureH;
    return found;
}

/////////////////////////////// outskirts ///////////////////////////////

// Outside the area whose buildings are known, there is only a low resolution map of what covers the land. So fill it with plausible buildings: a grid of
// streets and lots, each of which has a box of random size on it.

const float LOT = 26.0;       // size of each lot, in meters
const float TALLEST = 72.0;
const mat2 STREETS = mat2(0.878, 0.479, -0.479, 0.878); // direction of the streets

vec3 hash3(in ivec2 cell) { return hash3(ivec3(cell, cell.x - cell.y)); }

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

// Light falling on a surface at a given point. This has to be found in stages, in between which to trace the shadows (see tracePath, in render-scene.glsl)
struct Light
{
    vec3 origin;      // where to trace them from
    vec3 sun;         // light of the sun,
    bool sunlit;      // and whether it gets there
    vec3 glow;        // light of the fireball and fires,
    vec3 ray;         // the direction to their center,
    float distance;   // how far away that is,
    bool seen;        // and whether anything is in the way
};

// The light of the fireball and fires is known only as the total passing through each point in the gas, which is assumed to come from the center of the
// fireball. Outside the domain of the gas, this falls off with the square of the distance
Light lightAt(in vec3 pos, in vec3 normal)
{
    Light light;
    light.origin = pos + 0.03*uStructureH*normal;
    light.sun = uSunLight*sunThroughClouds(light.origin);
    light.sunlit = false;
    light.seen = false;
    vec4 fireball = texelFetch(fireball_sampler, ivec2(0), 0); // (whose size is zero if there is none)
    light.ray = fireball.xyz - light.origin;
    light.distance = length(light.ray);
    light.ray /= light.distance;
    float t0, t1;
    intersectBox(light.origin, light.ray, uVolMin, uVolMax, t0, t1);
    t0 = clamp(t0 + 0.5*uDL, 0.0, light.distance);
    vec3 uvw = clamp(toVolume(light.origin + t0*light.ray), vec3(0.5/vec3(uLightN)), vec3(1.0));
    float falloff = (light.distance - t0)/light.distance;
    vec3 fluence = textureLod(fluence_sampler, uvw, 0.0).rgb;
    light.glow = ((fireball.w > 0.0) ? falloff*falloff : 0.0)*max(vec3(0.0), fluence - 7.0*skyRadiance(vec3(0.0, 1.0, 0.0)) - 0.6*uSunLight*max(0.0, uSunDir.y));
    return light;
}

bool needsSunRay(in Light light, in vec3 normal)
{
    return dot(uSunDir, normal) > 0.0 && uSunDir.y > 0.0 && !behindHill(fromCenter(light.origin));
}

bool needsFireballRay(in Light light, in vec3 normal)
{
    vec3 others = PI_*skyRadiance(vec3(0.0, 1.0, 0.0)) + (light.sunlit ? light.sun : vec3(0.0));
    return dot(light.ray, normal) > 0.0 && max(light.glow.r, max(light.glow.g, light.glow.b)) > 0.005*max(others.r, others.g);
}

// The total, including light from the sky, and that reflected by sunlit buildings nearby. Also returns the part which comes straight from the fireball
vec3 cityIrradiance(in Light light, in vec3 normal, out vec3 facing)
{
    float open;
    vec3 E = skyIrradiance(fromCenter(light.origin), normal, open);
    E += (1.0 - open)*0.16*(light.sun*max(0.0, uSunDir.y) + PI_*skyRadiance(vec3(0.0, 1.0, 0.0)));
    if (light.sunlit) E += max(0.0, dot(uSunDir, normal))*light.sun*sunTransmittance(light.origin);
    facing = light.seen ? light.glow*max(0.0, dot(light.ray, normal)) : vec3(0.0);
    return E + facing + 0.12*light.glow*open;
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

// Light from the rooms of a building at night, if the given fraction of them is lit. Once they are too small to see, this has to find the average over several of them. That
// varies less the more there are, but never becomes completely uniform
vec3 litRooms(in vec2 room, in vec2 pixel, in float lit, in float shade)
{
    vec2 detail = max(vec2(0.0), log2(1.6*pixel));
    vec3 sum = vec3(0.0);
    for (int n=ZERO; n<2; ++n)
    {
        vec2 number = exp2(floor(detail) + float(n));
        vec3 r = hash3(ivec2(floor(room/number)) + 131*ivec2(1, 3)*(n + int(floor(detail.y))) + int(4096.0*shade));
        float count = number.x*number.y;
        float each = (count < 1.5) ? step(1.0 - lit, r.x)*(0.3 + 1.4*r.y*r.y) : 0.77*clamp(lit + (r.x - 0.5)*sqrt(5.0*lit*(1.0 - lit)/count), 0.0, 1.0);
        vec3 color = mix(vec3(1.0, 0.56, 0.24), vec3(0.95, 0.90, 0.78), smoothstep(0.55, 0.8, r.z + 0.5*shade - 0.25));
        float w = (n == 0) ? 1.0 - fract(max(detail.x, detail.y)) : fract(max(detail.x, detail.y));
        sum += w*each*color;
    }
    return sum;
}
vec3 roomLight; // from the last wall to be looked up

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
    roomLight = vec3(0.0);
    if (uLights > 0.0)
    {
        // (the staff of a few offices are all still at work, while other buildings are almost empty)
        float busy = fract(17.3*shade + 0.31*float(material));
        roomLight = uLights*litRooms(x, vec2(pixel)/period, (busy > 0.93) ? 0.7 : 0.03 + 0.26*busy*busy, fract(5.17*shade));
    }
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

const vec3 FLAMES = vec3(0.55, 0.14, 0.018); // average light of a building on fire (not quite as bright as a wall in the sun)

// How that varies over a surface, given the size of a pixel there. (corner says how close this is to the edges of a block, so that the fire does not look like a set of squares)
vec3 flamesAt(in vec3 s, in vec3 normal, in float corner, in float seed, in float pixel)
{
    vec2 p = (normal.y != 0.0) ? s.xz + vec2(0.0, 2.0*uTime) : vec2(s.x + s.z, 0.55*s.y - 5.0*uTime);
    float n = 0.62*noise2(0.42*p + seed) + 0.38*noise2(vec2(1.27, 1.15)*p - 3.0*seed);
    float heat = smoothstep(0.32, 0.80, n + 0.16 - 0.30*corner*corner);
    heat = mix(heat, 0.42, smoothstep(1.5, 6.0, pixel));
    return 2.4*heat*mix(vec3(0.50, 0.075, 0.006), vec3(0.62, 0.20, 0.032), heat);
}

#ifdef HAS_MODEL
Surface structureSurface(in vec3 pos, in float dist, in ivec3 cell, in vec3 normal)
{
    bool stored;
    vec4 state = structureState(cell, stored);
    float shade;
    int material = describe(state.r, shade);
    vec4 origin = originAt(cell);
    bool rubble = (state.g >= 1.0 && isRubble(origin));
    vec3 moved = uStructureH*vec3(unpackMoved(origin));
    vec3 s = fromCenter(pos) - moved;
    ivec3 from = cellAt(s);
    float variation = hash2(vec2(from.xz)*0.71 + float(from.y)*3.17);

    // Is this the original surface, or where something broke? And how much of this block could burn? (As above, this is only written once)
    bool raw = false;
    float full = 0.0;
    for (int n=ZERO; n<2; ++n)
    {
        int actual;
        float tone, fuel;
        float d = evaluateModel((n == 0) ? s - 0.02*uStructureH*normal : cellCenter(cell) - moved, actual, tone, fuel);
        if (n == 1) full = fuel;
        else if (rubble) raw = (variation < 0.6); // (only some of its sides were on the outside)
        else if (d < -0.15*uStructureH) raw = true;
        else if (actual > 0) { material = actual; shade = tone; }
    }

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
    float pixel = 2.0*dist*uTanHalfFov/uResolution.y*uSharpness;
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
        vec3 f = abs(s/uStructureH + 0.5*vec3(uStructureN)*vec3(1.0, 0.0, 1.0) - vec3(cell) - 0.5)*(1.0 - abs(normal));
        flames = flamesAt(s, normal, 2.0*max(f.x, max(f.y, f.z)), float((cell.x*7 + cell.z*13) & 63), pixel)*state.b*(window > 0.0 || normal.y != 0.0 ? 1.0 : 0.35);
    }
    if (window > 0.0 && !broken) flames += window*roomLight;
    return Surface(normal, albedo, flames, 0.0, window, pane, (material == GLASS) ? 0.14 : 0.06, broken);
}
#endif

// The same for one of the made up buildings outside the map
Surface outskirtsSurface(in vec3 pos, in float dist, in ivec2 cell, in vec3 normal)
{
    vec3 s = fromCenter(pos);
    vec3 r = hash3(cell + 977);
    float pixel = 2.0*dist*uTanHalfFov/uResolution.y*uSharpness;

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
    vec3 flames = (ruined && r.y < 0.12) ? FLAMES*(0.4 + 0.8*noise2(vec2(s.x + s.z, s.y - 6.0*uTime)*0.25 + 9.0*r.x)) : ruined ? vec3(0.0) : window*roomLight;
    return Surface(normal, albedo, flames, 0.0, ruined ? 0.0 : window, pane, 0.06, ruined);
}

vec3 streetLight = vec3(0.0); // coming from the last piece of ground to be looked up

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
        if (uLights > 0.0 && length(xz) > uFlattened.y)
        {
            // (streets and windows which are too small to see)
            float spots = mix(smoothstep(0.80, 0.97, hash2(floor(xz/23.0) + 3.1))*6.0, 0.55, smoothstep(8.0, 23.0, pixel));
            streetLight = uLights*(1.0 - water)*(1.0 - smoothstep(0.3, 0.7, cover.y))*(0.35 + 1.3*noise2(xz/700.0 + 9.0))*spots*vec3(0.42, 0.25, 0.11);
        }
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
    if (uLights > 0.0)
    {
        // Lamps along the streets
        vec2 block = floor(xz/29.0);
        vec2 lamp = fract(xz/29.0) - 0.5 - 0.45*(vec2(hash2(block + 7.3), hash2(block + 41.9)) - 0.5);
        float pools = mix(exp(-16.0*dot(lamp, lamp)), 0.20, smoothstep(5.0, 25.0, pixel))*(0.5 + hash2(block + 3.7));
        streetLight = (length(xz) > uFlattened.y) ? uLights*road*(0.10 + 1.1*pools)*vec3(0.50, 0.30, 0.13) : vec3(0.0);
    }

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
