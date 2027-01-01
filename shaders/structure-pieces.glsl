//////////////////////////////////////////////////////////////////////////////////////////////////////
// What happens to an object defined by a scene (see structure-model.glsl). This is a more detailed version of structure-update.glsl, in which
// whatever breaks comes apart in irregular pieces, which have momentum.
//
// Blocks which are still part of the structure carry the weight of those above, shared between whatever is below each of them. They break when
//   - this is more than the material can bear
//   - whatever is still holding them up is too far to the side
//   - the wind, or any other load which the scene puts on them, is too strong
//   - something hits them hard enough.
// So cutting away one side of a tower brings all of it down, since the rest is crushed by the extra weight.
//
// Once they have broken off, blocks fall, are blown about, and bounce off each other. When they hit something hard they may turn to dust. Those
// which started out next to each other, as part of the same piece, stay together.
//
// Each step starts with a pass in which every block reacts to what is going on around it. It is followed by several in which the loose ones can
// move by one place, while any change in the weight on the others is passed on to their neighbors. (As with any other kernel, each voxel can only
// write to itself. So to move a block, the place where it was and the place where it goes both have to come to the same conclusion about it.)
//
// As well as the state described in structure-common.glsl, there are two more textures:
//   origin:  how far the block has moved from where it started, in voxels
//   motion:  for loose blocks, their velocity in meters per second, and one if they are no longer part of a piece. For others:
//               x:  the stress due to the weight which they carry, in MPa
//               y:  how far to the side is whatever holds them up, in voxels
//               z:  how many blocks share their weight (negative if these are to the side, since there are none below)
//               w:  how much stronger they are than usual. Since whatever a scene defines must have been able to stand up in the first place, this is
//                   worked out before the start, by letting everything settle
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D motion_sampler;
uniform sampler3D V_sampler;      // velocity of the gas
uniform sampler3D T_sampler;      // and its temperature
uniform bool  uReact;
uniform bool  uSettle;            // before the start: find the weight on each block, and make them strong enough to bear it
uniform ivec3 uMove;              // axis along which blocks can move in this pass
uniform float uMoveDt;            // the time which this stands for
uniform float uRoll;              // a number from 0 to 1, which is the same for all blocks so that those with the same velocity move together
uniform int   uSeed;
uniform float uFireSpeed;         // speeds up the spread of fire
uniform float uWindLoad;          // pressure of the wind, relative to rho v^2/2
uniform float uPieceSize;         // in voxels
uniform float uScatter;           // how fast they move apart when they break off, in m/s
uniform float uReach;             // how far things can stick out, relative to the usual limit for each material

const ivec3 UP = ivec3(0, 1, 0);

uvec3 scramble(in ivec3 x)
{
    uvec3 q = uvec3(x + 32768)*1664525u + 1013904223u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    q ^= q >> 16u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    return q >> 8u;
}

vec3 randomAt(in ivec3 X, in int seed) { return vec3(scramble(X + ivec3(seed*79, seed*104, seed*129)))/16777216.0; }

struct Block
{
    vec4 state;
    ivec3 moved;
    vec4 motion;
    bool stored;
};

Block fetchBlock(in ivec3 X)
{
    Block b;
    b.state = vec4(0.0);
    b.moved = ivec3(0);
    b.motion = vec4(0.0);
    b.stored = false;
    if (any(lessThan(X, ivec3(0))) || any(greaterThanEqual(X, uStructureN))) return b;
    uvec4 tile = texelFetch(structure_table, X >> 3, 0);
    if (tile.a == 0u) return b;
    ivec3 p = ivec3(tile.xyz)*8 + (X & 7);
    b.stored = true;
    b.state = texelFetch(structure_sampler, p, 0);
    if (b.state.r > 0.0)
    {
        b.moved = unpackMoved(texelFetch(origin_sampler, p, 0));
        b.motion = texelFetch(motion_sampler, p, 0);
    }
    return b;
}

bool present(in Block b) { return b.state.r > 0.0; }
bool loose(in Block b)   { return b.state.r > 0.0 && b.state.g >= 1.0; }
bool intact(in Block b)  { return b.state.r > 0.0 && b.state.g < 1.0; }

ivec3 beside(in int n) { return (n == 0) ? ivec3(1, 0, 0) : (n == 1) ? ivec3(-1, 0, 0) : (n == 2) ? ivec3(0, 0, 1) : ivec3(0, 0, -1); }

