//////////////////////////////////////////////////////////////////////////////////////////////////////
// What happens to the buildings, which goes roughly like this:
//
//   - The pressure and wind of the shock wave act on each block. Walls which face it feel the most, as it is reflected from them.
//   - Walls and windows break first. What is left of a concrete or steel building is then a bare frame, which takes a stronger wind to
//     bring down. Brick and wooden buildings have no frame, so they collapse along with their walls.
//   - Anything left without support falls. Tall buildings with badly damaged frames also give way under their own weight after a while.
//   - Falling floors crush those below them, so a collapse spreads downwards.
//   - Most of what falls turns to dust, which is passed on to the gas. The rest ends up as rubble.
//   - The heat of the flash starts fires, which spread.
//
// This runs several times per timestep. Each time, loose blocks can move by one place in the direction uMove (or for horizontal directions,
// that of the wind along it). Since every voxel is updated independently, each has to work out both whether its own contents leave, and
// whether something arrives from next door. This works because the same function of the source voxel, moves(), decides both.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D map_sampler;    // (height, material, kind of ground, level of the ground) for each column
uniform sampler3D V_sampler;      // velocity of the gas
uniform floatSampler3D U0_sampler;     // state of the gas during the blast
uniform floatSampler3D U1_sampler;
uniform bool  uBlasting;
uniform ivec3 uMove;
uniform bool  uReact;             // apply damage and fire this time?
uniform float uMoveDt;            // time available for each move
uniform int   uSeed;
uniform vec3  uFlash;             // position of the center of the fireball
uniform float uFlashEnergy;       // thermal energy it radiated during this step, as joules over 4 pi
uniform float uFireSpeed;         // speeds up the spread of fire
uniform float uPeak;              // the peak of the shock wave, relative to what the grid can resolve
uniform vec3  uShock;             // beyond the domain of the gas: where the shock wave starts and ends this step, and its pressure

uvec3 random3(in ivec3 X, in int seed)
{
    uvec3 q = uvec3(X + ivec3(seed*7919, seed*104729, seed*1299709))*1664525u + 1013904223u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    q ^= q >> 16u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    return q >> 8u;
}

vec3 uniformRandom(in ivec3 X, in int seed) { return vec3(random3(X, seed))/16777216.0; }

vec4 fetchState(in ivec3 X)
{
    bool stored;
    return structureState(X, stored);
}

// The lowest voxel above the ground
int lowest(in ivec2 X)
{
    X = clamp(X, ivec2(0), uStructureN.xz - 1);
    return int(floor(texelFetch(map_sampler, ivec3(X, 0), 0).w/uStructureH));
}

bool solid(in ivec3 X) { return X.y < lowest(X.xz) || fetchState(X).r > 0.0; }

// Position relative to the center of the floor, in meters
vec3 groundPosition(in ivec3 X) { return (vec3(X) + 0.5 - vec3(0.5, 0.0, 0.5)*vec3(uStructureN))*uStructureH; }

// Position within the domain of the gas, in voxel units
vec3 gasPosition(in ivec3 X) { return groundPosition(X)/uDL + vec3(0.5, 0.0, 0.5)*vec3(uN); }

bool inGas(in vec3 x) { return all(greaterThan(x, vec3(0.0))) && all(lessThan(x, vec3(uN))); }

// Does the contents of a voxel move this time, and in which direction?
bool moves(in ivec3 X, out ivec3 to)
{
    to = X;
    vec4 state = fetchState(X);
    if (state.r <= 0.0 || state.g < 1.0) return false;
    float speed = 22.0;
    ivec3 direction = uMove;
    if (uMove.y == 0)
    {
        vec3 x = gasPosition(X);
        if (!inGas(x)) return false;
        vec3 v = sampleVelocity(V_sampler, x);
        float along = dot(v, vec3(uMove));
        if (along < 0.0) direction = -uMove;
        speed = max(0.0, abs(along) - 15.0)*(solid(X - ivec3(0, 1, 0)) ? 0.15 : 0.5); // (pieces lying on the ground are harder to move)
    }
    to = X + direction;
    if (uniformRandom(X, uSeed).x > speed*uMoveDt/uStructureH || to.y < lowest(to.xz)) return false;
    bool stored;
    return structureState(to, stored).r <= 0.0 && stored;
}

// Same, but if two voxels try to move to the same place then only one of them can
bool leaves(in ivec3 X, out ivec3 to)
{
    if (!moves(X, to)) return false;
    ivec3 direction = to - X;
    if (direction == uMove) return true;
    ivec3 other;
    return !(moves(to + direction, other) && other == to);
}