// Which piece does a block belong to, given where it started? These are irregular, so that they look broken rather than cut
ivec3 pieceOf(in ivec3 origin)
{
    vec3 x = vec3(origin)/uPieceSize;
    return ivec3(floor(x + 0.33*sin(2.3*x.yzx + 1.0) + 0.17*sin(5.1*x.zxy + 2.0)));
}

// Position relative to the center of the floor, in meters
vec3 groundPosition(in ivec3 X) { return (vec3(X) + 0.5 - vec3(0.5, 0.0, 0.5)*vec3(uStructureN))*uStructureH; }

// The lowest voxel above the ground
int lowest(in ivec3 X) { return int(floor(groundLevel(groundPosition(X).xz)/uStructureH + 0.5)); }

// The velocity of the gas at a point relative to the center of the floor
vec3 windAt(in vec3 s)
{
    vec3 x = s/uDL + vec3(0.5, 0.0, 0.5)*vec3(uN);
    if (any(lessThan(x, vec3(0.0))) || any(greaterThan(x, vec3(uN)))) return vec3(0.0);
    return sampleVelocity(V_sampler, x);
}

/////////////////////////////// materials ///////////////////////////////

float choose(in int material, in float glass, in float concrete, in float masonry, in float wood, in float leaves, in float steel)
{
    return (material == GLASS) ? glass : (material == CONCRETE) ? concrete : (material == MASONRY) ? masonry : (material == WOOD) ? wood : (material == TREE) ? leaves : steel;
}

float weight(in int material)    { return choose(material, 0.012,  0.024, 0.019,  0.005, 0.003, 0.030); } // MPa per meter of height, allowing for hollow spaces
float crushing(in int material)  { return choose(material, 15.0,   35.0,  8.0,    12.0,  8.0,   120.0); } // the stress which they can bear, in MPa
float reach(in int material)     { return choose(material, 2.0,    6.0,   2.5,    5.0,   6.0,   15.0);  } // how far they can stick out without support, in meters
float strength(in int material)  { return choose(material, 5.0e3,  1.1e5, 4.5e4,  2.0e4, 2.4e4, 2.4e5); } // pressure of a gust which breaks a wall, in Pascals
float toughness(in int material) { return choose(material, 2.0,    11.0,  10.0,   16.0,  20.0,  35.0);  } // how fast they can hit something without falling to bits, in m/s
float drag(in int material)      { return choose(material, 0.045,  0.001, 0.0025, 0.05,  0.08,  0.01);  } // rho C A/(2 m), for a piece of a wall of typical thickness
float dusty(in int material)     { return choose(material, 0.1,    1.0,   1.0,    0.3,   0.06,  0.05);  } // how much dust they make, relative to concrete

// An empty voxel, with the mass of whatever just turned to dust there
Block dust(in int material)
{
    Block b;
    b.state = vec4(0.0, dusty(material), 0.0, 0.0);
    b.moved = ivec3(0);
    b.motion = vec4(0.0);
    b.stored = true;
    return b;
}

// Each piece sets off in a slightly different direction, which opens up cracks between them
vec4 kick(in ivec3 piece) { return vec4(uScatter*(randomAt(piece, 11) - 0.5), 0.0); }

/////////////////////////////// bearing weight ///////////////////////////////

Block bear(in ivec3 X, in Block b)
{
    float shade;
    int material = describe(b.state.r, shade);
    bool ground = (X.y <= lowest(X));
    const float SLOPE = 0.5; // (walls can lean by this much)

    // What holds it up? Each block below takes a share of the weight, which is less for those diagonally below
    float far = ground ? 0.0 : 1.0e3;
    float shares = ground ? 1.0 : 0.0;
    vec4 falling = vec4(0.0), torn = vec4(0.0); // (mean velocity of those nearby which have come loose, and of the ones from the same piece)
    ivec3 piece = pieceOf(X);
    if (!ground) for (int n=ZERO; n<5; ++n)
    {
        ivec3 Y = (n < 4) ? X + beside(n) - UP : X - UP;
        Block c = fetchBlock(Y);
        if (loose(c))
        {
            falling += vec4(c.motion.xyz, 1.0);
            if (pieceOf(Y - c.moved) == piece) torn += vec4(c.motion.xyz, 1.0);
        }
        if (!intact(c)) continue;
        far = min(far, max(0.0, c.motion.y + ((n < 4) ? 1.0 - SLOPE : -SLOPE)));
        shares += (n < 4) ? 0.25 : 1.0;
    }

    // The neighbors at the same level can help too. Those with nothing below them lean on whichever are closer to some support
    float load = weight(material)*uStructureH;
    vec4 sides = vec4(1.0e3);
    for (int n=ZERO; n<4; ++n)
    {
        ivec3 Y = X + beside(n);
        Block c = fetchBlock(Y);
        if (loose(c))
        {
            falling += vec4(c.motion.xyz, 1.0);
            if (pieceOf(Y - c.moved) == piece) torn += vec4(c.motion.xyz, 1.0);
        }
        if (!intact(c)) continue;
        sides[n] = c.motion.y;
        far = min(far, c.motion.y + 1.0);
        if (c.motion.z < 0.0 && c.motion.y > b.motion.y) load -= c.motion.x/c.motion.z;
    }
    if (shares == 0.0) shares = -dot(vec4(lessThan(sides, vec4(far))), vec4(1.0));

    // The weight from above. (Blocks can also hang from those above them, if all else fails)
    for (int n=ZERO; n<5; ++n)
    {
        ivec3 Y = (n < 4) ? X + beside(n) + UP : X + UP;
        Block c = fetchBlock(Y);
        if (loose(c) && pieceOf(Y - c.moved) == piece) torn += vec4(c.motion.xyz, 1.0);
        if (!intact(c)) continue;
        far = min(far, c.motion.y + 2.0);
        if (c.motion.z > 0.0) load += c.motion.x*((n < 4) ? 0.25 : 1.0)/c.motion.z;
    }

    float stress = load/crushing(material);
    float stretch = far*uStructureH/max(uReach*reach(material), uStructureH);
    if (uSettle)
    {
        b.motion = vec4(load, far, shares, max(1.0, max(2.5*stress, 1.5*min(stretch, 3.0))));
        return b;
    }
    float strong = b.motion.w;
    vec3 random = randomAt(X, uSeed + 13);
    bool crushed = stress > strong*(0.7 + 0.6*randomAt(piece, 5).z) && random.x < 1.0 - exp(-uMoveDt/0.01);
    if (crushed || stretch > strong)
    {
        if (random.y < (crushed ? 0.4 : 0.004)) return dust(material);
        b.state.g = 1.0;
        b.motion = (falling.w > 0.0) ? vec4(falling.xyz/falling.w, 0.0) : kick(piece);
        return b;
    }
    if (torn.w > 0.0)
    {
        // Each piece breaks off as a whole
        b.state.g = 1.0;
        b.motion = vec4(torn.xyz/torn.w, 0.0);
        return b;
    }
    b.motion = vec4(load, far, shares, strong);
    return b;
}

/////////////////////////////// moving ///////////////////////////////

// Does a block move during this pass, and if so where to? A whole row of them can move at once, if there is space beyond it
bool moves(in ivec3 X, out ivec3 to)
{
    to = X;
    Block b = fetchBlock(X);
    if (!loose(b)) return false;
    float chance = uMoveDt/uStructureH;
    float v = dot(b.motion.xyz, vec3(uMove));
    if (uRoll >= abs(v)*chance) return false;
    ivec3 direction = (v > 0.0) ? uMove : -uMove;
    to = X + direction;
    ivec3 Y = X;
    for (int n=ZERO; n<12; ++n)
    {
        Y += direction;
        if (Y.y < lowest(Y)) return false;
        b = fetchBlock(Y);
        if (!present(b)) return true; // (anything can leave the box)
        if (!loose(b) || uRoll >= dot(b.motion.xyz, vec3(direction))*chance) return false;
    }
    return true; // (if there isn't any space after all, whatever is at the far end gets crushed)
}

// Same, but if two blocks try to move to the same place from opposite sides then only one of them can
bool leaves(in ivec3 X, out ivec3 to)
{
    if (!moves(X, to)) return false;
    ivec3 direction = to - X;
    if (direction == uMove) return true;
    ivec3 other;
    return !(moves(to + direction, other) && other == to);
}

Block move(in ivec3 X, in Block b)
{
    ivec3 to;
    for (int side=ZERO; side<2; ++side)
    {
        ivec3 from = (side == 0) ? X - uMove : X + uMove;
        if (leaves(from, to) && to == X)
        {
            b = fetchBlock(from);
            b.moved += X - from;
            return b;
        }
    }
    if (present(b) && leaves(X, to))
    {
        b.state = vec4(0.0);
        b.moved = ivec3(0);
        b.motion = vec4(0.0);
    }
    return b;
}

/////////////////////////////// reacting ///////////////////////////////

// (Changes can be smaller than an 8 bit texture can represent, so round up or down at random)
float dither(in float x, in float random) { return floor(clamp(x, 0.0, 1.0)*255.0 + random)/255.0; }