// Pressure (in Pascals) which breaks the walls of a building, and that which brings down its frame. These are for the peak pressure of the shock wave
// plus that of the wind behind it, and roughly follow "The Effects of Nuclear Weapons", Glasstone & Dolan, sections 5.139 on
vec2 strength(in int material)
{
    return (material == GLASS)    ? vec2(2.0e4, 1.1e5) :
           (material == CONCRETE) ? vec2(4.0e4, 1.25e5) :
           (material == MASONRY)  ? vec2(4.5e4) :
           (material == WOOD)     ? vec2(2.8e4) :
           (material == BRIDGE)   ? vec2(2.2e5) : vec2(2.4e4);
}

const vec4 EMPTY = vec4(0.0);

// What is left where something just turned to dust: an empty voxel, with the mass of it (relative to concrete)
vec4 dust(in int material)
{
    return vec4(0.0, (material == TREE) ? 0.06 : (material == WOOD) ? 0.35 : (material == GLASS) ? 0.7 : 1.0, 0.0, 0.0);
}

// Is there a clear view between two points? (In voxel units, by sampling the summary at intervals)
bool visible(in vec3 a, in vec3 b)
{
    vec3 d = b - a;
    float distance = length(d);
    d /= distance;
    float t = 6.0;
    for (int n=ZERO; n<48; ++n)
    {
        if (t >= distance) break;
        vec3 x = a + t*d;
        if (x.y > float(uStructureN.y)) break;
        if (textureLod(summary_sampler, x/vec3(uStructureN), 0.0).r > 0.5) return false;
        t += max(1.0, 0.09*t);
    }
    return true;
}

// The pressure on the building at some point, and for how long it has been acting
float pressureAt(in ivec3 X, in vec3 x, out float acting)
{
    acting = uDt;
    float distance = length(groundPosition(X).xz);
    if (distance > uShock.x && distance <= uShock.y)
    {
        acting = max(uDt, 0.5);
        return uShock.z;
    }
    if (!inGas(x)) return 0.0;
    vec3 v = sampleVelocity(V_sampler, x);
    if (!uBlasting) return 0.6*dot(v, v);
    vec4 a, b;
    ivec3 G = clamp(ivec3(x), ivec3(0), uN - 1);
    toPrimitive(fetchFloat(U0_sampler, G), fetchFloat(U1_sampler, G), a, b);
    return uPeak*(abs(b.x - airPressure(x.y*uDL)) + 0.5*a.x*dot(v, v));
}

// (Changes can be smaller than an 8 bit texture can represent, so round up or down at random)
float dither(in float x, in float random) { return floor(clamp(x, 0.0, 1.0)*255.0 + random)/255.0; }