// Damage done to a block by one of its neighbors, which is moving towards it at the given speed
float impact(in Block other, in float speed, in int material)
{
    if (!loose(other) || speed < 0.25*toughness(material)) return 0.0;
    float shade;
    return 0.6*pow(speed/toughness(material), 2.0)*min(2.0, weight(describe(other.state.r, shade))/weight(material));
}

// A loose block may be stopped by one of its neighbors, in the given direction along an axis. This updates its velocity along that axis, and returns
// how hard it hit
float collide(in Block other, in float direction, inout float v, in float w)
{
    if (!present(other)) return 0.0;
    bool solid_ = intact(other);
    float hit = direction*(v - (solid_ ? 0.0 : w));
    if (direction*v <= 0.0 || hit < 0.4) return 0.0;
    v = solid_ ? -0.12*v : 0.5*(v + w);
    return solid_ ? hit : 0.5*hit;
}

// The blocks of a piece share their momentum, and any which have been left behind are pulled back into line. This adds up the velocity of those next to
// one of them, and how far they have moved
void join(in Block other, in ivec3 X, in ivec3 piece, inout vec4 velocity, inout vec3 moved)
{
    if (!loose(other) || other.motion.w > 0.5 || pieceOf(X - other.moved) != piece) return;
    velocity += vec4(other.motion.xyz, 1.0);
    moved += vec3(other.moved);
}

Block react(in ivec3 X)
{
    Block b = fetchBlock(X);
    if (!present(b)) { b.state = vec4(0.0); return b; } // (this forgets any dust)
    vec3 random = randomAt(X, uSeed + 31);
    ivec3 piece = pieceOf(X - b.moved);
    float shade;
    int material = describe(b.state.r, shade);
    vec4 state = b.state;
    vec3 x = groundPosition(X);
    Block above = fetchBlock(X + UP), below = fetchBlock(X - UP);
    Block east = fetchBlock(X + ivec3(1, 0, 0)), west = fetchBlock(X - ivec3(1, 0, 0)), south = fetchBlock(X + ivec3(0, 0, 1)), north = fetchBlock(X - ivec3(0, 0, 1));

    if (state.g < 1.0)
    {
        vec3 u = windAt(x);
        float withstands = strength(material)*(0.6 + 0.6*randomAt(piece, 5).y + 0.2*randomAt(X, 6).y);
        if (material == WOOD || material == TREE) withstands *= mix(0.3, 1.0, smoothstep(0.0, 0.5, state.a)); // (whatever has burned is weaker)

        // The wind, on any sides which face it
        float wind = uWindLoad*0.6*dot(u, u);
        if (wind > 200.0)
        {
            vec3 facing = abs(u)*vec3((u.x > 0.0) ? !present(west) : !present(east), (u.y > 0.0) ? !present(below) : !present(above), (u.z > 0.0) ? !present(north) : !present(south));
            float load = wind*max(facing.x, max(facing.y, facing.z))/max(1.0e-3, length(u));
            if (load > 0.25*withstands) state.g = max(state.g, min(0.3, 0.3*load/withstands));
            if (load > withstands) state.g += uDt/0.12*(load/withstands - 0.6);
        }
    #ifdef HAS_STRUCTURE_LOAD
        float extra = structureLoad(x, uTime);
        if (extra > withstands) state.g += uDt/0.04*(extra/withstands - 0.6);
    #endif

        // Whatever hits it
        state.g += impact(above, -above.motion.y, material) + impact(below, below.motion.y, material) + impact(east, -east.motion.x, material)
                 + impact(west, west.motion.x, material) + impact(south, -south.motion.z, material) + impact(north, north.motion.z, material);

        if (state.g >= 1.0)
        {
            if (random.z < 0.1) return dust(material);
            state.g = 1.0;
            b.motion = kick(piece);
        }
        else state.g = min(254.0/255.0, dither(state.g, random.z));
    }
    else
    {
        bool ground = (X.y <= lowest(X));
        float floor_ = (ground || intact(below)) ? 0.0 : loose(below) ? below.motion.y : -1.0e3; // (how fast whatever is below is going down)
        vec3 v = b.motion.xyz;
        float rubble = b.motion.w;
        vec3 middle = vec3(X) + 0.5;
        if (rubble < 0.5)
        {
            // The blocks of each piece stay together, until they hit something
            vec4 velocity = vec4(v, 1.0);
            vec3 moved = vec3(b.moved);
            join(above, X + UP, piece, velocity, moved);
            join(below, X - UP, piece, velocity, moved);
            join(east,  X + ivec3(1, 0, 0), piece, velocity, moved);
            join(west,  X - ivec3(1, 0, 0), piece, velocity, moved);
            join(south, X + ivec3(0, 0, 1), piece, velocity, moved);
            join(north, X - ivec3(0, 0, 1), piece, velocity, moved);
            if (velocity.w < ((material == WOOD) ? 2.5 : 1.5)) rubble = 1.0; // (hardly any of the piece is left around it)
            v = velocity.xyz/velocity.w + clamp(8.0*uStructureH*(moved/velocity.w - vec3(b.moved)), vec3(-3.0), vec3(3.0));
            middle = (vec3(piece) + 0.5)*uPieceSize + vec3(b.moved);
        }

        // The wind drags them along. (It is that at the middle of the piece, so that it doesn't tear it apart)
        middle -= vec3(0.5, 0.0, 0.5)*vec3(uStructureN);
        vec3 slip = windAt(vec3(middle.x, max(0.5, middle.y), middle.z)*uStructureH) - v;
        v += slip*(1.0 - exp(-uWindLoad*drag(material)*length(slip)*uDt));

        // They fall unless there is something below
        float hit = 0.0;
        if (v.y < floor_ - 0.3 || (v.y <= 0.0 && floor_ == 0.0))
        {
            hit = floor_ - v.y;
            vec2 scatter = random.yz - 0.5;
            v.xz = (v.xz + ((hit > 2.0) ? 0.6*hit*scatter : vec2(0.0)))*exp(-4.0*uDt);
            v.y = floor_ + ((hit > 4.0) ? 0.1*hit : 0.0);

            // The sides of a heap are only stable if they are not too steep
            ivec3 direction = beside(int(random.y*3.999));
            if (rubble > 0.5 && hit < 1.0 && !ground && !present(fetchBlock(X + direction)) && !present(fetchBlock(X + direction - UP))) v.xz = 5.0*vec2(direction.xz);
        }
        else v.y -= 9.81*uDt;

        if (v.x > 0.0) hit = max(hit, collide(east, 1.0, v.x, east.motion.x)); else hit = max(hit, collide(west, -1.0, v.x, west.motion.x));
        if (v.z > 0.0) hit = max(hit, collide(south, 1.0, v.z, south.motion.z)); else hit = max(hit, collide(north, -1.0, v.z, north.motion.z));
        if (v.y > 0.0) hit = max(hit, collide(above, 1.0, v.y, above.motion.y));
        if (hit > 3.0) rubble = 1.0;
        hit = max(0.0, hit/toughness(material) - 0.25);
        if (random.x < 0.85*(1.0 - exp(-0.7*hit*hit))) return dust(material);
        if (rubble > 0.5 && dot(v, v) > 16.0 && random.y < 1.0 - exp(-0.4*uDt*dusty(material))) return dust(material); // (which trails behind whatever is falling)
        b.motion = vec4(clamp(v, vec3(-120.0), vec3(120.0)), rubble);
    }

    // Fire spreads to its neighbors, and upwards fastest. Hot gas also sets fire to whatever it touches
    if (state.a > 0.02)
    {
        float near = max(max(max(east.state.b, west.state.b), max(south.state.b, north.state.b)), max(above.state.b, 3.0*below.state.b));
        vec3 uvw = x/uL + vec3(0.5, 0.0, 0.5);
        float hot = unpackFields(textureLod(T_sampler, clamp(uvw, vec3(0.0), vec3(1.0)), 0.0), x.y).r;
        if (hot > 250.0) near += 0.4*pow(hot/250.0, 2.0);
        if (state.b <= 0.0 && random.x < 1.0 - exp(-uDt*uFireSpeed*0.02*near)) state.b = 0.1;
    }
    if (state.b > 0.0)
    {
        state.b = (state.a > 0.02) ? dither(min(1.0, state.b + uDt*uFireSpeed*0.03), random.y) : dither(state.b - 0.1*uDt*uFireSpeed, random.y);
        state.a = dither(state.a - uDt*uFireSpeed*0.004*state.b, random.z);
        if (state.a <= 0.02 && random.x < uDt*uFireSpeed*0.03) return dust(material); // (burnt to ash)
    }
    b.state = state;
    return b;
}

void kernel(in ivec3 X, out vec4 state_out, out vec4 origin_out, out vec4 motion_out)
{
    Block b;
    if (uReact) b = react(X);
    else
    {
        b = fetchBlock(X);
        if (intact(b)) b = bear(X, b);
        else b = move(X, b);
    }
    state_out = b.state;
    origin_out = present(b) ? packMoved(b.moved, loose(b) && b.motion.w > 0.5) : vec4(0.0);
    motion_out = b.motion;
}