void kernel(in ivec3 X, out vec4 state_out)
{
    vec4 state = fetchState(X);
    ivec3 to;
    bool moved = false;
    if (state.r > 0.0)
    {
        if (state.g >= 1.0 && leaves(X, to)) { state_out = EMPTY; return; }
    }
    else
    {
        // Does anything arrive?
        ivec3 from = X - uMove;
        bool arrives = leaves(from, to) && to == X;
        if (!arrives && uMove.y == 0)
        {
            from = X + uMove;
            arrives = leaves(from, to) && to == X;
        }
        if (!arrives) { state_out = uReact ? EMPTY : state; return; }
        state = fetchState(from);
        moved = true;
    }

    vec3 random = uniformRandom(X, uSeed + 31);
    bool loose = (state.g >= 1.0);
    float shade;
    int material = describe(state.r, shade);

    // Buildings are mostly empty space, so only a small part of their volume is left as rubble. The rest turns to dust
    if (moved && random.x < 0.13) { state_out = dust(material); return; }

    // Rubble packs down to a fraction of the height of the building it came from
    if (uReact && loose)
    {
        vec4 below = fetchState(X - ivec3(0, 1, 0));
        if (below.r > 0.0 && below.g >= 1.0 && random.y < 1.0 - exp(-uDt/0.7)) { state_out = 0.35*dust(material); return; }
    }

    // Nothing is left of what stood where there is now a crater
    if (length(groundPosition(X).xz) < uCrater.x) { state_out = dust(material); return; }

    if (uReact)
    {
        ivec3 up = ivec3(0, 1, 0);
        vec3 x = gasPosition(X);
        vec2 withstands = strength(material);
        bool framed = (withstands.y > 1.01*withstands.x);

        // Each part of a building has a slightly different strength, so it breaks up into chunks
        float chunk = uniformRandom(X/3, 5).y + 0.5*uniformRandom(X, 6).y;
        withstands *= (0.7 + 0.45*chunk)*(0.85 + 0.3*shade);

        // Which of its sides are open, either to the outside, or to parts of the building which have lost their walls?
        vec4 east = fetchState(X + ivec3(1, 0, 0)), west = fetchState(X - ivec3(1, 0, 0)), south = fetchState(X + ivec3(0, 0, 1)), north = fetchState(X - ivec3(0, 0, 1)), above = fetchState(X + up);
        bool exposed = (east.r == 0.0 || west.r == 0.0 || south.r == 0.0 || north.r == 0.0 || above.r == 0.0);
        bool open = exposed || max(max(east.g, west.g), max(south.g, north.g)) > 0.45;

        if (!loose)
        {
            float acting;
            float load = pressureAt(X, x, acting);
            if (load > 1.0e3)
            {
                // A shock wave is reflected from the sides which face it, while those behind are sheltered, as are buildings with others just in front
                vec3 ray = normalize(vec3(X) + 0.5 - uFlash);
                vec3 facing = abs(ray)*vec3((ray.x > 0.0 ? west : east).r == 0.0, above.r == 0.0 && ray.y < 0.0, (ray.z > 0.0 ? north : south).r == 0.0);
                float front = max(facing.x, max(facing.y, facing.z));
                vec3 along = vec3(ray.x, 0.0, ray.z)/max(0.2, length(ray.xz));
                vec3 s = vec3(X) + 0.5 - 7.0*along;
                float sheltered = textureLod(summary_sampler, s/vec3(uStructureN), 0.0).r + textureLod(summary_sampler, (s - 7.0*along)/vec3(uStructureN), 0.0).r;
                load *= 1.0 - 0.18*sheltered*length(ray.xz);

                // First the windows and walls
                float onWalls = load*mix(0.75, 1.3, front)*(open ? 1.0 : 0.5);
                float limit = framed ? 0.5 : 1.0;
                if (onWalls > 0.25*withstands.x) state.g = max(state.g, min(0.3, 0.3*onWalls/withstands.x));
                if (onWalls > withstands.x && state.g < limit)
                {
                    state.g = min(limit, state.g + acting/0.12*(onWalls/withstands.x - 0.6));
                    if (framed && state.g >= limit && random.z < 0.3) { state_out = dust(material); return; }
                }

                // Then the frame
                if (framed && load > withstands.y) state.g += 0.5*acting/0.12*(load/withstands.y - 0.6);
            }

            // Floors falling from above break whatever they land on
            if (above.r > 0.0 && above.g >= 1.0 && fetchState(X + 2*up).g >= 1.0) state.g += uDt/(framed ? 0.5 : 0.25);

            if (X.y > lowest(X.xz) && material != BRIDGE)
            {
                // Anything left without support falls down
                if (!solid(X - up))
                {
                    float supports = 0.0;
                    for (int k=-1; k<=1; ++k)
                    for (int i=-1; i<=1; ++i)
                    {
                        vec4 below = fetchState(X + ivec3(i, -1, k));
                        if (below.r > 0.0 && below.g < 1.0) supports += min(1.0, 1.5 - below.g);
                    }
                    if (supports < 2.0 && random.y < 1.0 - exp(-uDt/0.25)) state.g = 1.0;
                }

                // A damaged frame can give way under the weight of whatever stands on it
                vec4 map = texelFetch(map_sampler, ivec3(X.xz, 0), 0);
                float weight = map.w + map.x - (float(X.y) + 0.5)*uStructureH; // (as the height of building above)
                if (framed && state.g > 0.55 && random.y < uDt*0.9*(state.g - 0.5)*max(0.0, weight - 25.0)/60.0) state.g = 1.0;
            }

            if (state.g >= 1.0)
            {
                state.g = 1.0;
                if (random.z < 0.5) { state_out = dust(material); return; }
            }
            else state.g = min(254.0/255.0, dither(state.g, random.z));
        }

        // The flash sets fire to whatever faces it. About 1 J/mm^2 is enough to char wood and ignite paper and cloth
        if (exposed && uFlashEnergy > 0.0)
        {
            vec3 ray = uFlash - vec3(X) - 0.5;
            float exposure = uFlashEnergy/(dot(ray, ray)*uStructureH*uStructureH);
            if (exposure > 1.0e4 && visible(vec3(X) + 0.5 + normalize(ray), uFlash))
            {
                float chance = 1.0 - exp(-exposure/2.5e6*((material == TREE || material == WOOD) ? 1.0 : 0.35));
                if (state.a > 0.02 && uniformRandom(X/2, 77 + uSeed).z < chance) state.b = max(state.b, 0.3);
            }
        }

        // Fire spreads to its neighbors, and upwards fastest
        if (state.a > 0.02)
        {
            float near = max(max(max(east.b, west.b), max(south.b, north.b)), max(above.b, 3.0*fetchState(X - up).b));
            if (state.b <= 0.0 && random.x < 1.0 - exp(-uDt*uFireSpeed*0.02*near)) state.b = 0.1;
        }
        if (state.b > 0.0)
        {
            state.b = (state.a > 0.02) ? dither(min(1.0, state.b + uDt*uFireSpeed*0.03), random.y) : dither(state.b - 0.1*uDt*uFireSpeed, random.y);
            state.a = dither(state.a - uDt*uFireSpeed*0.004*state.b, random.z);
            if (state.a <= 0.02 && !loose && !framed && random.x < uDt*uFireSpeed*0.03) state.g = 1.0; // burnt out shells collapse
        }
    }
    state_out = state;
}
