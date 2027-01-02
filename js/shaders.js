// Generated from shaders/*.glsl by scripts/build (do not edit)

var Shaders = {

'atmosphere': `
#ifdef SI_UNITS
//////////////////////////////////////////////////////////////////////////////////////////////////////
// The undisturbed atmosphere, in scenes which use SI units. It cools steadily with height up to the stratosphere, and its pressure and
// density fall by about a factor of three over each 9 km. These functions can also be used by the user's programs.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform float uAirPressure;        // at the ground
uniform float uAirTemperature;     // at the ground
uniform float uLapseRate;          // the rate at which it cools with height
uniform float uGravity;

const float GAS_CONSTANT = 287.0;  // of air, in J/(kg K)
const float HEAT_CAPACITY = 1004.5; // of air at constant pressure, in J/(kg K)
const float STRATOSPHERE = 216.65; // temperature

float airTemperature(in float height)
{
    return max(uAirTemperature - uLapseRate*height, min(uAirTemperature, STRATOSPHERE));
}

float airPressure(in float height)
{
    float top = max(0.0, uAirTemperature - STRATOSPHERE)/max(1.0e-9, uLapseRate);
    float pressure = uAirPressure*pow(airTemperature(min(height, top))/uAirTemperature, uGravity/(GAS_CONSTANT*max(1.0e-9, uLapseRate)));
    return pressure*exp(-uGravity*max(0.0, height - top)/(GAS_CONSTANT*STRATOSPHERE));
}

float airDensity(in float height)
{
    return airPressure(height)/(GAS_CONSTANT*airTemperature(height));
}

// Gas which rises (without exchanging any heat) expands as the pressure falls, by one over this factor
float airCompression(in float height)
{
    return pow(airPressure(height)/uAirPressure, 1.0/1.4);
}

// Rate at which rising gas cools as it expands, relative to the undisturbed air around it, per meter.
// The gas is hotter than the air by the given amount.
float risingCools(in float height, in float excess)
{
    float ambient = airTemperature(height);
    return uGravity/HEAT_CAPACITY*(1.0 + excess/ambient) - ((ambient > STRATOSPHERE) ? uLapseRate : 0.0);
}

// Where gases mix, it is their density which averages out, rather than their temperature (so a little cold air is enough to quench hot gas, which
// contains much less heat than the same volume of anything cooler). So instead of its temperature, what is stored for each voxel is its lightness,
// i.e. 1 - density/(density of the air at the same height). These convert the fields to and from the form which the user's programs work with.
vec4 unpackFields(in vec4 q, in float height)
{
    q.x = airTemperature(height)*q.x/max(1.0 - q.x, 0.002);
    return q;
}

vec4 packFields(in vec4 T, in float height)
{
    T.x = T.x/max(1.0, airTemperature(height) + T.x);
    return T;
}

#else
vec4 unpackFields(in vec4 q, in float height) { return q; }
vec4 packFields(in vec4 T, in float height) { return T; }
#endif
`,

'billows': `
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
`,

'blast-common': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Compressible gas dynamics, used for the blast phase of explosions (see js/blast.js).
//
// The conserved quantities are stored at voxel centers, per unit volume, in two textures:
//      U0 = (density, momentum)
//      U1 = (total energy, density times each of the passive scalars T.gba)
//
// SI units are assumed (see atmosphere.glsl). Air is treated as an ideal gas with a ratio of specific heats of 1.4.
//////////////////////////////////////////////////////////////////////////////////////////////////////

const float GAMMA = 1.4;

// Primitive variables: a = (density, velocity), b = (pressure, scalars)
void toPrimitive(in vec4 U0, in vec4 U1, out vec4 a, out vec4 b)
{
    float rho = max(U0.x, 1.0e-4);
    vec3 v = U0.yzw/rho;
    float p = (GAMMA - 1.0)*(U1.x - 0.5*rho*dot(v, v));
    a = vec4(rho, v);
    b = vec4(max(p, 1.0), U1.yzw/rho);
}

void toConserved(in vec4 a, in vec4 b, out vec4 U0, out vec4 U1)
{
    U0 = vec4(a.x, a.x*a.yzw);
    U1 = vec4(b.x/(GAMMA - 1.0) + 0.5*a.x*dot(a.yzw, a.yzw), a.x*b.yzw);
}
`,

'blast-fields': `
// Convert the state of the gas into the velocity and scalar fields, which are used for rendering,
// and by the main solver when it takes over (see blast-upsample.glsl). The last channel of the velocity is the factor by which the gas is hotter than it
// would be if it expanded (or was compressed) until its pressure was that of the undisturbed air.

uniform floatSampler3D U0_sampler;
uniform floatSampler3D U1_sampler;
uniform bool uRemoveSound;   // give the state the gas would have once its pressure relaxed to that of the air

// Velocity averaged over the surrounding voxels, which removes any ripples at the scale of the grid
vec3 smoothVelocity(in ivec3 X)
{
    vec4 sum = vec4(0.0);
    for (int k=-1; k<=1; ++k)
    for (int j=-1; j<=1; ++j)
    for (int i=-1; i<=1; ++i)
    {
        ivec3 Y = X + ivec3(i, j, k);
        if (any(lessThan(Y, ivec3(0))) || any(greaterThanEqual(Y, uN))) continue;
        sum += (2.0 - abs(float(i)))*(2.0 - abs(float(j)))*(2.0 - abs(float(k)))*fetchFloat(U0_sampler, Y);
    }
    return sum.yzw/max(sum.x, 1.0e-4);
}

void kernel(in ivec3 X, out vec4 V_out, out vec4 T_out)
{
    vec4 a, b;
    toPrimitive(fetchFloat(U0_sampler, X), fetchFloat(U1_sampler, X), a, b);
    vec3 v = uRemoveSound ? smoothVelocity(X) : a.yzw;

    float height = heightAt(float(X.y) + 0.5);
    float temperature = b.x/(GAS_CONSTANT*a.x);
    float squeezed = pow(b.x/airPressure(height), (GAMMA - 1.0)/GAMMA);
    if (uRemoveSound) { temperature /= squeezed; squeezed = 1.0; }
    V_out = toHalf(vec4(v, squeezed));
    T_out = toHalf(packFields(vec4(temperature - airTemperature(height), b.yzw), height));
}
`,

'blast-initial': `
// State of the gas at the start of the blast, according to the user's "initial" program

void kernel(in ivec3 X, out vec4 U0_out, out vec4 U1_out)
{
    vec3 wsP = worldPosition(vec3(X) + 0.5);
    vec3 v = vec3(0.0);
    vec4 T = vec4(0.0);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
    initial_conditions(wsP, uL, uDL, v, T, medium, mediumAlbedo);
    float pressure = airPressure(wsP.y);
    float density = airDensity(wsP.y);
    initial_blast(wsP, uL, uDL, pressure, density, v, T);
    toConserved(vec4(density, v), vec4(pressure, T.gba), U0_out, U1_out);
}
`,

'blast-sources': `
// Apply the user's "inject" program to the gas (e.g. loss of heat by radiation, and dust lifted from the ground), and buoyancy.

uniform floatSampler3D U0_sampler;
uniform floatSampler3D U1_sampler;

void kernel(in ivec3 X, out vec4 U0_out, out vec4 U1_out)
{
    vec4 a, b;
    toPrimitive(fetchFloat(U0_sampler, X), fetchFloat(U1_sampler, X), a, b);
    vec3 wsP = worldPosition(vec3(X) + 0.5);
    if (collisionSDF(wsP, uTime, uL, uDL) >= 0.0)
    {
        float ambient = airTemperature(wsP.y);
        pressure_ratio = b.x/airPressure(wsP.y);
        float temperature = b.x/(GAS_CONSTANT*a.x);
        vec3 v = a.yzw;
        vec4 T = vec4(temperature - ambient, b.yzw);
        vec3 vInflow      = vec3(0.0);
        vec4 Tinflow      = vec4(0.0);
        vec3 mediumInflow = vec3(0.0);
        vec3 mediumAlbedo = vec3(0.5);
        inject(wsP, uTime, uL, uDL, v, vInflow, T, Tinflow, mediumInflow, mediumAlbedo);
        v += uDt*vInflow;
        T += uDt*Tinflow;

        // (relative to the undisturbed air, whose weight is supported by its pressure gradient)
        v.y += uDt*uGravity*(airDensity(wsP.y)/a.x - 1.0);

        a.yzw = v;
        b.x = a.x*GAS_CONSTANT*max(0.25*ambient, T.r + ambient);
        b.yzw = max(T.gba, vec3(0.0));
    }
    toConserved(a, b, U0_out, U1_out);
}
`,

'blast-speed': `
// For each row of voxels along z: the highest speed at which anything can travel, which limits the timestep, and the highest pressure relative
// to the undisturbed air. (This is written to a 2D image, to be read back by the CPU). Where the voxels are larger it takes longer to cross them, so
// the speed is divided by their size relative to the smallest

uniform floatSampler3D U0_sampler;
uniform floatSampler3D U1_sampler;
layout(location = 0) out vec4 speed_out;

void main()
{
    ivec2 ij = ivec2(gl_FragCoord.xy);
    float speed = 0.0;
    float pressure = 0.0;
    for (int k=0; k<uN.z; ++k)
    {
        vec4 a, b;
        toPrimitive(fetchFloat(U0_sampler, ivec3(ij, k)), fetchFloat(U1_sampler, ivec3(ij, k)), a, b);
        vec3 v = (abs(a.yzw) + sqrt(GAMMA*b.x/a.x))/voxelSize(vec3(ij, k) + 0.5);
        speed = max(speed, max(v.x, max(v.y, v.z)));
        pressure = max(pressure, b.x);
    }
    speed_out = vec4(speed, pressure - airPressure(heightAt(float(ij.y) + 0.5)), 0.0, 1.0);
}
`,

'blast-sweep': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Advance the Euler equations along one axis (AXIS) by one substep. This is a second order Godunov method: within each voxel
// the state is reconstructed as a limited linear function, advanced by half a step (MUSCL-Hancock), and then
// the jump at each face is resolved into waves with the HLLC approximate Riemann solver. Shocks stay sharp, and move at the right
// speed, because mass, momentum and energy are conserved exactly. See "Riemann Solvers and Numerical Methods for Fluid Dynamics", Toro.
//
// The faces move as the domain expands, which is accounted for by solving in the frame of each face.
//
// Vertically, the pressure and density are reconstructed relative to those of the undisturbed atmosphere, whose weight is supported by its
// pressure gradient. Otherwise the slight error in the balance of the two would make still air start to move.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform floatSampler3D U0_sampler;
uniform floatSampler3D U1_sampler;
#ifdef HAS_COLLIDER
uniform sampler3D aperture_sampler;
#endif
uniform float uH;            // size of the (smallest) voxels before this substep
uniform float uHnew;         // and after it
uniform float uStrong;       // how strong is the shock wave, from zero to one?

#if AXIS == 0
    #define E ivec3(1, 0, 0)
    #define TO_AXIS(v) (v)
    #define FROM_AXIS(v) (v)
    #define ALONG(v) (v).x
#elif AXIS == 1
    #define E ivec3(0, 1, 0)
    #define TO_AXIS(v) vec3(v).yzx
    #define FROM_AXIS(v) vec3(v).zxy
    #define ALONG(v) (v).y
#else
    #define E ivec3(0, 0, 1)
    #define TO_AXIS(v) vec3(v).zxy
    #define FROM_AXIS(v) vec3(v).yzx
    #define ALONG(v) (v).z
#endif

const vec4 MIRROR = vec4(1.0, -1.0, 1.0, 1.0);

#if AXIS == 1
vec3 air;  // (temperature, pressure, lapse rate) of the undisturbed air at the center of the current voxel

// Density and pressure of the undisturbed air, at the given height above the center of the current voxel. This is accurate to third order, so that
// both neighbors of a face agree on the values there.
vec2 background(in float z)
{
    float a = -uGravity*z/(GAS_CONSTANT*air.x);
    float b = -air.z*z/air.x;
    float pressure = air.y*(1.0 + a*(1.0 + 0.5*(a - b)*(1.0 + (a - 2.0*b)/3.0)));
    return vec2(pressure/(GAS_CONSTANT*air.x*(1.0 + b)), pressure);
}
#else
vec2 background(in float z) { return vec2(0.0); }
#endif

// Distance to a point k voxels further along the axis than the center of voxel X
float ahead(in ivec3 X, in float k)
{
    vec3 x = vec3(X) + 0.5;
    return uH*ALONG(trueScale(x + k*vec3(E)) - trueScale(x));
}

#ifdef AMBIENT_INFLOW
// Passive scalars of the undisturbed gas beyond the sides of the domain
vec3 outsideScalars(in ivec3 X)
{
    vec3 v = vec3(0.0);
    vec4 T = vec4(0.0);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
    vec3 L = uL*uH/uDL;
    initial_conditions(GRID_CENTER*L + uH*trueScale(vec3(X) + 0.5), L, uH, v, T, medium, mediumAlbedo);
    return T.gba;
}
#endif

// State of voxel X + k E, with the velocity component along the axis first, and the density and pressure
// relative to the background. Returns whether it is solid.
bool fetchState(in ivec3 X, in int k, out vec4 a, out vec4 b)
{
    int n = ALONG(uN);
    int i = ALONG(X) + k;
    bool mirrored = false;
    bool outside = false;
    if (i < 0)  { if (ALONG(uOpenLo) == 1) { i = 0;     outside = true; } else { i = -1 - i;        mirrored = true; } }
    if (i >= n) { if (ALONG(uOpenHi) == 1) { i = n - 1; outside = true; } else { i = 2*n - 1 - i;   mirrored = true; } }
    ivec3 Y = X + (i - ALONG(X))*E;
    toPrimitive(fetchFloat(U0_sampler, Y), fetchFloat(U1_sampler, Y), a, b);
    a.yzw = TO_AXIS(a.yzw);
#ifdef AMBIENT_INFLOW
    if (outside) b.yzw = outsideScalars(X + k*E);
#endif
#if AXIS == 1
    vec2 B = background(ahead(X, float(i - ALONG(X))));
    a.x -= B.x;
    b.x -= B.y;
#endif
    if (mirrored) a *= MIRROR;
#ifdef HAS_COLLIDER
    return textureLod(aperture_sampler, (vec3(Y) + 0.5)/vec3(uN), 0.0).w < 0.5; // (which is stored at the resolution of the main solver)
#else
    return false;
#endif
}

// Slope limiter (van Leer)
vec4 limitedSlope(in vec4 left, in vec4 right)
{
    vec4 product = left*right;
    return mix(vec4(0.0), 2.0*product/(left + right + vec4(equal(left + right, vec4(0.0)))), greaterThan(product, vec4(0.0)));
}

// Reconstruct the state at the faces of a voxel (which is k voxels from the current one) half way through the substep
void reconstruct(in ivec3 X, in float k, in vec4 aL, in vec4 a, in vec4 aR, in vec4 bL, in vec4 b, in vec4 bR, in float c,
                 out vec4 aMinus, out vec4 aPlus, out vec4 bMinus, out vec4 bPlus)
{
    vec2 B = background(ahead(X, k));
    vec2 BMinus = background(ahead(X, k - 0.5));
    vec2 BPlus = background(ahead(X, k + 0.5));
    vec2 dB = BPlus - BMinus;
    vec4 da = limitedSlope(a - aL, aR - a);
    vec4 db = limitedSlope(b - bL, bR - b);
    float u = a.y;
    float rho = a.x + B.x;
    vec4 at = vec4(u*(da.x + dB.x) + rho*da.y, u*da.y + db.x/rho, u*da.z, u*da.w);
    vec4 bt = vec4(u*(db.x + dB.y) + GAMMA*(b.x + B.y)*da.y, u*db.yzw);
    vec4 am = a - 0.5*c*at;
    vec4 bm = b - 0.5*c*bt;
    aMinus = am - 0.5*da; aPlus = am + 0.5*da;
    bMinus = bm - 0.5*db; bPlus = bm + 0.5*db;
    if (min(min(aMinus.x + BMinus.x, aPlus.x + BPlus.x), min(bMinus.x + BMinus.y, bPlus.x + BPlus.y)) <= 0.0) { aMinus = a; aPlus = a; bMinus = b; bPlus = b; }
    aMinus.x += BMinus.x; aPlus.x += BPlus.x;
    bMinus.x += BMinus.y; bPlus.x += BPlus.y;
}

// Flux through a face moving at speed w, where the pressure of the undisturbed air is p0
void flux(in vec4 aL, in vec4 bL, in vec4 aR, in vec4 bR, in float w, in float p0, out vec4 F0, out vec4 F1)
{
    aL.y -= w;
    aR.y -= w;
    float rL = aL.x, rR = aR.x, uL_ = aL.y, uR_ = aR.y, pL = bL.x, pR = bR.x;
    float cL = sqrt(GAMMA*pL/rL);
    float cR = sqrt(GAMMA*pR/rR);

    // Estimate the speeds of the outermost waves, and of the contact between the two gases
    float pm = max(0.0, 0.5*(pL + pR) - 0.125*(uR_ - uL_)*(rL + rR)*(cL + cR));
    float k = (GAMMA + 1.0)/(2.0*GAMMA);
    float SL = uL_ - cL*((pm > pL) ? sqrt(1.0 + k*(pm/pL - 1.0)) : 1.0);
    float SR = uR_ + cR*((pm > pR) ? sqrt(1.0 + k*(pm/pR - 1.0)) : 1.0);
    float SM = (pR - pL + rL*uL_*(SL - uL_) - rR*uR_*(SR - uR_))/(rL*(SL - uL_) - rR*(SR - uR_));

    vec4 UL0, UL1, UR0, UR1;
    toConserved(aL, bL, UL0, UL1);
    toConserved(aR, bR, UR0, UR1);
    vec4 FL0 = uL_*UL0 + vec4(0.0, pL, 0.0, 0.0);
    vec4 FL1 = uL_*UL1 + vec4(uL_*pL, 0.0, 0.0, 0.0);
    vec4 FR0 = uR_*UR0 + vec4(0.0, pR, 0.0, 0.0);
    vec4 FR1 = uR_*UR1 + vec4(uR_*pR, 0.0, 0.0, 0.0);
    if      (SL >= 0.0) { F0 = FL0; F1 = FL1; }
    else if (SR <= 0.0) { F0 = FR0; F1 = FR1; }
    else
    {
        float kL = rL*(SL - uL_)/(SL - SM);
        float kR = rR*(SR - uR_)/(SR - SM);
        vec4 SL0 = kL*vec4(1.0, SM, aL.zw);
        vec4 SL1 = kL*vec4(UL1.x/rL + (SM - uL_)*(SM + pL/(rL*(SL - uL_))), bL.yzw);
        vec4 SR0 = kR*vec4(1.0, SM, aR.zw);
        vec4 SR1 = kR*vec4(UR1.x/rR + (SM - uR_)*(SM + pR/(rR*(SR - uR_))), bR.yzw);

        // Reducing the dissipation of sound where there is little flow through the face prevents strong shocks which are aligned
        // with the grid from growing spurious bumps: "A shock-stable modification of the HLLC Riemann
        // solver with reduced numerical dissipation", Fleischmann, Adami & Adams (2020)
        // (But neighboring voxels start to oscillate without it. So only do this while it is needed)
        float mach = max(abs(uL_)/cL, abs(uR_)/cR);
        float f = mix(1.0, max(0.25, sin(min(1.0, mach/0.1)*1.5707963)), uStrong);

        // A little mixing across the boundary between hot and cold gas keeps its instabilities resolved by the grid
        float mixing = max(abs(SM), 0.06*min(cL, cR));
        F0 = 0.5*(FL0 + FR0 + f*SL*(SL0 - UL0) + mixing*(SL0 - SR0) + f*SR*(SR0 - UR0));
        F1 = 0.5*(FL1 + FR1 + f*SL*(SL1 - UL1) + mixing*(SL1 - SR1) + f*SR*(SR1 - UR1));
    }

    // Back to the frame of the undisturbed air
    F1.x += w*F0.y + 0.5*w*w*F0.x;
    F0.y += w*F0.x - p0;
}

void kernel(in ivec3 X, out vec4 U0_out, out vec4 U1_out)
{
#if AXIS == 1
    float height = uH*trueScale(vec3(X) + 0.5).y;
    air = vec3(airTemperature(height), airPressure(height), (airTemperature(height) > STRATOSPHERE) ? uLapseRate : 0.0);
#endif
    vec4 a[5];
    vec4 b[5];
    bool solid[5];
    solid[0] = fetchState(X, -2, a[0], b[0]);
    solid[1] = fetchState(X, -1, a[1], b[1]);
    solid[2] = fetchState(X,  0, a[2], b[2]);
    solid[3] = fetchState(X,  1, a[3], b[3]);
    solid[4] = fetchState(X,  2, a[4], b[4]);

    // Gas bounces off solid voxels
    if (solid[3]) { a[3] = MIRROR*a[2]; b[3] = b[2]; a[4] = MIRROR*a[1]; b[4] = b[1]; }
    else if (solid[4]) { a[4] = MIRROR*a[3]; b[4] = b[3]; }
    if (solid[1]) { a[1] = MIRROR*a[2]; b[1] = b[2]; a[0] = MIRROR*a[3]; b[0] = b[3]; }
    else if (solid[0]) { a[0] = MIRROR*a[1]; b[0] = b[1]; }

    vec3 x = vec3(X) + 0.5;
    float size = ALONG(voxelSize(x));
    float c = uDt/uH;
    vec4 am1, ap1, bm1, bp1, am2, ap2, bm2, bp2, am3, ap3, bm3, bp3;
    reconstruct(X, -1.0, a[0], a[1], a[2], b[0], b[1], b[2], c/ALONG(voxelSize(x - vec3(E))), am1, ap1, bm1, bp1);
    reconstruct(X,  0.0, a[1], a[2], a[3], b[1], b[2], b[3], c/size, am2, ap2, bm2, bp2);
    reconstruct(X,  1.0, a[2], a[3], a[4], b[2], b[3], b[4], c/ALONG(voxelSize(x + vec3(E))), am3, ap3, bm3, bp3);

    // Speed of the faces, as the domain expands
    float hubble = (uHnew - uH)/uDt;
    vec4 FL0, FL1, FR0, FR1;
    vec2 BL = background(ahead(X, -0.5));
    vec2 BR = background(ahead(X, 0.5));
    flux(ap1, bp1, am2, bm2, hubble*ALONG(trueScale(vec3(X))), BL.y, FL0, FL1);
    flux(ap2, bp2, am3, bm3, hubble*ALONG(trueScale(vec3(X + E))), BR.y, FR0, FR1);

    vec4 U0, U1;
    vec2 B = background(0.0);
    float dt = uDt/size;
    a[2].x += B.x;
    b[2].x += B.y;
    toConserved(a[2], b[2], U0, U1);
    if (!solid[2])
    {
        U0 = (uH*U0 - dt*(FR0 - FL0))/uHnew;
        U1 = (uH*U1 - dt*(FR1 - FL1))/uHnew;

        // (the work done against gravity, apart from that due to buoyancy, see blast-sources.glsl)
        U1.x += dt*0.5*(am2.y + ap2.y)*(BR.y - BL.y)/uHnew;

        // Guard against negative pressure
        float kinetic = 0.5*dot(U0.yzw, U0.yzw)/max(U0.x, 1.0e-4);
        U1.x = max(U1.x, kinetic + 0.02*min(uAirPressure, max(b[2].x, 1.0))/(GAMMA - 1.0));
    }
    U0.yzw = FROM_AXIS(U0.yzw);
    U0_out = U0;
    U1_out = U1;
}
`,

'blast-upsample': `
// The fields found by blast-fields, at the resolution of the main solver. Both grids cover the same domain, so the texture coordinates are the same

uniform sampler3D blast_velocity_sampler;
uniform sampler3D blast_scalars_sampler;

void kernel(in ivec3 X, out vec4 V_out, out vec4 T_out)
{
    const vec2 e = vec2(0.5, 0.0);
    vec3 n = 1.0/vec3(uN);
    vec3 x = vec3(X) + 0.5;
    V_out = textureLod(blast_velocity_sampler, x*n, 0.0);
    V_out.xyz = vec3(textureLod(blast_velocity_sampler, (x - e.xyy)*n, 0.0).x, textureLod(blast_velocity_sampler, (x - e.yxy)*n, 0.0).y, textureLod(blast_velocity_sampler, (x - e.yyx)*n, 0.0).z);
    V_out.xyz *= vec3(greaterThan(X + uOpenLo, ivec3(0))); // no flow through walls
    T_out = textureLod(blast_scalars_sampler, x*n, 0.0);
    V_out = toHalf(V_out);
    T_out = toHalf(T_out);
}
`,

'bricks': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Access to the sparse high resolution grid (see js/bricks.js).
//
// The fine grid has uScale times the resolution of the velocity grid, and is divided into bricks of 16^3 voxels. Only those
// containing something visible are stored, each as a tile of 18^3 texels in a "pool" texture. The extra layer of
// voxels all round duplicates the edges of the neighboring bricks, so that trilinear filtering works within each tile.
//
// Where the detail matters less, one tile holds a block of 2^3 bricks instead, at half the resolution. This is called level 1, and the finest is level 0.
//
// The table has one entry for each brick, which gives the position of the tile containing it in the pool, and in the last channel its level plus one
// (or zero if the brick is not stored). Anywhere else, lookups fall back to the coarse version of the field.
//
// Looking something up in another tile takes much longer than in the same one, because it is usually far away in memory. So kernels which update
// the tiles avoid it where they can: they use the extra voxels if possible, and only update the others (see sim-aprons.glsl).
//////////////////////////////////////////////////////////////////////////////////////////////////////

const int BRICK = 16;
const int TILE = 18;

uniform int uScale;

ivec3 brickTexel; // (in kernels which update bricks: the texel being written,
ivec3 brickIndex; // the brick which that tile holds, counted in units of its size,
int   brickLevel; // and its level)

// Size of the voxels of that tile, relative to those of the coarse grid
float brickVoxel() { return float(1 << brickLevel)/float(uScale); }

uvec4 findBrick(in usampler3D table, in ivec3 brick)
{
    return texelFetch(table, clamp(brick, ivec3(0), textureSize(table, 0) - 1), 0);
}

// The brick which contains a point, given in units of the finest voxels
ivec3 brickAt(in vec3 X) { return min(ivec3(X)/BRICK, uN*uScale/BRICK - 1); }

// Position of a point in the pool, in texels, given the brick which contains it and the entry for that in the table
vec3 inPool(in uvec4 tile, in ivec3 brick, in vec3 X)
{
    int level = int(tile.a) - 1;
    return vec3(ivec3(tile.xyz)*TILE + 1 - (brick >> level)*BRICK) + X/float(1 << level);
}

// Interpolated value at any point, given in units of coarse voxels
vec4 sampleBricks(in sampler3D pool, in usampler3D table, in sampler3D coarse, in vec3 x)
{
    vec3 X = clamp(x, vec3(0.0), vec3(uN))*float(uScale);
    ivec3 brick = brickAt(X);
    uvec4 tile = findBrick(table, brick);
    if (tile.a == 0u) return textureLod(coarse, x/vec3(uN), 0.0);
    return textureLod(pool, inPool(tile, brick, X)/vec3(textureSize(pool, 0)), 0.0);
}

// The same, in kernels which update bricks, for points which are likely to be in the same brick or right next to it
vec4 sampleNearby(in sampler3D pool, in usampler3D table, in sampler3D coarse, in vec3 x)
{
    uvec4 tile = findBrick(table, brickIndex << brickLevel);
    if (int(tile.a) == brickLevel + 1)
    {
        vec3 local = clamp(x, vec3(0.0), vec3(uN))/brickVoxel() + 1.0 - vec3(brickIndex*BRICK);
        if (all(greaterThanEqual(local, vec3(0.5))) && all(lessThanEqual(local, vec3(TILE) - 0.5)))
            return textureLod(pool, (vec3(ivec3(tile.xyz)*TILE) + local)/vec3(textureSize(pool, 0)), 0.0);
    }
    return sampleBricks(pool, table, coarse, x);
}

// The value at the center of one of the voxels of that brick, given its position in the grid
vec4 fetchNearby(in sampler3D pool, in usampler3D table, in sampler3D coarse, in ivec3 X)
{
    uvec4 tile = findBrick(table, brickIndex << brickLevel);
    if (int(tile.a) == brickLevel + 1) return texelFetch(pool, ivec3(tile.xyz)*TILE + 1 - brickIndex*BRICK + X, 0);
    return sampleBricks(pool, table, coarse, (vec3(X) + 0.5)*brickVoxel());
}
`,

'export-even': `
// What is saved in scenes where the size of the voxels varies (see grid.glsl), but which has to consist of voxels of the same size: either the velocity, or the
// optical depth per meter and the temperature (in the same form as it is stored in the textures)

uniform float uEvenVoxel; // size of the voxels to save
uniform sampler3D V_sampler;

void kernel(in ivec3 X, out vec4 fields_out)
{
    vec3 x = inVoxels(((vec3(X) + 0.5)*uEvenVoxel - GRID_CENTER*uL)/uDL);
    fields_out = vec4(0.0);
    if (any(lessThan(x, vec3(0.0))) || any(greaterThan(x, vec3(uN)))) return;
#ifdef EXPORT_VELOCITY
    fields_out = vec4(sampleVelocity(V_sampler, x), 0.0);
#else
    vec3 extinction, scattering, emission;
    evaluateMedium(x/vec3(uN), extinction, scattering, emission);
    fields_out = vec4(dot(extinction, vec3(1.0/3.0)), fineFields(x/vec3(uN)).x, 0.0, 0.0);
#endif
}
`,

'export-fields': `
// The stored fields, at the finest level of the sparse grid

uniform sampler3D pool_sampler;
uniform usampler3D table_sampler;
uniform sampler3D T_sampler;

void kernel(in ivec3 X, out vec4 fields_out)
{
    fields_out = sampleBricks(pool_sampler, table_sampler, T_sampler, (vec3(X) + 0.5)/float(uScale));
}
`,

'export-medium': `
// The optical properties of the gas in each voxel, in the form in which they are usually stored in files

void kernel(in ivec3 X, out vec4 medium_out)
{
    vec3 extinction, scattering, emission;
    evaluateMedium((vec3(X) + 0.5)/vec3(uN*uExportScale), extinction, scattering, emission);
    float density = dot(extinction, vec3(1.0/3.0));
    medium_out = vec4(density, scattering/max(extinction, vec3(1.0e-9)));
}
`,

'export-velocity': `
// Velocity at the center of each voxel

uniform sampler3D V_sampler;

void kernel(in ivec3 X, out vec4 V_out)
{
    V_out = vec4(sampleVelocity(V_sampler, vec3(X) + 0.5), 0.0);
}
`,

'flow-advect': `
// First stage of advection of the refined flow: look up the detail where the flow came from (see sim-advect-velocity.glsl)

uniform sampler3D flow_sampler;         // the detail which is to be advected, at the start of the step,
uniform usampler3D flow_table_sampler;  // and where to find it
uniform sampler3D back_sampler;         // backward displacements (in the new tiles)

void kernel(in ivec3 X, out vec4 flow_out)
{
    findTile(X);
    flow_out = vec4(0.0);
    for (int axis=ZERO; axis<3; ++axis)
    {
        vec3 face = vec3(X) + 0.5 - 0.5*axisVector(axis);
        flow_out[axis] = sampleDetail(flow_sampler, flow_table_sampler, 0.5*face + sampleOwn(back_sampler, face), axis);
    }
    flow_out = toHalf(flow_out);
}
`,

'flow-common': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Access to the refined flow (see js/flow.js).
//
// Near the surface of the smoke, the flow is solved for at twice the resolution. This is done in blocks of 8^3 voxels of the coarse grid, i.e. 16^3 fine ones. Each
// is stored as a tile of 18^3 texels in a pool, in the same way as the smoke (see bricks.glsl). What is stored there is the difference between the
// velocity and that of the coarse grid (interpolated), on the lower faces of the fine voxels. So it is zero everywhere else.
//
// Positions are given in voxels of the coarse grid, as usual, unless they are called X, which are in fine voxels.
//////////////////////////////////////////////////////////////////////////////////////////////////////

const int FLOW_BRICK = 16;
const int FLOW_TILE = 18;

// Is the flow refined at this point? If so, where is that in the pool, in texels?
bool findFlow(in usampler3D table, in vec3 x, out vec3 p)
{
    vec3 X = 2.0*clamp(x, vec3(0.0), vec3(uN));
    ivec3 brick = min(ivec3(X)/FLOW_BRICK, (2*uN - 1)/FLOW_BRICK);
    uvec4 tile = texelFetch(table, brick, 0);
    p = vec3(ivec3(tile.xyz)*FLOW_TILE + 1 - brick*FLOW_BRICK) + X;
    return tile.a != 0u;
}

vec3 axisVector(in int axis) { return vec3(axis == 0, axis == 1, axis == 2); }

// The difference between the velocity at some point and that of the coarse grid
vec3 sampleDetail(in sampler3D pool, in usampler3D table, in vec3 x)
{
    vec3 p;
    if (!findFlow(table, x, p)) return vec3(0.0);
    vec3 texel = 1.0/vec3(textureSize(pool, 0));
    return vec3(textureLod(pool, (p + vec3(0.5, 0.0, 0.0))*texel, 0.0).x,
                textureLod(pool, (p + vec3(0.0, 0.5, 0.0))*texel, 0.0).y,
                textureLod(pool, (p + vec3(0.0, 0.0, 0.5))*texel, 0.0).z);
}

// Just one of its components
float sampleDetail(in sampler3D pool, in usampler3D table, in vec3 x, in int axis)
{
    vec3 p;
    if (!findFlow(table, x, p)) return 0.0;
    return textureLod(pool, (p + 0.5*axisVector(axis))/vec3(textureSize(pool, 0)), 0.0)[axis];
}

// The same component of a velocity on the coarse grid
float sampleComponent(in sampler3D V, in vec3 x, in int axis)
{
    return textureLod(V, (x + 0.5*axisVector(axis))/vec3(uN), 0.0)[axis];
}
`,

'flow-correct': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Second stage of advection of the refined flow (MacCormack, see sim-correct-velocity.glsl), then add the forces. The result is the whole velocity, rather than
// just the detail.
//
// The forces are those on the coarse grid, apart from what is due to differences in density which that can't resolve. This is the buoyancy of each fine voxel relative to its
// surroundings, i.e. to the gas in the coarse voxels there. (Its buoyancy relative to the undisturbed air would be far too much, since inside a fireball nearly all of that is balanced
// by the pressure, which also accelerates light gas more than heavy gas).
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D flow_sampler;         // the detail which is to be advected, at the start of the step,
uniform usampler3D flow_table_sampler;  // and where to find it
uniform sampler3D flow1_sampler;        // the result of the first stage (in the new tiles)
uniform usampler3D flow1_table_sampler;
uniform sampler3D forward_sampler;      // forward displacements (also in the new tiles)
uniform sampler3D V_sampler;            // on the coarse grid: the velocity to be advected at the start of the step (see sim-project.glsl),
uniform sampler3D V2_sampler;           // the same after advection, with the forces,
uniform sampler3D V1_sampler;           // and after injecting more gas
uniform sampler3D impulse_sampler;
uniform float uMomentumKept;

float advected(in vec3 face, in int axis)
{
    vec3 x = 0.5*face;
    vec3 p = x + sampleOwn(back_sampler, face);
    if (fromOutside(p, axis) > 0.0) return sampleComponent(V2_sampler, x, axis) - sampleComponent(impulse_sampler, x, axis);

    float w1 = fetchOwn(flow1_sampler, ivec3(0))[axis];
    vec3 q;
    if (findFlow(flow_table_sampler, p, q))
    {
        float w0  = sampleDetail(flow_sampler, flow_table_sampler, x, axis);
        float w0r = sampleDetail(flow1_sampler, flow1_table_sampler, x + sampleOwn(forward_sampler, face), axis);
        ivec3 a = ivec3(floor(q + 0.5*axisVector(axis) - 0.5));
        float lo = 1.0e10, hi = -1.0e10;
        for (int n=ZERO; n<8; ++n)
        {
            float w = texelFetch(flow_sampler, a + ivec3(n & 1, (n >> 1) & 1, n >> 2), 0)[axis];
            lo = min(lo, w);
            hi = max(hi, w);
        }
        w1 = clamp(w1 + 0.5*(w0 - w0r), lo, hi);
    }
    return uMomentumKept*(sampleComponent(V_sampler, p, axis) + w1);
}

float gasBuoyancy(in vec3 x, in vec4 q)
{
    vec3 wsP = worldPosition(x);
    return externalForces(wsP, uTime, uL, uDL, vec3(0.0), 0.0, unpackFields(q, wsP.y), vec3(0.0)).y;
}

void kernel(in ivec3 X, out vec4 flow_out)
{
    findTile(X);
    flow_out = vec4(0.0);
    for (int axis=ZERO; axis<3; ++axis)
    {
        vec3 face = vec3(X) + 0.5 - 0.5*axisVector(axis);
        vec3 x = 0.5*face;
        flow_out[axis] = advected(face, axis) + sampleComponent(impulse_sampler, x, axis) + sampleComponent(V1_sampler, x, axis) - sampleComponent(V2_sampler, x, axis);
    }
    vec3 x = 0.5*(vec3(X) + vec3(0.5, 0.0, 0.5));
    vec4 fine = smokeAt(x), coarse = textureLod(T2_sampler, x/vec3(uN), 0.0);
    flow_out.y += uDt*(gasBuoyancy(x, fine) - gasBuoyancy(x, coarse)*gasDensity(x, coarse)/gasDensity(x, fine));
    flow_out = toHalf(flow_out);
}
`,

'flow-detail': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Subtract the velocity of the coarse grid again. Since that is now the average of the refined flow, what is left has some divergence, but only at the scale of the
// fine voxels. Anything larger is dealt with by the pressure on the coarse grid.
//
// The last channel is the specific volume (i.e. one over the density) at the center of the voxel, or zero if it is solid.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D flow_sampler;         // the result of flow-correct.glsl
uniform sampler3D V_sampler;            // that of flow-restrict.glsl

void kernel(in ivec3 X, out vec4 flow_out)
{
    findTile(X);
    vec4 velocity = fetchOwn(flow_sampler, ivec3(0));
    flow_out = vec4(0.0);
    for (int axis=ZERO; axis<3; ++axis) flow_out[axis] = velocity[axis] - sampleComponent(V_sampler, 0.5*(vec3(X) + 0.5 - 0.5*axisVector(axis)), axis);

    vec3 x = 0.5*(vec3(X) + 0.5);
    vec3 wsP = worldPosition(x);
    bool solid = any(lessThan(x, -1.0e3*vec3(uOpenLo))) || any(greaterThan(x, vec3(uN) + 1.0e3*vec3(uOpenHi))); // (beyond the walls of the domain)
    solid = solid || collisionSDF(wsP, uTime, uL, 0.5*uDL) < 0.0;
#ifdef HAS_STRUCTURE
    solid = solid || wsP.y < groundLevel(wsP.xz - 0.5*uL.xz);
#endif
    flow_out.w = solid ? 0.0 : 1.0/gasDensity(x, smokeAt(x));
    flow_out = toHalf(flow_out);
}
`,

'flow-gas': `
// What is in each voxel of the refined flow? This looks it up in the smoke, which has not been updated yet at this point. So first find out where it comes from

uniform sampler3D back_sampler;     // backward displacements (in the same tiles)
uniform sampler3D T_sampler;        // the smoke at the start of the step
uniform sampler3D pool_sampler;
uniform usampler3D table_sampler;
uniform sampler3D T2_sampler;       // the smoke on the coarse grid after advection

vec4 smokeAt(in vec3 x) { return sampleBricks(pool_sampler, table_sampler, T_sampler, x + sampleOwn(back_sampler, 2.0*x)); }

// Relative to that of the undisturbed air
float gasDensity(in vec3 x, in vec4 q)
{
#ifdef HAS_DENSITY
    vec3 wsP = worldPosition(x);
    return max(1.0e-2, fluidDensity(wsP, uTime, uL, uDL, unpackFields(q, wsP.y), vec3(0.0)));
#else
    return 1.0;
#endif
}
`,

'flow-pressure': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Remove the remaining divergence of the refined flow. That is a local problem, since the coarse grid has dealt with everything larger than its voxels. So a few sweeps of
// Jacobi iteration are enough. Where there is no refined flow next to a tile, there is no pressure.
//
// The channels are the pressure, the divergence, and the specific volume (see flow-detail.glsl). This is compiled twice: the first sweep also calculates the divergence.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D flow_sampler;         // the result of flow-detail.glsl, or of the last sweep
uniform usampler3D flow_table_sampler;
uniform float uOmega;

// The value in the next voxel along, in the same tile or another one
vec3 fetchNext(in ivec3 X, in ivec3 offset, in float volume)
{
    ivec3 local = flowLocal + offset;
    if (all(greaterThan(local, ivec3(0))) && all(lessThan(local, ivec3(FLOW_TILE - 1)))) return texelFetch(flow_sampler, flowOrigin + local, 0).xyz;
    ivec3 Y = X + offset;
    if (any(lessThan(Y, ivec3(0))) || any(greaterThanEqual(Y, 2*uN))) return vec3(0.0);
    ivec3 brick = Y/FLOW_BRICK;
    uvec4 tile = texelFetch(flow_table_sampler, brick, 0);
    if (tile.a == 0u) return vec3(0.0, 0.0, volume);
    return texelFetch(flow_sampler, ivec3(tile.xyz)*FLOW_TILE + 1 - brick*FLOW_BRICK + Y, 0).xyz;
}

// Conductance of the face between two voxels, for gas of the given specific volumes
float conductance(in float a, in float b) { return 2.0*a*b/max(1.0e-6, a + b); }

void kernel(in ivec3 X, out vec4 pressure_out)
{
    findTile(X);
    vec3 size = voxelSize(0.5*(vec3(X) + 0.5));
    vec3 area = size.yzx*size.zxy;
#ifdef FIRST_SWEEP
    vec4 here = fetchOwn(flow_sampler, ivec3(0));
    float volume = here.w;
#else
    vec3 here = fetchNext(X, ivec3(0), 0.0);
    float volume = here.z;
#endif
    float divergence = 0.0, diagonal = 0.0, sum = 0.0;
    for (int axis=ZERO; axis<3; ++axis)
    {
        ivec3 e = ivec3(axis == 0, axis == 1, axis == 2);
#ifdef FIRST_SWEEP
        vec4 next = fetchOwn(flow_sampler, e);
        float lower = conductance(volume, fetchOwn(flow_sampler, -e).w), upper = conductance(volume, next.w);
        divergence += area[axis]*((upper > 0.0 ? next[axis] : 0.0) - (lower > 0.0 ? here[axis] : 0.0));
#else
        vec3 before = fetchNext(X, -e, volume), after = fetchNext(X, e, volume);
        float lower = conductance(volume, before.z), upper = conductance(volume, after.z);
        sum += area[axis]/size[axis]*(lower*before.x + upper*after.x);
#endif
        diagonal += area[axis]/size[axis]*(lower + upper);
    }
    pressure_out = vec4(0.0, 0.0, volume, 0.0);
    if (diagonal <= 0.0) return;
#ifdef FIRST_SWEEP
    pressure_out.xy = vec2(-uOmega*divergence/diagonal, divergence);
#else
    pressure_out.xy = vec2(mix(here.x, (sum - here.y)/diagonal, uOmega), here.y);
#endif
    pressure_out = toHalf(pressure_out);
}
`,

'flow-project': `
// Finally, subtract the gradient of that pressure

uniform sampler3D flow_sampler;         // the result of flow-detail.glsl
uniform sampler3D pressure_sampler;     // the result of flow-pressure.glsl
uniform usampler3D flow_table_sampler;

// The pressure in any voxel
float fetchPressure(in ivec3 X)
{
    ivec3 Y = clamp(X, ivec3(0), 2*uN - 1);
    ivec3 brick = Y/FLOW_BRICK;
    uvec4 tile = texelFetch(flow_table_sampler, brick, 0);
    return (tile.a == 0u) ? 0.0 : texelFetch(pressure_sampler, ivec3(tile.xyz)*FLOW_TILE + 1 - brick*FLOW_BRICK + Y, 0).x;
}

// The detail fades out towards the sides of a tile, unless there is another one next to it
float fade()
{
    float result = 1.0;
    for (int axis=ZERO; axis<3; ++axis)
    {
        float inside = float(min(flowLocal[axis], FLOW_TILE - 1 - flowLocal[axis]));
        if (inside > 4.0) continue;
        ivec3 brick = brickIndex + (2*flowLocal[axis] < FLOW_TILE ? -1 : 1)*ivec3(axis == 0, axis == 1, axis == 2);
        if (any(lessThan(brick, ivec3(0))) || any(greaterThanEqual(brick, textureSize(flow_table_sampler, 0)))) continue;
        if (texelFetch(flow_table_sampler, brick, 0).a == 0u) result *= inside/4.0;
    }
    return result;
}

void kernel(in ivec3 X, out vec4 flow_out)
{
    findTile(X);
    vec4 detail = fetchOwn(flow_sampler, ivec3(0));
    vec3 size = voxelSize(0.5*(vec3(X) + 0.5));
    float here = fetchPressure(X);
    flow_out = vec4(0.0);
    for (int axis=ZERO; axis<3; ++axis)
    {
        ivec3 e = ivec3(axis == 0, axis == 1, axis == 2);
        float lower = fetchOwn(flow_sampler, -e).w;
        if (detail.w <= 0.0 || lower <= 0.0) continue; // (there is no flow through solid surfaces)
        flow_out[axis] = detail[axis] - 2.0*detail.w*lower/(detail.w + lower)*(here - fetchPressure(X - e))/size[axis];
    }
    flow_out = toHalf(fade()*flow_out);
}
`,

'flow-restrict': `
// Where the flow is refined, replace the velocity on the coarse grid by the average over the four fine faces which make up each of its faces

uniform sampler3D V_sampler;
uniform sampler3D flow_sampler;
uniform usampler3D flow_table_sampler;

void kernel(in ivec3 X, out vec4 V_out)
{
    V_out = texelFetch(V_sampler, X, 0);
    ivec3 block = X/(FLOW_BRICK/2);
    uvec4 own = texelFetch(flow_table_sampler, block, 0);
    for (int axis=ZERO; axis<3; ++axis)
    {
        ivec3 brick = block;
        uvec4 tile = own;
        if (tile.a == 0u && X[axis] == brick[axis]*(FLOW_BRICK/2) && X[axis] > 0)
        {
            // (this could be the upper side of the next block)
            brick -= ivec3(axis == 0, axis == 1, axis == 2);
            tile = texelFetch(flow_table_sampler, brick, 0);
        }
        if (tile.a == 0u) continue;
        vec3 p = vec3(ivec3(tile.xyz)*FLOW_TILE + 1 - brick*FLOW_BRICK + 2*X) + 1.0 - 0.5*axisVector(axis);
        V_out[axis] = textureLod(flow_sampler, p/vec3(textureSize(flow_sampler, 0)), 0.0)[axis];
    }
    V_out = toHalf(V_out);
}
`,

'flow-smoke': `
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
`,

'flow-tile': `
// For the kernels which update the tiles of the refined flow

ivec3 flowOrigin;  // the lowest corner of the tile being written, in texels of the pool
ivec3 flowLocal;   // and the position of the voxel within it (from 0 to 17, of which the first and last belong to the neighbors)

void findTile(in ivec3 X)
{
    flowLocal = X - brickIndex*FLOW_BRICK + 1;
    flowOrigin = brickTexel - flowLocal;
}

// Interpolate a field which is stored at the centers of the voxels, in the same tile
vec3 sampleOwn(in sampler3D pool, in vec3 X)
{
    vec3 local = clamp(X - vec3(brickIndex*FLOW_BRICK) + 1.0, 0.5, float(FLOW_TILE) - 0.5);
    return textureLod(pool, (vec3(flowOrigin) + local)/vec3(textureSize(pool, 0)), 0.0).xyz;
}

vec4 fetchOwn(in sampler3D pool, in ivec3 offset) { return texelFetch(pool, flowOrigin + clamp(flowLocal + offset, ivec3(0), ivec3(FLOW_TILE - 1)), 0); }
`,

'grid': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Where the voxels are.
//
// In most scenes, nearly everything worth seeing happens in the middle of the domain. So the voxels can be smaller there than they are further out. The size
// of a voxel along each axis only depends on its position along that axis. So as far as most of the program is concerned, this is still a regular
// grid, and anything which just moves values around in it can ignore the difference. Positions are given in two ways:
//
//   - in voxels, from 0 to uN (or as texture coordinates, from 0 to 1, which only differ by a factor of uN)
//   - or true to scale, in units of the smallest voxels (uDL), relative to the center of the floor
//
// Going outwards from there, the voxels all have the same size up to a certain point (uCore, as a fraction of the way to the sides, in voxels). After that they
// get steadily larger.
//////////////////////////////////////////////////////////////////////////////////////////////////////

const vec3 GRID_CENTER = vec3(0.5, 0.0, 0.5); // the center of the floor, in texture coordinates,
const vec3 GRID_REACH  = vec3(0.5, 1.0, 0.5); // and the distance from there to the sides

#ifdef STRETCHED
uniform vec3 uCore;
uniform vec3 uGrowth;  // how quickly the size increases

// From a position in voxels to one which is true to scale
vec3 trueScale(in vec3 x)
{
    vec3 reach = GRID_REACH*vec3(uN);
    vec3 s = (x - GRID_CENTER*vec3(uN))/reach;
    vec3 t = max(abs(s) - uCore, 0.0);
    return reach*(s + sign(s)*uGrowth*t*t);
}

// The opposite
vec3 inVoxels(in vec3 p)
{
    vec3 reach = GRID_REACH*vec3(uN);
    vec3 s = p/reach;
    vec3 t = max(abs(s) - uCore, 0.0);
    return GRID_CENTER*vec3(uN) + reach*sign(s)*(min(abs(s), uCore) + 2.0*t/(1.0 + sqrt(1.0 + 4.0*uGrowth*t)));
}

// Size of the voxels at some position (in voxels) along each axis, relative to the smallest
vec3 voxelSize(in vec3 x)
{
    return 1.0 + 2.0*uGrowth*max(abs((x - GRID_CENTER*vec3(uN))/(GRID_REACH*vec3(uN))) - uCore, 0.0);
}
#else
vec3 trueScale(in vec3 x) { return x - GRID_CENTER*vec3(uN); }
vec3 inVoxels(in vec3 p)  { return p + GRID_CENTER*vec3(uN); }
vec3 voxelSize(in vec3 x) { return vec3(1.0); }
#endif

// Position relative to the lower corner of the domain, in meters
vec3 worldPosition(in vec3 x) { return GRID_CENTER*uL + uDL*trueScale(x); }

float heightAt(in float y) { return uDL*trueScale(vec3(0.0, y, 0.0)).y; }
`,

'ground': `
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
`,

'mg-coarsen': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Coefficients of the next coarser level.
//
// These are like the conductances of a network of resistors between the centers of the voxels. Each coarse face consists of up to four fine ones, so there are that many
// wires in parallel. Each leads from the center of one coarse voxel to that of the next, through whatever resistance there is along the way.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D C_sampler;  // coefficients of the finer level
uniform sampler2D map_sampler; // which voxels are combined (see Multigrid.combine)

float conductance(in ivec3 F, in ivec3 along, in vec4 before, in vec4 after)
{
    vec3 direction = vec3(along);
    float face = dot(texelFetch(C_sampler, F, 0).xyz, direction);
    if (face <= 0.0) return 0.0;
    float resistance = 1.0/face;

    // A wire can't be cut, or blocked almost entirely, by what is inside of one of the coarse voxels, since gas can flow around that. Otherwise the coarse grid would believe that
    // parts of it are hardly connected to the rest, and the corrections there would be far too large
    float least = 0.1*face;
    if (before.y > 1.5) resistance += before.w/max(least, dot(texelFetch(C_sampler, F - along, 0).xyz, direction));
    if (after.y > 1.5) resistance += after.z/max(least, dot(texelFetch(C_sampler, F + along, 0).xyz, direction));
    return 1.0/resistance;
}

void kernel(in ivec3 X, out vec4 C_out)
{
    vec4 x = texelFetch(map_sampler, ivec2(X.x, 0), 0), xb = texelFetch(map_sampler, ivec2(max(X.x - 1, 0), 0), 0);
    vec4 y = texelFetch(map_sampler, ivec2(X.y, 1), 0), yb = texelFetch(map_sampler, ivec2(max(X.y - 1, 0), 1), 0);
    vec4 z = texelFetch(map_sampler, ivec2(X.z, 2), 0), zb = texelFetch(map_sampler, ivec2(max(X.z - 1, 0), 2), 0);
    ivec3 F = ivec3(x.x, y.x, z.x);
    ivec3 count = ivec3(x.y, y.y, z.y);
    vec3 sum = vec3(0.0);
    for (int b=0; b<2; ++b)
    for (int a=0; a<2; ++a)
    {
        if (X.x > 0 && a < count.y && b < count.z) sum.x += conductance(F + ivec3(0, a, b), ivec3(1, 0, 0), xb, x);
        if (X.y > 0 && a < count.x && b < count.z) sum.y += conductance(F + ivec3(a, 0, b), ivec3(0, 1, 0), yb, y);
        if (X.z > 0 && a < count.x && b < count.y) sum.z += conductance(F + ivec3(a, b, 0), ivec3(0, 0, 1), zb, z);
    }
    C_out = vec4(0.5*sum, 0.0); // (this and the right hand side are both halved, which keeps the coefficients about the same size on all levels)
}
`,

'mg-common': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Shared by the multigrid kernels, which solve for the pressure p in
//
//      sum over faces f of  C_f (p_neighbor - p)  =  r
//
// where C_f are the coefficients on the voxel faces (see sim-coefficients.glsl), and r is the divergence.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform ivec3 uN;            // resolution of this level
uniform ivec3 uOutsideLo;    // number of layers of voxels on each side which represent the outside, where p = 0
uniform ivec3 uOutsideHi;    // (this is one on the open sides)
uniform float uLeak;         // tiny extra diagonal term, which makes the problem well-posed in a sealed box

bool isOutside(in ivec3 X)
{
    return any(lessThan(X, uOutsideLo)) || any(greaterThanEqual(X, uN - uOutsideHi));
}

// Coefficients coupling voxel X to its six neighbors (or zero on the sides of the domain)
void stencil(in sampler3D C, in ivec3 X, out vec3 lo, out vec3 hi)
{
    const ivec2 e = ivec2(1, 0);
    lo = texelFetch(C, X, 0).xyz*vec3(greaterThan(X, ivec3(0)));
    hi = vec3(0.0);
    if (X.x < uN.x-1) hi.x = texelFetch(C, X + e.xyy, 0).x;
    if (X.y < uN.y-1) hi.y = texelFetch(C, X + e.yxy, 0).y;
    if (X.z < uN.z-1) hi.z = texelFetch(C, X + e.yyx, 0).z;
}

// Sum over faces of C_f p_neighbor
float neighborSum(in floatSampler3D P, in ivec3 X, in vec3 lo, in vec3 hi)
{
    const ivec2 e = ivec2(1, 0);
    float s = 0.0;
    if (X.x > 0)      s += lo.x*fetchFloat(P, X - e.xyy).x;
    if (X.y > 0)      s += lo.y*fetchFloat(P, X - e.yxy).x;
    if (X.z > 0)      s += lo.z*fetchFloat(P, X - e.yyx).x;
    if (X.x < uN.x-1) s += hi.x*fetchFloat(P, X + e.xyy).x;
    if (X.y < uN.y-1) s += hi.y*fetchFloat(P, X + e.yxy).x;
    if (X.z < uN.z-1) s += hi.z*fetchFloat(P, X + e.yyx).x;
    return s;
}
`,

'mg-prolong': `
// Add the (trilinearly interpolated) solution of the next coarser level as a correction to this one

uniform floatSampler3D P_sampler;        // current solution of this level
uniform sampler3D C_sampler;
uniform floatSampler3D coarse_sampler;   // solution of the coarser level
uniform ivec3 uCoarseN;
uniform sampler2D map_sampler;           // where each voxel is relative to the coarser ones (see Multigrid.combine)

void kernel(in ivec3 X, out vec4 P_out)
{
    P_out = vec4(0.0);
    if (isOutside(X)) return;
    vec3 lo, hi;
    stencil(C_sampler, X, lo, hi);
    if (dot(lo + hi, vec3(1.0)) < 1.0e-6) return;

    vec2 x = texelFetch(map_sampler, ivec2(X.x, 3), 0).xy, y = texelFetch(map_sampler, ivec2(X.y, 4), 0).xy, z = texelFetch(map_sampler, ivec2(X.z, 5), 0).xy;
    ivec3 a = ivec3(x.x, y.x, z.x);
    vec3 f = vec3(x.y, y.y, z.y);
    float sum = 0.0;
    for (int n=0; n<8; ++n)
    {
        ivec3 o = ivec3(n & 1, (n >> 1) & 1, (n >> 2) & 1);
        vec3 w = mix(1.0 - f, f, vec3(o));
        sum += w.x*w.y*w.z*fetchFloat(coarse_sampler, min(a + o, uCoarseN - 1)).x;
    }
    P_out = vec4(fetchFloat(P_sampler, X).x + sum);
}
`,

'mg-restrict': `
// Add up the residual error of the voxels of the finer level, to form the right hand side of the next coarser level.
// (Here the mg-common.glsl uniforms describe the finer level).

uniform floatSampler3D P_sampler;
uniform sampler3D C_sampler;
uniform floatSampler3D R_sampler;
uniform sampler2D map_sampler;  // which voxels are combined (see Multigrid.combine)

float residual(in ivec3 X)
{
    if (isOutside(X)) return 0.0;
    vec3 lo, hi;
    stencil(C_sampler, X, lo, hi);
    float diagonal = dot(lo + hi, vec3(1.0));
    if (diagonal < 1.0e-6) return 0.0;
    diagonal += uLeak;
    return fetchFloat(R_sampler, X).x - (neighborSum(P_sampler, X, lo, hi) - diagonal*fetchFloat(P_sampler, X).x);
}

void kernel(in ivec3 X, out vec4 R_out)
{
    vec2 x = texelFetch(map_sampler, ivec2(X.x, 0), 0).xy, y = texelFetch(map_sampler, ivec2(X.y, 1), 0).xy, z = texelFetch(map_sampler, ivec2(X.z, 2), 0).xy;
    ivec3 F = ivec3(x.x, y.x, z.x);
    ivec3 count = ivec3(x.y, y.y, z.y);
    float sum = 0.0;
    for (int k=0; k<count.z; ++k)
    for (int j=0; j<count.y; ++j)
    for (int i=0; i<count.x; ++i)
        sum += residual(F + ivec3(i, j, k));
    R_out = vec4(0.5*sum); // (see mg-coarsen.glsl)
}
`,

'mg-smooth': `
// One relaxation sweep. This is Jacobi iteration, but over a cycle of sweeps the weight uOmega takes the values which
// make the overall error reduction a Chebyshev polynomial, optimal for damping the high frequency errors which
// the coarser levels cannot see. (On a GPU which can't update in place this beats red-black Gauss-Seidel).

uniform floatSampler3D P_sampler;
uniform sampler3D C_sampler;
uniform floatSampler3D R_sampler;
uniform float uOmega;
uniform float uGuess;  // scale applied to the current p (zero means start from scratch)

void kernel(in ivec3 X, out vec4 P_out)
{
    P_out = vec4(0.0);
    if (isOutside(X)) return;
    vec3 lo, hi;
    stencil(C_sampler, X, lo, hi);
    float diagonal = dot(lo + hi, vec3(1.0));
    if (diagonal < 1.0e-6) return; // (completely enclosed by solid)
    diagonal += uLeak;
    float r = fetchFloat(R_sampler, X).x;
    if (uGuess == 0.0)
        P_out = vec4(-uOmega*r/diagonal);
    else
    {
        float p = fetchFloat(P_sampler, X).x;
        float s = neighborSum(P_sampler, X, lo, hi);
        P_out = vec4(mix(uGuess*p, (uGuess*s - r)/diagonal, uOmega));
    }
}
`,

'render-bloom-down': `
// Halve the resolution of an image, with a filter wide enough not to shimmer:
//   "Next Generation Post Processing in Call of Duty: Advanced Warfare", Jimenez (2014)

in vec2 vTexCoord;
layout(location = 0) out vec4 color_out;
uniform sampler2D image_sampler;

void main()
{
    vec2 e = 1.0/vec2(textureSize(image_sampler, 0));
    #define S(x, y) texture(image_sampler, vTexCoord + vec2(x, y)*e)
    vec4 inner = S(-1, -1) + S(1, -1) + S(-1, 1) + S(1, 1);
    vec4 cross = S(0, -2) + S(-2, 0) + S(2, 0) + S(0, 2);
    vec4 corner = S(-2, -2) + S(2, -2) + S(-2, 2) + S(2, 2);
    color_out = 0.125*inner + 0.0625*cross + 0.03125*corner + 0.125*S(0, 0);
}
`,

'render-bloom-up': `
// Blend a level of the bloom pyramid with the (already blended) next coarser one, upsampled with a tent filter

in vec2 vTexCoord;
layout(location = 0) out vec4 color_out;
uniform sampler2D image_sampler;
uniform sampler2D coarse_sampler;
uniform float uSpread;

void main()
{
    vec2 e = 1.0/vec2(textureSize(coarse_sampler, 0));
    #define S(x, y) texture(coarse_sampler, vTexCoord + vec2(x, y)*e)
    vec4 coarse = (4.0*S(0, 0) + 2.0*(S(-1, 0) + S(1, 0) + S(0, -1) + S(0, 1)) + S(-1, -1) + S(1, -1) + S(-1, 1) + S(1, 1))/16.0;
    color_out = mix(texture(image_sampler, vTexCoord), coarse, uSpread);
}
`,

'render-common': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Shared by all the rendering passes: the geometry of the volume, and the environment which lights it.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform vec3  uVolMin;       // world-space bounds of the volume
uniform vec3  uVolMax;
uniform vec3  uL;            // world-space extents of the volume
uniform float uDL;           // size of the (smallest) voxels of the velocity grid
uniform ivec3 uN;            // resolution of the velocity grid
uniform float uTime;

uniform vec3  uSunDir;       // direction towards the sun
uniform vec3  uSunLight;     // irradiance of the sun at the ground (on a surface facing it)
uniform vec3  uSkyColor;     // radiance of the sky, if it is uniform, otherwise a scale factor
uniform bool  uAtmosphere;   // is the sky that of a physical atmosphere?
uniform sampler2D sky_sampler;

uniform bool  uGround;       // is there a ground plane, at the floor of the volume?
uniform vec3  uGroundColor;

const float PI_ = 3.141592653589793;
const float FAINT = 1.0e-5;  // (see render-emission.glsl)

// The light of the fireball is tabulated by direction, on an octahedron which is unfolded so that the lower half is in the middle
const float FIREBALL_RADIUS = 1.7;  // of the part which is taken into account, relative to the root mean square

vec2 directionToMap(in vec3 dir)
{
    dir /= abs(dir.x) + abs(dir.y) + abs(dir.z);
    vec2 f = (dir.y > 0.0) ? (1.0 - abs(dir.zx))*vec2(dir.x < 0.0 ? -1.0 : 1.0, dir.z < 0.0 ? -1.0 : 1.0) : dir.xz;
    return 0.5 + 0.5*f;
}

vec3 mapToDirection(in vec2 uv)
{
    vec2 f = 2.0*uv - 1.0;
    float y = abs(f.x) + abs(f.y) - 1.0;
    if (y > 0.0) f = (1.0 - abs(f.yx))*vec2(f.x < 0.0 ? -1.0 : 1.0, f.y < 0.0 ? -1.0 : 1.0);
    return normalize(vec3(f.x, y, f.y));
}

// The sky is tabulated by azimuth relative to the sun, and elevation (with more resolution near the horizon)
uniform vec3 uSkyGlow; // light of a city at night, scattered by the air above it
vec3 skyRadiance(in vec3 dir)
{
    if (!uAtmosphere) return uSkyColor;
    vec2 a = dir.xz;
    vec2 b = uSunDir.xz;
    float c = clamp(dot(a, b)/max(1.0e-6, length(a)*length(b)), -1.0, 1.0);
    vec2 uv = vec2(acos(c)/PI_, sqrt(asin(clamp(dir.y, 0.0, 1.0))/(0.5*PI_)));
    return uSkyColor*textureLod(sky_sampler, uv, 0.0).rgb + uSkyGlow*(0.25 + 0.75*exp(-6.0*max(0.0, dir.y)));
}

// Distances along a ray at which it enters and leaves a box
bool intersectBox(in vec3 pos, in vec3 dir, in vec3 lo, in vec3 hi, out float t0, out float t1)
{
    vec3 inv = 1.0/(dir + vec3(equal(dir, vec3(0.0)))*1.0e-12);
    vec3 a = (lo - pos)*inv;
    vec3 b = (hi - pos)*inv;
    vec3 tmin = min(a, b);
    vec3 tmax = max(a, b);
    t0 = max(max(tmin.x, tmin.y), tmin.z);
    t1 = min(min(tmax.x, tmax.y), tmax.z);
    return t1 > max(t0, 0.0);
}
`,

'render-copy': `
// Copy an image, enlarging it if necessary
in vec2 vTexCoord;
layout(location = 0) out vec4 color_out;
uniform sampler2D image_sampler;

void main()
{
    color_out = texture(image_sampler, vTexCoord);
}
`,

'render-emission': `
// Tabulate the light given out by the gas on the light grid.
//
// A fireball is mostly hidden by a crust of cooler smoke, which is too thin for this grid to resolve. Averaging the two together, or with the
// hot gas further inside, would make it light up its surroundings far too strongly. So
//   - close to the surface of any dense cloud, look at it from outside at full resolution to find out how bright it really is,
//   - and leave out whatever is hidden deep inside. The last channel contains the optical depth per voxel of the rest, as needed
//     to recover the average brightness of what is visible from the mips of this texture (see coneRadiance).

uniform ivec3 uLightN;
uniform sampler3D extinction_sampler;

// Extinction in the given direction, a little way from the voxel
float extinctionTowards(in vec3 uvw, in vec3 dir)
{
    return dot(textureLod(extinction_sampler, uvw + 1.5*dir/vec3(uLightN), 1.0).rgb, vec3(1.0/3.0));
}

void kernel(in ivec3 X, out vec4 emission_out)
{
    vec3 uvw = (vec3(X) + 0.5)/vec3(uLightN);
    vec3 extinction, scattering, emission;
    evaluateCoarse(uvw, extinction, scattering, emission);

    vec3 size = voxelSize(uvw*vec3(uN))*uDL*vec3(uN)/vec3(uLightN);
    vec3 above = vec3(extinctionTowards(uvw, vec3(1.0, 0.0, 0.0)), extinctionTowards(uvw, vec3(0.0, 1.0, 0.0)), extinctionTowards(uvw, vec3(0.0, 0.0, 1.0)));
    vec3 below = vec3(extinctionTowards(uvw, vec3(-1.0, 0.0, 0.0)), extinctionTowards(uvw, vec3(0.0, -1.0, 0.0)), extinctionTowards(uvw, vec3(0.0, 0.0, -1.0)));
    vec3 least = size*min(above, below);
    float visible = exp(-2.5*min(least.x, min(least.y, least.z)));

    float surface = smoothstep(0.3, 1.0, 2.0*length(size*(above - below)));
    if (surface > 0.0 && dot(emission, vec3(1.0)) > 0.0)
    {
        const int STEPS = 24;
        const float range = 3.0; // in voxels, on each side
        vec3 dir = normalize((above - below)/size);
        float dt = 2.0*range/length(dir/size)/float(STEPS);
        vec3 pos = fromVolume(uvw);
        vec3 L = vec3(0.0);
        vec3 Tr = vec3(1.0);
        for (int n=ZERO; n<STEPS; ++n)
        {
            vec3 k, s, e;
            evaluateMedium(toVolume(pos + (float(n) + 0.5 - 0.5*float(STEPS))*dt*dir), k, s, e);
            vec3 dTr = exp(-k*dt);
            L += Tr*e*mix((1.0 - dTr)/max(k, vec3(1.0e-12)), vec3(dt), lessThan(k*dt, vec3(1.0e-4)));
            Tr *= dTr;
            if (max(Tr.x, max(Tr.y, Tr.z)) < 0.01) break;
        }
        emission = mix(emission, extinction*L/max(1.0 - Tr, vec3(1.0e-3)), surface);
    }

    float depth = dot(size, vec3(1.0/3.0))*dot(extinction, vec3(1.0/3.0)) + FAINT;
    emission_out = visible*vec4(min(emission, vec3(6.0e4)), depth);
}
`,

'render-exposure': `
// Automatic exposure: adapts over time to a mixture of the average brightness of the image, and that of its brightest parts

layout(location = 0) out vec4 exposure_out;
uniform sampler2D image_sampler;     // a very low resolution version of the image
uniform sampler2D exposure_sampler;  // previous state
uniform float uAdaptation;           // fraction to move towards the target this frame
uniform float uHighlights;           // weight given to the brightest parts

void main()
{
    ivec2 size = textureSize(image_sampler, 0);
    float sumLog = 0.0;
    float sumSquare = 0.0;
    for (int j=0; j<size.y; ++j)
    for (int i=0; i<size.x; ++i)
    {
        float Y = max(1.0e-6, dot(texelFetch(image_sampler, ivec2(i, j), 0).rgb, vec3(0.2126, 0.7152, 0.0722)));
        sumLog += log(Y);
        sumSquare += Y*Y;
    }
    float n = float(size.x*size.y);
    float target = mix(sumLog/n, 0.5*log(sumSquare/n), uHighlights);
    float previous = texelFetch(exposure_sampler, ivec2(0), 0).x;
    exposure_out = vec4(mix(previous, target, uAdaptation), 0.0, 0.0, 1.0);
}
`,

'render-fireball': `
// Find the center of the light given out by the gas, and its size (the root mean square distance from there), from a low resolution mip of its emission

uniform sampler3D emission_sampler;
uniform int  uLevel;
uniform vec3 uDefault;       // where to assume that it is if there is none

layout(location = 0) out vec4 center_out;

void main()
{
    ivec3 N = textureSize(emission_sampler, uLevel);
    vec4 sum = vec4(0.0, 0.0, 0.0, 1.0e-9); // (relative to the default)
    float spread = 0.0;
    for (int k=0; k<N.z; ++k)
    for (int j=0; j<N.y; ++j)
    for (int i=0; i<N.x; ++i)
    {
        vec3 emission = texelFetch(emission_sampler, ivec3(i, j, k), uLevel).rgb;
        vec3 uvw = (vec3(i, j, k) + 0.5)/vec3(N);
        vec3 size = voxelSize(uvw*vec3(uN));
        float w = size.x*size.y*size.z*dot(emission, vec3(0.2126, 0.7152, 0.0722));
        vec3 x = fromVolume(uvw) - uDefault;
        sum += w*vec4(x, 1.0);
        spread += w*dot(x, x);
    }
    vec3 center = sum.xyz/sum.w;
    center_out = vec4(center + uDefault, sqrt(max(0.0, spread/sum.w - dot(center, center))));
}
`,

'render-fluence': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the indirect fluence, i.e. the light arriving from all directions, at each voxel of a coarse grid.
//
// The gas scatters the fluence found in the previous frame, so that each frame adds a further bounce of light, and over several
// frames this converges to the full multiple scattering solution (known in astrophysics as lambda iteration).
// The cones are rotated randomly each frame, and the results blended over time.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform ivec3 uFluenceN;
uniform mat3  uRotation;
uniform float uBlend;
uniform int   uCones;        // number of directions to look in

// Change of the extinction between the neighbors on either side in the given direction
float change(in vec3 uvw, in vec3 offset)
{
    vec3 o = offset/vec3(uFluenceN);
    return dot(textureLod(extinction_sampler, uvw + o, 1.0).rgb - textureLod(extinction_sampler, uvw - o, 1.0).rgb, vec3(1.0/3.0));
}

void kernel(in ivec3 X, out vec4 fluence_out)
{
    vec3 uvw = (vec3(X) + 0.5)/vec3(uFluenceN);
    vec3 pos = fromVolume(uvw);

    // This grid is too coarse to resolve how the light falls off below the surface of a dense cloud. Only the surface itself can be seen,
    // so find the light there instead
    vec3 size = voxelSize(uvw*vec3(uN))*uDL*vec3(uN)/vec3(uFluenceN);
    vec3 steepness = vec3(change(uvw, vec3(1.0, 0.0, 0.0)), change(uvw, vec3(0.0, 1.0, 0.0)), change(uvw, vec3(0.0, 0.0, 1.0)));
    vec3 inwards = steepness/size/max(1.0e-9, length(steepness/size));
    pos -= inwards/max(1.0e-9, length(inwards/size))*smoothstep(0.5, 2.0, length(size*steepness));

    // From far away, the light of a fireball comes from a small part of the view, which could often fall between a few wide cones. That would look like
    // beams sweeping around at random. So that part is found separately
    vec3 axis;
    float covers, apart;
    vec3 fluence = fireballLight(pos, axis, covers, apart);

    float cosine = 1.0 - 2.0/float(uCones); // of the half-angle of a cone which covers its share of the sphere
    float aperture = 0.75*sqrt(1.0 - cosine*cosine)/cosine;
    float overlaps = covers*cosine - sqrt((1.0 - covers*covers)*(1.0 - cosine*cosine));
    for (int n=0; n<uCones; ++n)
    {
        // spread evenly over a sphere, along a spiral, in random orientation
        float y = 1.0 - (2.0*float(n) + 1.0)/float(uCones);
        float phi = 2.399963*float(n);
        vec3 dir = uRotation*vec3(sqrt(1.0 - y*y)*cos(phi), y, sqrt(1.0 - y*y)*sin(phi));
        fluence += 4.0*PI_/float(uCones)*coneRadiance(pos, dir, aperture, 0.5, (dot(dir, axis) > overlaps) ? 1.0 - apart : 1.0);
    }
    vec3 previous = textureLod(fluence_sampler, uvw, 0.0).rgb;

    // Blend over time to hide the noise, but follow quickly if the light is fading away
    float fading = smoothstep(0.8, 0.5, dot(fluence, vec3(1.0))/max(dot(previous, vec3(1.0)), 1.0e-9));
    fluence_out = vec4(min(mix(previous, fluence, max(uBlend, 0.9*fading)), vec3(6.0e4)), 0.0);
}
`,

'render-grid': `
// Where are the voxels in the scene? (See grid.glsl)

// Texture coordinates in the volume of a point in the scene, and the opposite
vec3 toVolume(in vec3 pos)
{
#ifdef STRETCHED
    return inVoxels((pos - uVolMin - GRID_CENTER*uL)/uDL)/vec3(uN);
#else
    return (pos - uVolMin)/uL;
#endif
}

vec3 fromVolume(in vec3 uvw) { return uVolMin + worldPosition(uvw*vec3(uN)); }

// Size of the voxels there relative to the smallest: on average,
float sizeAt(in vec3 uvw) { return dot(voxelSize(uvw*vec3(uN)), vec3(1.0/3.0)); }

// and how far it is through one in the given direction
float sizeAlong(in vec3 uvw, in vec3 dir)
{
#ifdef STRETCHED
    return 1.0/length(dir/voxelSize(uvw*vec3(uN)));
#else
    return 1.0;
#endif
}
`,

'render-ground': `
// Update the map of the indirect irradiance of the ground: light from the sky, hot gas, and sunlight scattered by the gas.

uniform vec4 uRandom;
uniform float uBlend;

in vec2 vTexCoord;
layout(location = 0) out vec4 irradiance_out;

void main()
{
    vec2 xz = mapToGround(vTexCoord);
    vec3 pos = vec3(xz.x, uVolMin.y + 1.0e-3*uL.y, xz.y);
    vec3 axis;
    float covers, apart;
    vec3 irradiance = fireballLight(pos, axis, covers, apart)*max(0.0, axis.y);

    // Unless this is right below the cloud, divide up the sky: a screen standing in the middle of the volume and facing this point
    // covers most of the cloud, which is often far brighter than anything else
    vec2 away = pos.xz - 0.5*(uVolMin.xz + uVolMax.xz);
    float distance = length(away);
    vec2 facing = away/max(1.0e-6, distance);
    vec2 side = vec2(-facing.y, facing.x);
    bool screen = (distance > 0.3*uL.x);
    const int WIDE = 6, HIGH = 4, COUNT = 16;
    for (int n=ZERO; n<(screen ? COUNT + WIDE*HIGH : COUNT); ++n)
    {
        vec3 dir;
        float aperture, weight;
        if (n < COUNT)
        {
            // Cosine weighted directions, in a spiral
            float u = (float(n) + uRandom.z)/float(COUNT);
            float phi = 2.399963*float(n) + 2.0*PI_*uRandom.w;
            dir = vec3(sqrt(u)*cos(phi), sqrt(max(1.0e-4, 1.0 - u)), sqrt(u)*sin(phi));
            aperture = 0.4;
            weight = PI_/float(COUNT);
            if (screen)
            {
                float t = -distance/min(-1.0e-6, dot(dir.xz, facing));
                bool covered = dot(dir.xz, facing) < 0.0 && t*dir.y < uL.y && t*abs(dot(dir.xz, side)) < 0.5*uL.x;
                if (covered) weight = 0.0;
            }
        }
        else
        {
            // Parts of the screen, which are more closely spaced towards the middle
            int m = n - COUNT;
            float u = 2.0*(float(m % WIDE) + uRandom.x)/float(WIDE) - 1.0;
            vec2 q = vec2(0.5*u*sqrt(abs(u))*uL.x, (float(m / WIDE) + uRandom.y)/float(HIGH)*uL.y);
            float area = (0.75*sqrt(abs(u))*uL.x*2.0/float(WIDE))*(uL.y/float(HIGH));
            vec2 to = q.x*side - away;
            dir = vec3(to.x, q.y, to.y);
            float d2 = dot(dir, dir);
            dir /= sqrt(d2);
            aperture = 0.5*sqrt(area/d2);
            weight = area*abs(dot(dir.xz, facing))/d2*dir.y;
        }
        if (weight > 0.0) irradiance += weight*coneRadiance(pos, dir, aperture, 0.5, 1.0 - apart);
    }

    vec3 previous = texture(ground_sampler, vTexCoord).rgb;
    irradiance_out = vec4(clamp(mix(previous, irradiance, uBlend), vec3(0.0), vec3(6.0e4)), 1.0);
}
`,

'render-indirect': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Indirect light arriving at a point inside or outside the volume: light emitted by hot gas, scattered by the gas any number of
// times, or from the sky or ground. This is estimated by marching cones through the mip-mapped optical properties.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform ivec3 uLightN;
uniform sampler3D extinction_sampler;
uniform sampler3D scatter_sampler;
uniform sampler3D emission_sampler;
uniform sampler3D shadow_sampler;    // optical depth towards the sun
uniform sampler3D fluence_sampler;   // indirect light found in the previous iteration
uniform sampler2D ground_sampler;    // irradiance of the ground found in the previous iteration
uniform sampler2D fireball_sampler;  // center of the light given out by the gas, and its size (see render-fireball.glsl)
uniform sampler2D intensity_sampler; // how bright that looks from each direction (see render-intensity.glsl)
uniform float uGroundRange;
uniform float uMultipleScattering;

// The irradiance of the ground is tabulated on a square centered on the volume. Distances are compressed so
// that it covers the whole plane, with most of the resolution close to the volume.
vec2 groundToMap(in vec2 xz)
{
    vec2 r = (xz - 0.5*(uVolMin.xz + uVolMax.xz))/uGroundRange;
    return 0.5 + 0.5*r/(1.0 + max(abs(r.x), abs(r.y)));
}

vec2 mapToGround(in vec2 uv)
{
    vec2 m = 2.0*uv - 1.0;
    return 0.5*(uVolMin.xz + uVolMax.xz) + uGroundRange*m/max(1.0e-3, 1.0 - max(abs(m.x), abs(m.y)));
}

// Size of a voxel of the tables of light, at a point with the given texture coordinates
float lightVoxel(in vec3 uvw) { return uDL*float(uN.x)/float(uLightN.x)*sizeAt(uvw); }

// Fraction of sunlight reaching any point, inside or outside the volume
vec3 sunTransmittance(in vec3 pos)
{
    float t0, t1;
    if (!intersectBox(pos, uSunDir, uVolMin, uVolMax, t0, t1)) return vec3(1.0);
    return exp(-textureLod(shadow_sampler, toVolume(pos + max(t0, 0.0)*uSunDir), 0.0).rgb);
}

// Light leaving the ground (which is a diffuse reflector)
vec3 groundRadiance(in vec3 pos, in vec3 albedo)
{
    vec3 E = uSunLight*max(0.0, uSunDir.y)*sunTransmittance(pos) + textureLod(ground_sampler, groundToMap(pos.xz), 0.0).rgb;
    return albedo*E/PI_;
}

// Light which comes straight from the fireball to a point well outside it, as the irradiance of a surface facing it. Also returns the direction it comes
// from, the cosine of half the angle which it covers, and a factor which falls to zero closer to the fireball (where the light comes from all around)
vec3 fireballLight(in vec3 pos, out vec3 axis, out float covers, out float apart)
{
    vec4 fireball = texelFetch(fireball_sampler, ivec2(0), 0);
    axis = fireball.xyz - pos;
    float distance = length(axis);
    axis /= max(1.0e-6, distance);
    float radius = FIREBALL_RADIUS*fireball.w;
    covers = distance/max(1.0e-6, sqrt(distance*distance + radius*radius));
    apart = (fireball.w > 0.0) ? smoothstep(1.0, 1.5, distance/fireball.w) : 0.0;
    if (apart <= 0.0) return vec3(0.0);

    // Some of it is blocked by whatever is in the way
    vec3 depth = vec3(0.0);
    float t0, t1;
    if (intersectBox(pos, axis, uVolMin, uVolMax, t0, t1))
    {
        const int STEPS = 10;
        t0 = max(t0, 0.0);
        t0 += 0.5*lightVoxel(toVolume(pos + t0*axis));
        t1 = min(t1, distance - radius);
        float dt = max(0.0, t1 - t0)/float(STEPS);
        for (int n=ZERO; n<STEPS; ++n)
        {
            float t = t0 + (float(n) + 0.5)*dt;
            vec3 uvw = toVolume(pos + t*axis);
            depth += dt*textureLod(extinction_sampler, uvw, log2(max(1.0, max(dt, 0.7*radius*t/distance)/lightVoxel(uvw)))).rgb;
        }
    }
    return apart*2.0*PI_*(1.0 - covers)*textureLod(intensity_sampler, directionToMap(-axis), 0.0).rgb*exp(-depth);
}

// Sunlight which enters a dense cloud is scattered many times before it finds its way out again, just below the surface. This is how much brighter that makes
// it than the light scattered only once or twice, which is all that a coarse grid can follow. (From the exact solution for a deep cloud which scatters light
// evenly in all directions, see "Radiative Transfer", Chandrasekhar (1960), using the approximation of Hapke (1981) for his H-function)
vec3 trappedLight(in vec3 albedo)
{
    vec3 e = sqrt(clamp(1.0 - albedo, 0.0, 1.0));
    vec3 H = 3.0/(1.0 + 2.0*e);
    return max(vec3(1.0), (H*H - 1.0)*(1.0 + e*e)/max(vec3(0.1), 1.0 - e*e));
}

// Average radiance arriving at a point from within a cone of directions, with the given tangent of its half-angle. The light from the gas (but not
// from whatever is behind it) is multiplied by the last argument
vec3 coneRadiance(in vec3 pos, in vec3 dir, in float aperture, in float start, in float brightness)
{
    vec3 L = vec3(0.0);
    vec3 Tr = vec3(1.0);
    float t0, t1;
    if (intersectBox(pos, dir, uVolMin, uVolMax, t0, t1))
    {
        float t = max(t0, 0.0);
        float h = lightVoxel(toVolume(pos + t*dir));
        t += start*h;
        for (int n=ZERO; n<24; ++n)
        {
            float width = max(h, 2.0*aperture*t);
            float dt = min(0.75*width, t1 - t);
            if (dt <= 0.0 || max(Tr.x, max(Tr.y, Tr.z)) < 0.01) break;
            vec3 uvw = toVolume(pos + (t + 0.5*dt)*dir);
            h = lightVoxel(uvw);
            float lod = log2(max(1.0, width/h));
            vec3 extinction = textureLod(extinction_sampler, uvw, lod).rgb;
            vec4 glow       = textureLod(emission_sampler,   uvw, lod);
            vec4 scattered  = textureLod(scatter_sampler,    uvw, lod);
            float mean      = dot(extinction, vec3(1.0/3.0));
            vec3 emission   = glow.rgb*(h*mean + FAINT)/max(glow.a, 1.0e-7);
            vec3 scattering = scattered.rgb*mean/max(scattered.a, 1.0e-7);
            vec3 fluence    = textureLod(fluence_sampler, uvw, 0.0).rgb;
            vec4 shade      = textureLod(shadow_sampler, uvw, 0.0);

            // If the gas is so dense that light can't get far into a voxel, what matters is whether the side which can be seen from here is in the sun
            float dense     = 1.0 - exp(-0.4*h*mean);
            vec3 sunlight   = mix(exp(-shade.rgb), vec3(0.25*(1.0 - dot(dir, uSunDir))*exp(-shade.a)), dense);
            sunlight *= uSunLight*mix(vec3(1.0), trappedLight(scattering/max(extinction, vec3(1.0e-12))), dense);
            vec3 source = brightness*(emission + scattering*(sunlight + uMultipleScattering*fluence)/(4.0*PI_));
            vec3 dTr = exp(-extinction*dt);
            L += Tr*source*mix((1.0 - dTr)/max(extinction, vec3(1.0e-12)), vec3(dt), lessThan(extinction*dt, vec3(1.0e-4)));
            Tr *= dTr;
            t += dt;
        }
    }
    if (dir.y < 0.0 && uGround)
    {
        vec3 hit = pos + dir*(uVolMin.y - pos.y)/min(dir.y, -1.0e-4);
        L += Tr*groundRadiance(hit, uGroundColor);
    }
    else if (!uGround || dir.y >= 0.0)
        L += Tr*skyRadiance(dir.y < 0.0 ? vec3(dir.x, 0.0, dir.z) : dir);
    return L;
}

vec3 coneRadiance(in vec3 pos, in vec3 dir, in float aperture, in float start) { return coneRadiance(pos, dir, aperture, start, 1.0); }
`,

'render-intensity-average': `
// The average of the rays for each direction found by render-intensity, and over time

uniform sampler2D rays_sampler;
uniform sampler2D previous_sampler;
uniform ivec2 uRays;
uniform float uBlend;
layout(location = 0) out vec4 intensity_out;

void main()
{
    ivec2 p = ivec2(gl_FragCoord.xy);
    vec3 L = vec3(0.0);
    for (int j=0; j<uRays.y; ++j)
        for (int i=0; i<uRays.x; ++i)
            L += texelFetch(rays_sampler, p*uRays + ivec2(i, j), 0).rgb;
    L /= float(uRays.x*uRays.y);
    intensity_out = vec4(mix(texelFetch(previous_sampler, p, 0).rgb, L, uBlend), 1.0);
}
`,

'render-intensity': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// How bright the fireball looks from each direction, far away. It is often hidden by smoke, except for some cracks which are too narrow for
// the light grid to resolve, so look at it from outside at full resolution. The result is the average radiance of a disc around
// its center. Each pixel of this image is one ray. Those for the same direction are next to each other, and are averaged afterwards
// (see render-intensity-average.glsl).
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D shadow_sampler;    // (see render-indirect.glsl for these)
uniform sampler3D fluence_sampler;
uniform float uMultipleScattering;
uniform sampler2D fireball_sampler;  // (see render-fireball.glsl)
uniform vec4  uRandom;
uniform ivec2 uDirections;           // size of the table of directions
uniform ivec2 uRays;                 // number of rays for each of them
uniform float uVoxel;                // size of the finest voxels

layout(location = 0) out vec4 radiance_out;

void main()
{
    init();
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 direction = p/uRays;
    p -= direction*uRays;
    int n = p.x + uRays.x*p.y;
    int rays = uRays.x*uRays.y;

    vec4 fireball = texelFetch(fireball_sampler, ivec2(0), 0);
    float radius = FIREBALL_RADIUS*fireball.w;
    vec3 dir = mapToDirection((vec2(direction) + 0.5)/vec2(uDirections));
    vec3 u = normalize((abs(dir.y) > 0.9) ? vec3(0.0, -dir.z, dir.y) : vec3(dir.z, 0.0, -dir.x));
    vec3 v = cross(dir, u);

    // spread evenly over the disc
    float r = radius*sqrt((float(n) + uRandom.x)/float(rays));
    float phi = 2.399963*float(n) + 2.0*PI_*uRandom.y;
    vec3 pos = fireball.xyz + radius*dir + r*(cos(phi)*u + sin(phi)*v);
    float start = fract(uRandom.z + 0.618034*float(n));

    const int STEPS = 96;
    float dt = max(2.0*radius/float(STEPS), uVoxel);
    vec3 L = vec3(0.0);
    vec3 Tr = vec3(1.0);
    for (int i=ZERO; i<STEPS; ++i)
    {
        float t = (float(i) + start)*dt;
        if (t >= 2.0*radius) break;
        vec3 uvw = toVolume(pos - t*dir);
        if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) continue;
        vec3 extinction, scattering, emission;
        evaluateMedium(uvw, extinction, scattering, emission);
        vec3 dTr = exp(-extinction*dt);
        vec3 light = uSunLight*exp(-textureLod(shadow_sampler, uvw, 0.0).rgb) + uMultipleScattering*textureLod(fluence_sampler, uvw, 0.0).rgb;
        L += Tr*(emission + scattering*light/(4.0*PI_))*mix((1.0 - dTr)/max(extinction, vec3(1.0e-12)), vec3(dt), lessThan(extinction*dt, vec3(1.0e-4)));
        Tr *= dTr;
        if (max(Tr.x, max(Tr.y, Tr.z)) < 0.01) break;
    }
    radiance_out = vec4(clamp(L, vec3(0.0), vec3(6.0e4)), 1.0);
}
`,

'render-lines-vertex': `
// The edges of a box
precision highp float;
uniform mat4 uProjection;
uniform mat4 uView;
uniform vec3 uVolMin;
uniform vec3 uVolMax;

void main()
{
    // 12 edges: 4 parallel to each axis
    int edge = gl_VertexID/2;
    int axis = edge/4;
    vec3 c = vec3(0.0);
    c[axis] = float(gl_VertexID & 1);
    c[(axis + 1)%3] = float(edge & 1);
    c[(axis + 2)%3] = float((edge >> 1) & 1);
    gl_Position = uProjection*uView*vec4(mix(uVolMin, uVolMax, c), 1.0);
}
`,

'render-lines': `
layout(location = 0) out vec4 color_out;
uniform vec4 uColor;

void main()
{
    color_out = uColor;
}
`,

'render-look': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// What does the gas look like, in each voxel of the sparse grid? This works out the light which it sends towards the camera, and how much it absorbs, once
// for each timestep. Then drawing a picture only takes one lookup at each point along a ray (see render-march.glsl).
//
// This accounts for the billows (see billows.glsl), and the shadows which they cast on each other. The latter are found by stepping through the
// same table for the previous state, which is moved along with the gas.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D look_sampler;            // the previous version of this, and
uniform usampler3D previous_table_sampler; // where to find each brick in it
uniform bool  uHasLook;
uniform sampler3D back_sampler;            // where the gas was then, in voxels, relative to where it is now
uniform float uLookUnit;                   // the table contains optical depths over this distance
uniform float uLookGain;                   // scale of the brightness
uniform vec3  uCamPos;
uniform int   uShadowSteps;
uniform float uAnisotropy;
uniform ivec3 uFluenceN;

// Optical depth of a voxel of the fine grid in the previous state, given a position in voxels of the coarse grid. What can be seen of a very dense voxel
// is only the surface, which is not shaded by the gas below it. So there is an upper limit to this
const float THICKEST = 1.0;

float extinctionNear(in vec3 x, in float voxel)
{
    if (uHasLook)
    {
        vec3 P = clamp(x, vec3(0.0), vec3(uN))*float(uScale);
        ivec3 brick = brickAt(P);
        uvec4 tile = findBrick(previous_table_sampler, brick);
        if (tile.a != 0u) return min(THICKEST, voxel/uLookUnit*textureLod(look_sampler, inPool(tile, brick, P)/vec3(textureSize(look_sampler, 0)), 0.0).a);
    }
    return min(THICKEST, voxel*dot(textureLod(extinction_sampler, x/vec3(uN), 0.0).rgb, vec3(1.0/3.0)));
}

// Optical depth over the first part of the way from a point in some direction. The steps are given in voxels, and get longer with distance by the given factor
float depthTowards(in vec3 x, in vec3 dir, in int steps, in float first, in float growth, out float range)
{
    vec3 through = dir/voxelSize(x);
    float voxel = 1.0/length(through);
    through *= voxel*brickVoxel();
    voxel *= uDL*brickVoxel();
    float depth = 0.0;
    float t = 0.0;
    float dt = first;
    for (int n=ZERO; n<steps; ++n)
    {
        depth += dt*extinctionNear(x + (t + 0.5*dt)*through, voxel);
        t += dt;
        dt *= growth;
    }
    range = t*voxel;
    return depth;
}

float meanFluence(in vec3 uvw) { return dot(textureLod(fluence_sampler, uvw, 0.0).rgb, vec3(1.0/3.0)); }

// Indirect light reaching a point, relative to that in the table. The table is too coarse to contain the shading of small features, so look for
// whatever is in the way close by, in the direction from which most of the light comes
float shelter(in vec3 uvw, in vec3 x)
{
    vec2 e = vec2(1.0, 0.0);
    vec3 n = 1.0/vec3(uFluenceN);
    float mean = meanFluence(uvw);
    vec3 change = vec3(meanFluence(uvw + e.xyy*n) - meanFluence(uvw - e.xyy*n), meanFluence(uvw + e.yxy*n) - meanFluence(uvw - e.yxy*n), meanFluence(uvw + e.yyx*n) - meanFluence(uvw - e.yyx*n));
    float steepness = length(change);
    float directed = smoothstep(0.05, 0.6, steepness/max(1.0e-9, mean));
    if (directed < 0.02) return 1.0;
    float range;
    float depth = depthTowards(x, normalize(change/voxelSize(x)), 4, 1.2, 2.0, range);
    return mix(1.0, 0.15 + 1.6*exp(-0.35*depth), 0.8*directed);
}

void kernel(in ivec3 X, out vec4 look_out)
{
    look_out = vec4(0.0);
    vec3 x = (vec3(X) + 0.5)*brickVoxel();
    vec3 uvw = x/vec3(uN);
    if (textureLod(extinction_sampler, uvw, 2.0).a <= 0.0) return; // (there is nothing anywhere near here)

    // Is this hidden from the camera by the rest of the cloud? Then there is no need for all the detail
    vec3 pos = fromVolume(uvw);
    vec3 view = normalize(uCamPos - pos);
    float h = lightVoxel(uvw);
    float cover = 0.0;
    for (int n=ZERO; n<3; ++n)
    {
        float size = exp2(float(n));
        cover += h*size*dot(textureLod(extinction_sampler, toVolume(pos + h*(1.5*size - 0.25)*view), float(n)).rgb, vec3(1.0/3.0));
    }
    bool hidden = (cover > 7.0);

    vec3 extinction, scattering, emission;
    if (hidden) evaluateFields(uvw, fineFields(uvw), extinction, scattering, emission);
    else evaluateMedium(uvw, extinction, scattering, emission, 0.35*brickVoxel());
    if (dot(extinction + emission, vec3(1.0)) <= 0.0) return;

    vec3 source = emission;
    if (dot(scattering, vec3(1.0)) > 0.0)
    {
        vec3 before = x + textureLod(back_sampler, uvw, 0.0).xyz;
        vec3 sunlight = uSunLight*sunTransmittance(pos);
        vec3 fluence = uMultipleScattering*textureLod(fluence_sampler, uvw, 0.0).rgb;
        if (!hidden)
        {
            if (dot(sunlight, vec3(1.0)) > 0.01*dot(fluence, vec3(1.0)))
            {
                float range;
                float depth = depthTowards(before, uSunDir, uShadowSteps, 0.75, 1.8, range);
                sunlight = uSunLight*exp(-depth)*sunTransmittance(pos + range*uSunDir);
            }
            fluence *= exp(-1.5*crevice)*shelter(uvw, before);
        }
        source += scattering*(phaseFunction(-dot(view, uSunDir), uAnisotropy)*sunlight + fluence/(4.0*PI_));
    }
    look_out = vec4(min(uLookGain*uLookUnit*source, vec3(6.0e4)), min(uLookUnit*dot(extinction, vec3(1.0/3.0)), 6.0e4));
}
`,

'render-march': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Draws the gas while it is moving: march a ray for each pixel through the table of what it looks like (see render-look.glsl), in front of what was
// drawn by render-scene. This gives nearly the same result as render-volume, many times faster.
//////////////////////////////////////////////////////////////////////////////////////////////////////

layout(location = 0) out vec4 radiance_out;

uniform sampler2D scene_sampler;   // the radiance of whatever is behind the gas, and its distance
uniform sampler3D look_sampler;
uniform float uLookUnit;
uniform float uLookGain;
uniform sampler3D motion_sampler;  // (see render-volume.glsl)
uniform float uBehind;
uniform float uVoxel;              // size of the finest voxels
uniform float uStepSize;           // in units of that
uniform float uAnisotropy;

void main()
{
    init();
    vec3 dir = cameraRay();
    vec3 pos = uCamPos;
    vec4 behind = texelFetch(scene_sampler, ivec2(gl_FragCoord.xy), 0);

    vec3 L = vec3(0.0);
    vec3 Tr = vec3(1.0);
    float meanDepth = 0.0;
    float meanWeight = 0.0;
    float t0, t1;
    bool hit = intersectBox(pos, dir, uVolMin, uVolMax, t0, t1);
    t0 = max(t0, 0.0);
    t1 = min(t1, behind.a);
    if (hit && t1 > t0)
    {
        float phase = phaseFunction(dot(dir, uSunDir), uAnisotropy);
        float pixel = uTanHalfFov/uResolution.y;
        float h = max(uStepSize*uVoxel*sizeAlong(toVolume(pos + t0*dir), dir), pixel*t0);
        float hLight = uDL*float(uN.x)/float(uLightN.x); // (this and uVoxel are for the smallest voxels)
        float offset = dither();
        float t = t0;                                                   // the last point to be looked up,
        vec3 lastExtinction = vec3(0.0), lastSource = vec3(0.0);        // and what was there
        float dt = h*offset;
        vec3 poolSize = vec3(textureSize(look_sampler, 0));
        for (int n=ZERO; n<1024; ++n)
        {
            if (t >= t1) break;

            // Take large steps through empty space
            vec3 uvw = toVolume(pos + t*dir);
            float size = sizeAlong(uvw, dir);
            if (textureLod(extinction_sampler, uvw, 3.0).a < 1.0e-5)
            {
                t += 3.0*hLight*size;
                h = max(uStepSize*uVoxel*size, pixel*t);
                dt = h*offset;
                lastExtinction = lastSource = vec3(0.0);
                continue;
            }

            // and fairly large ones through the thin gas inside a fireball, as long as its crust is not too close
            vec3 around = textureLod(extinction_sampler, uvw, 1.0).rgb;
            dt *= clamp(0.03/max(1.0e-6, max(around.x, max(around.y, around.z))*h), 1.0, 3.0);
            dt = min(dt, t1 - t);

            // Where is the gas which is now at the next point in the current state?
            uvw = toVolume(pos + (t + dt)*dir);
            vec3 x = uvw*vec3(uN);
            if (uBehind > 0.0) x -= uBehind*textureLod(motion_sampler, uvw, 0.0).xyz;
            vec3 P = clamp(x, vec3(0.0), vec3(uN))*float(uScale);
            ivec3 brick = brickAt(P);
            uvec4 tile = findBrick(table_sampler, brick);
            vec3 extinction, source;
            if (tile.a != 0u)
            {
                // (the table contains the average over the three colors, whose ratios vary slowly enough to take from the coarse grid)
                vec4 look = textureLod(look_sampler, inPool(tile, brick, P)/poolSize, 0.0);
                float mean = dot(around, vec3(1.0/3.0));
                extinction = look.a/uLookUnit*((mean > 0.0) ? around/mean : vec3(1.0));
                source = look.rgb/(uLookUnit*uLookGain);
            }
            else
            {
                vec3 scattering, emission;
                uvw = x/vec3(uN);
                evaluateCoarse(uvw, extinction, scattering, emission);
                source = emission;
                if (dot(scattering, vec3(1.0)) > 0.0)
                    source += 0.7*scattering*(phase*uSunLight*exp(-textureLod(shadow_sampler, uvw, 0.0).rgb) + uMultipleScattering*textureLod(fluence_sampler, uvw, 0.0).rgb/(4.0*PI_));
            }
            float density = max(extinction.x, max(extinction.y, extinction.z));

            // Assume that both vary linearly between the two points. (Otherwise thin sheets of smoke would be full of noise)
            vec3 k = 0.5*(lastExtinction + extinction);
            vec3 j = 0.5*(lastSource + source);
            lastExtinction = extinction;
            lastSource = source;
            if (dot(k + j, vec3(1.0)) > 0.0)
            {
                vec3 dTr = exp(-k*dt);
                L += Tr*j*mix((1.0 - dTr)/max(k, vec3(1.0e-12)), vec3(dt), lessThan(k*dt, vec3(1.0e-4)));
                float w = dot(Tr*(1.0 - dTr), vec3(1.0)) + 1.0e-6;
                meanDepth += w*t;
                meanWeight += w;
                Tr *= dTr;
                if (max(Tr.x, max(Tr.y, Tr.z)) < 0.005) { Tr = vec3(0.0); break; }
            }
            t += dt;
            h = max(uStepSize*uVoxel*size, pixel*t);

            // Take smaller steps through dense regions to resolve their surfaces, and larger ones once most of the light is blocked
            dt = h*clamp(0.8/max(1.0e-6, density*h), 0.5, 1.0)*mix(2.0, 1.0, max(Tr.x, max(Tr.y, Tr.z)));
        }
    }

    // Haze between the camera and the gas
    vec3 opacity = 1.0 - Tr;
    if (meanWeight > 0.0)
    {
        vec3 clear = airTransmittance(pos, dir, meanDepth/meanWeight);
        L = L*clear + (1.0 - clear)*opacity*horizonRadiance(dir);
    }
    L += Tr*behind.rgb;
    L = clamp(L, vec3(0.0), vec3(6.0e4));
    if (any(isnan(L))) L = vec3(0.0);

    // The distance is needed by render-upsample.glsl
    radiance_out = vec4(L, (meanWeight > 0.0 && dot(opacity, vec3(1.0/3.0)) > 0.4) ? -min(meanDepth/meanWeight, 6.0e4) : min(behind.a, 6.0e4));
}
`,

'render-medium': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Optical properties of the gas, as specified by the user's "render" program.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D T_sampler;
#ifdef HAS_BRICKS
uniform sampler3D pool_sampler;
uniform usampler3D table_sampler;
#endif
#ifdef HAS_MEDIUM
uniform sampler3D absorption_sampler;
uniform sampler3D scattering_sampler;
#endif
uniform float uExtinctionScale;
uniform float uEmissionScale;

// Evaluate the extinction, scattering and emission coefficients (per unit length), given the stored fields at a point with the given texture coordinates
void evaluateFields(in vec3 uvw, in vec4 stored, out vec3 extinction, out vec3 scattering, out vec3 emission)
{
    vec3 wsP = worldPosition(uvw*vec3(uN));
    vec4 T = unpackFields(stored, wsP.y);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
#ifdef HAS_MEDIUM
    vec3 s = textureLod(scattering_sampler, uvw, 0.0).rgb;
    medium = textureLod(absorption_sampler, uvw, 0.0).rgb + s;
    mediumAlbedo = s/max(medium, vec3(1.0e-7));
#endif
#ifdef HAS_MEDIUM_FROM_FIELDS
    mediumFromFields(wsP, uTime, uL, uDL, T, medium, mediumAlbedo);
#endif
    mediumRemap(medium, mediumAlbedo);
    extinction = uExtinctionScale*max(medium, vec3(0.0));
    scattering = extinction*clamp(mediumAlbedo, 0.0, 1.0);
    emission = max(temperatureToEmission(T), vec3(0.0));
#ifdef HAS_EMISSION_AT
    emission += max(emissionAt(wsP, uTime, uL, uDL, T), vec3(0.0));
#endif
    emission *= uEmissionScale;
}

// The same at the resolution of the flow
void evaluateCoarse(in vec3 uvw, out vec3 extinction, out vec3 scattering, out vec3 emission)
{
    evaluateFields(uvw, textureLod(T_sampler, uvw, 0.0), extinction, scattering, emission);
}

// The stored fields at the highest resolution available
vec4 fineFields(in vec3 uvw)
{
#ifdef NEARBY
    return sampleNearby(pool_sampler, table_sampler, T_sampler, uvw*vec3(uN));
#elif defined(HAS_BRICKS)
    return sampleBricks(pool_sampler, table_sampler, T_sampler, uvw*vec3(uN));
#else
    return textureLod(T_sampler, uvw, 0.0);
#endif
}

float crevice = 0.0;  // how deep the last point to be evaluated is within a crease of the surface, from zero to about one

// The same as evaluateCoarse, but at the highest resolution available. Edges of the smoke can be sharper than that, which would look like stairs in a
// table with one value for each voxel. So if the last argument is more than zero, this returns the average of what is on either side of the point at
// that distance (in voxels of the coarse grid), in the direction out of the surface
void evaluateMedium(in vec3 uvw, out vec3 extinction, out vec3 scattering, out vec3 emission, in float spread)
{
#ifdef HAS_BILLOWS
    float near;
    vec3 outwards;
    vec3 shift = billows(uvw, crevice, near, outwards);
    bool twice = (near > 0.0 && spread > 0.0);
    extinction = vec3(0.0);
    scattering = vec3(0.0);
    emission = vec3(0.0);
    float here = (near > 0.0) ? fineFields(uvw).x : 0.0;
    for (int n=ZERO; n<(twice ? 2 : 1); ++n)
    {
        vec4 stored = fineFields(uvw + shift + (twice ? (n == 0) ? spread : -spread : 0.0)*outwards/vec3(uN));
        if (near > 0.0)
        {
            // What is cut is the smoke, and not its temperature. So creases which get through the cool crust of a fireball let the fire show.
            // They are also sheltered, while whatever sticks out cools faster
            stored.x = here;
        #ifdef SI_UNITS
            float cooler = mix(1.0 - uBillowContrast*near, 1.0, smoothstep(0.15, 0.6, crevice));
            stored.x = max(min(stored.x, 0.0), 1.0 - (1.0 - stored.x)/cooler);
        #endif
        }
        vec3 a, b, c;
        evaluateFields(uvw, stored, a, b, c);
        extinction += a;
        scattering += b;
        emission += c;
    }
    if (twice) { extinction *= 0.5; scattering *= 0.5; emission *= 0.5; }
#else
    evaluateFields(uvw, fineFields(uvw), extinction, scattering, emission);
#endif
}

void evaluateMedium(in vec3 uvw, out vec3 extinction, out vec3 scattering, out vec3 emission) { evaluateMedium(uvw, extinction, scattering, emission, 0.0); }
`,

'render-opacity': `
// Calculate the next coarser version of the extinction. What matters is the fraction of light which gets through each voxel,
// so this is what is averaged, rather than the optical depth. (Otherwise a small dense cloud would seem to fill the whole voxel).

uniform sampler3D source_sampler;
uniform ivec3 uSize;  // of the level being written
uniform int   uLevel;
uniform float uVoxel; // size of the smallest voxels at level zero

void kernel(in ivec3 X, out vec4 extinction_out)
{
    vec4 k[8];
    vec4 mean = vec4(0.0);
    for (int n=0; n<8; ++n)
    {
        k[n] = textureLod(source_sampler, (vec3(X) + 0.25 + 0.5*vec3(n & 1, (n >> 1) & 1, (n >> 2) & 1))/vec3(uSize), 0.0);
        mean += 0.125*k[n];
    }

    // The average over the three directions
    float h = uVoxel*exp2(float(uLevel - 1))*dot(voxelSize((vec3(X) + 0.5)/vec3(uSize)*vec3(uN)), vec3(1.0/3.0));
    vec3 Tr = exp(-h*(k[0] + k[1]).rgb) + exp(-h*(k[2] + k[3]).rgb) + exp(-h*(k[4] + k[5]).rgb) + exp(-h*(k[6] + k[7]).rgb)
            + exp(-h*(k[0] + k[2]).rgb) + exp(-h*(k[1] + k[3]).rgb) + exp(-h*(k[4] + k[6]).rgb) + exp(-h*(k[5] + k[7]).rgb)
            + exp(-h*(k[0] + k[4]).rgb) + exp(-h*(k[1] + k[5]).rgb) + exp(-h*(k[2] + k[6]).rgb) + exp(-h*(k[3] + k[7]).rgb);
    vec3 extinction = -log(max(Tr/12.0, vec3(1.0e-30)))/(2.0*h);
    extinction_out = vec4(mix(extinction, mean.rgb, lessThan(h*mean.rgb, vec3(1.0e-3))), mean.a);
}
`,

'render-proxy': `
// Tabulate the optical properties of the gas on the light grid. The mip chains of these textures then give
// the average properties over larger regions, for use in the lighting calculations (see also render-opacity.glsl).

uniform ivec3 uLightN;

void kernel(in ivec3 X, out vec4 extinction_out, out vec4 scattering_out)
{
    vec3 uvw = (vec3(X) + 0.5)/vec3(uLightN);
    vec3 extinction, scattering, emission;
    evaluateCoarse(uvw, extinction, scattering, emission);

    // The last channel is only zero where there is nothing to see, which lets rays skip over empty space
    float visible = uDL*sizeAt(uvw)*(dot(extinction, vec3(1.0)) + dot(emission, vec3(1.0))/(1.0e-6 + dot(uSunLight + uSkyColor, vec3(1.0))));
    extinction_out = vec4(extinction, min(visible, 1.0e3));
    scattering_out = vec4(scattering, dot(extinction, vec3(1.0/3.0)));
}
`,

'render-scene': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Draws everything apart from the gas: the sky, the ground, and any solid objects. The result includes the distance to them, so
// that the next pass (render-volume) can draw the gas in front.
//////////////////////////////////////////////////////////////////////////////////////////////////////

layout(location = 0) out vec4 scene_out;   // radiance, and distance

uniform bool  uMountains;
uniform bool  uSea;                // is the ground water?
uniform float uClouds;             // amount of cloud, high above

#if !defined(HAS_STRUCTURE) || defined(HAS_MODEL)
#define HAS_SOIL
uniform sampler2D soil_sampler;    // (see render-soil.glsl)
uniform float uBushes;             // how common are they, from 0 to 1?
#endif
uniform vec3  uCraterColor;
uniform vec2  uHills;              // height of the highest ground, and the slope of the steepest

uniform vec3  uColliderDiffuse;
uniform vec3  uColliderSpec;
uniform float uColliderRoughness;

const float FAR_AWAY = 1.0e9;

// Something which the camera can see
struct Surface
{
    vec3 normal;
    vec3 albedo;
    vec3 emission;
    float water;      // fraction covered by water
    float window;     // fraction covered by glass
    float pane;       // a random number for each pane of it
    float polish;     // how much light it reflects, when seen face on
    bool broken;
};

/////////////////////////////// random patterns ///////////////////////////////

float hash1(in float x) { return fract(sin(x*127.1)*43758.5453); }

float hash2(in vec2 p)
{
    vec3 q = fract(vec3(p.xyx)*0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y)*q.z);
}

float noise1(in float x)
{
    float i = floor(x);
    float f = x - i;
    return mix(hash1(i), hash1(i + 1.0), f*f*(3.0 - 2.0*f));
}

float noise2(in vec2 p)
{
    vec2 i = floor(p);
    vec2 f = p - i;
    f = f*f*(3.0 - 2.0*f);
    return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), f.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), f.x), f.y);
}

/////////////////////////////// shape of the ground ///////////////////////////////

vec3 fromCenter(in vec3 pos) { return pos - uVolMin - vec3(0.5*uL.x, 0.0, 0.5*uL.z); }

// Find where a ray reaches the ground, given its origin relative to the center of the floor
bool traceGround(in vec3 s, in vec3 dir, in float tmax, out float t)
{
    vec2 hills = uHills;
    if (uCrater.x > 0.0) hills = max(hills, vec2(hills.x + 0.25*uCrater.y, 2.5*uCrater.y/uCrater.x));
    t = (dir.y < 0.0) ? -s.y/dir.y : 1.0e9;
    if (hills.x <= 0.0) return t < tmax;

    // The gap above the ground can not close faster than this, which allows for large steps. Overshoot slightly rather than take tiny ones, then go back
    float closing = max(1.0e-4, hills.y*length(dir.xz) - dir.y);
    t = 0.0;
    if (s.y > hills.x)
    {
        if (dir.y >= 0.0) return false;
        t = (hills.x - s.y)/dir.y;
    }
    float before = t;
    for (int n=ZERO; n<110; ++n)
    {
        if (t >= tmax) return false;
        vec3 p = s + t*dir;
        float gap = p.y - groundLevel(p.xz);
        if (gap <= 0.0)
        {
            for (int i=0; i<7; ++i)
            {
                float middle = 0.5*(before + t);
                vec3 q = s + middle*dir;
                if (q.y > groundLevel(q.xz)) before = middle; else t = middle;
            }
            return true;
        }
        if (dir.y >= 0.0 && p.y > hills.x) return false;
        before = t;
        t += max(gap/closing, 3.0 + 0.012*t);
    }
    return dir.y < 0.0;
}

vec3 groundNormal(in vec2 xz, in float size)
{
    vec2 e = vec2(max(6.0, size), 0.0);
    return normalize(vec3(groundLevel(xz - e.xy) - groundLevel(xz + e.xy), 2.0*e.x, groundLevel(xz - e.yx) - groundLevel(xz + e.yx)));
}

// Is the sun hidden behind a hill?
bool behindHill(in vec3 s)
{
    float t;
    return uHills.x > 20.0 && traceGround(s + vec3(0.0, 2.0, 0.0), uSunDir, 1.0e5, t);
}

/////////////////////////////// clouds ///////////////////////////////

const float CLOUD_HEIGHT = 4500.0;

// Thickness of a layer of broken cloud, drawn out into streaks by the wind. Detail smaller than the given size is left out
float cloudThickness(in vec2 xz, in float pixel)
{
    if (uClouds <= 0.0) return 0.0;
    float scale = 9000.0;
    vec2 p = mat2(0.35, 0.94, -2.1, 0.78)*xz/scale;
    p += 0.9*vec2(noise2(0.8*p + 3.1), noise2(0.8*p + 17.9));
    float sum = 0.0;
    float amplitude = 0.5;
    for (int n=ZERO; n<7; ++n)
    {
        sum += amplitude*mix(noise2(p), 0.5, smoothstep(0.3, 1.0, pixel/scale));
        p = mat2(1.62, 1.18, -1.18, 1.62)*p + 5.3;
        scale *= 0.5;
        amplitude *= 0.53;
    }
    return 3.0*max(0.0, sum - 0.95 + 0.62*uClouds);
}

// Fraction of sunlight which gets through the clouds to a point below them
float sunThroughClouds(in vec3 pos)
{
    if (uClouds <= 0.0 || uSunDir.y < 0.02) return 1.0;
    return mix(1.0, exp(-2.5*cloudThickness(pos.xz + uSunDir.xz/uSunDir.y*(CLOUD_HEIGHT - pos.y), 100.0)), 0.85);
}

vec3 addClouds(in vec3 L, in vec3 pos, in vec3 dir)
{
    if (uClouds <= 0.0 || dir.y < 0.005 || pos.y > CLOUD_HEIGHT) return L;
    float t = (CLOUD_HEIGHT - pos.y)/dir.y;
    float thickness = cloudThickness(pos.xz + t*dir.xz, 2.0*t/dir.y*uTanHalfFov/uResolution.y);
    float opacity = 1.0 - exp(-2.2*thickness);
    float mu = dot(dir, uSunDir);
    float forward = 0.36/pow(1.64 - 1.6*mu, 1.5); // (thin cloud is bright close to the sun)
    vec3 sky = skyRadiance(vec3(0.0, 1.0, 0.0));
    vec3 sun = uSunLight*vec3(1.0, 1.12, 1.35); // (up there, it has been through less of the atmosphere)
    vec3 cloud = sun*((0.14 + 0.35*forward)*exp(-1.1*thickness) + 0.03) + 1.2*vec3(dot(sky, vec3(0.2126, 0.7152, 0.0722)));
    vec3 Tr = airTransmittance(pos, dir, t);
    return L + opacity*Tr*(cloud - L);
}

/////////////////////////////// stars ///////////////////////////////

#ifdef HAS_STARS
uniform float uStars;              // their brightness

// There is one somewhere in each cell of a grid, on each face of a cube around the camera. The finer grids hold fainter stars
vec3 starlight(in vec3 dir)
{
    vec3 a = abs(dir);
    float largest = max(a.x, max(a.y, a.z));
    int face = (a.x == largest) ? 0 : (a.y == largest) ? 1 : 2;
    vec3 q = dir/largest;
    vec2 uv = (face == 0) ? q.yz : (face == 1) ? q.zx : q.xy;
    float side = (face == 0) ? q.x : (face == 1) ? q.y : q.z;
    float spread = 1.5*uTanHalfFov/uResolution.y; // (about a pixel, so they are fainter if those are large)
    float brightness = uStars*min(1.0, pow(7.0e-4/spread, 1.5));
    vec3 L = vec3(0.0);
    for (int n=ZERO; n<4; ++n)
    {
        float cells = 12.0*exp2(1.4*float(n));
        vec2 p = uv*cells;
        vec2 cell = floor(p);
        vec2 id = cell + 311.0*float(face) + 1700.0*side + 53.0*float(n);
        vec2 center = cell + 0.15 + 0.7*vec2(hash2(id), hash2(id + 71.3));
        float r = length(p - center)/(cells*spread);
        vec3 color = mix(vec3(1.0, 0.70, 0.46), vec3(0.62, 0.78, 1.0), hash2(id + 5.1));
        L += color*(0.05 + 3.0*pow(hash2(id + 13.7), 9.0))*exp2(-1.3*float(n))*exp(-r*r);
    }
    return brightness*L;
}
#endif

/////////////////////////////// collider ///////////////////////////////

float colliderSDF(in vec3 pos)
{
    return collisionSDF(pos - uVolMin, uTime, uL, uDL);
}

bool traceCollider(in vec3 pos, in vec3 dir, in float t0, in float t1, out float t)
{
    t = t0;
    float eps = 1.0e-4*length(uL);
    for (int n=ZERO; n<200; ++n)
    {
        float d = colliderSDF(pos + t*dir);
        if (d < eps) return true;
        t += d;
        if (t > t1) return false;
    }
    return false;
}

vec3 colliderRadiance(in vec3 pos, in vec3 dir)
{
    vec2 e = vec2(1.0e-3*length(uL), 0.0);
    vec3 N = normalize(vec3(colliderSDF(pos + e.xyy) - colliderSDF(pos - e.xyy),
                            colliderSDF(pos + e.yxy) - colliderSDF(pos - e.yxy),
                            colliderSDF(pos + e.yyx) - colliderSDF(pos - e.yyx)) + 1.0e-12);
    vec3 origin = pos + 1.5*uDL*N;
    vec3 Li = uSunLight*sunTransmittance(origin);
    float t;
    if (traceCollider(origin, uSunDir, 0.0, length(uL), t)) Li = vec3(0.0);
    float cosine = max(0.0, dot(uSunDir, N));
    vec3 R = reflect(-uSunDir, N);
    vec3 specular = uColliderSpec*pow(max(0.0, -dot(R, dir)), 1.0/max(1.0e-3, uColliderRoughness));
    vec3 ambient = textureLod(fluence_sampler, toVolume(origin), 0.0).rgb/4.0;
    vec3 diffuse = uColliderDiffuse;
#ifdef HAS_COLLIDER_COLOR
    diffuse = colliderColor(fromCenter(pos), N);
#endif
    return diffuse*(Li*cosine/PI_ + ambient/PI_) + specular*Li*step(0.0, cosine)/PI_;
}

#ifdef HAS_STRUCTURE
//STRUCTURE
#endif

/////////////////////////////// ground ///////////////////////////////

Surface groundSurface(in vec3 pos, in vec3 dir, in float dist)
{
    vec3 albedo = uGroundColor;
    vec3 s = fromCenter(pos);

    // Patches of soil, over a range of scales above the size of a pixel
    float pixel = dist*dist*uTanHalfFov*2.0/uResolution.y/max(1.0, abs(uCamPos.y - uVolMin.y));
    float scale = 1000.0*uDL;
    float value = 0.0;
    vec2 slope = vec2(0.0);
    float amplitude = 1.0;
    for (int n=ZERO; n<9; ++n)
    {
        float visible = smoothstep(1.0, 4.0, scale/pixel);
        if (visible <= 0.0) break;
#ifdef HAS_SOIL
        if (scale < 90.0 && n > 1) break; // (the rest comes from the pattern below)
#endif
        vec2 q = pos.xz/scale + 17.3*float(n);
        float a = noise2(q);
        value += visible*amplitude*(a - 0.5);
        slope += visible*vec2(noise2(q + vec2(0.1, 0.0)) - a, noise2(q + vec2(0.0, 0.1)) - a)*10.0*0.06;
        amplitude *= 0.8;
        scale *= 0.45;
    }
    float water = uSea ? 1.0 : 0.0;
#if defined(HAS_STRUCTURE) && !defined(HAS_MODEL)
    albedo = cityGround(s.xz, albedo, pixel, water);
    slope *= 0.1;
    value *= 0.3;
#endif
    albedo *= clamp(1.0 + 0.45*value, 0.3, 1.8);
#ifdef HAS_SOIL
    // Finer details, averaged over the area seen by a pixel, which is long and thin when looking at the ground from low down
    vec2 along = dist*uTanHalfFov*2.0/uResolution.y*normalize(dir.xz + vec2(1.0e-6, 0.0));
    vec2 across = vec2(-along.y, along.x);
    along *= min(40.0, 1.0/max(1.0e-3, abs(dir.y)));
    const mat2 turn = mat2(0.80, 0.60, -0.60, 0.80);
    vec4 near = textureGrad(soil_sampler, s.xz/7.3, across/7.3, along/7.3);
    vec4 wide = textureGrad(soil_sampler, turn*s.xz/53.0 + 0.31, turn*across/53.0, turn*along/53.0);
    vec4 broad = textureGrad(soil_sampler, turn*(turn*s.xz)/410.0 + 0.17, turn*(turn*across)/410.0, turn*(turn*along)/410.0);
    albedo *= clamp(1.0 + 1.1*(near.x - 0.5) + 1.3*(wide.x - 0.5) + 1.3*(broad.x - 0.5), 0.35, 1.8);
    slope += 1.6*(near.zw - 0.5) + 0.8*(transpose(turn)*(wide.zw - 0.5));
    if (uBushes > 0.0)
    {
        // Bushes, which hide more of the ground between them when seen from low down, and their shadows
        const float SIZE = 67.0;
        const float HEIGHT = 1.0;
        float common_ = uBushes*smoothstep(0.30, 0.62, broad.x + 0.5*(wide.x - 0.5) + 0.25*value + 0.08);
        vec4 plants = textureGrad(soil_sampler, s.zx/SIZE, across.yx/SIZE, along.yx/SIZE);
        vec2 towards = s.xz + 0.5*HEIGHT*uSunDir.xz/max(0.15, uSunDir.y);
        float shade = textureGrad(soil_sampler, towards.yx/SIZE, across.yx/SIZE, along.yx/SIZE).y;
        float lean = min(20.0, 0.35*length(dir.xz)/max(0.01, abs(dir.y)));
        float cover = common_*(1.0 - pow(1.0 - min(0.999, plants.y), 1.0 + lean));
        albedo *= 1.0 - 0.75*common_*shade*(1.0 - cover);
        albedo = mix(albedo, mix(vec3(0.115, 0.115, 0.065), 0.35*uGroundColor, 0.35), cover);
        slope = mix(slope, 4.0*(plants.wz - 0.5), cover);
    }
#endif
#ifdef HAS_GROUND_REMAP
    groundRemap(s, uTime, albedo);
#endif
    if (uCrater.x > 0.0)
    {
        // Bare earth, thrown out from the crater in rays
        float r = length(s.xz)/uCrater.x;
        float rays = 0.7 + 0.6*noise1(8.0*atan(s.z, s.x) + 30.0);
        float covered = smoothstep(2.6*rays, 0.9, r);
        albedo = mix(albedo, uCraterColor*(0.75 + 0.5*noise2(s.xz/(0.06*uCrater.x)) + 0.3*value), covered);
        water *= 1.0 - covered;
    }
    vec3 N = normalize(groundNormal(s.xz, pixel) + vec3(-slope.x, 0.0, -slope.y));
    vec3 glow = vec3(0.0);
#if defined(HAS_STRUCTURE) && !defined(HAS_MODEL)
    glow = streetLight;
#endif
    return Surface(N, albedo, glow, water, 0.0, 0.5, 0.0, false);
}

// The surface of a lake or the sea, which reflects the sky and the cloud
vec3 waterRadiance(in vec3 pos, in vec3 dir, in vec3 E)
{
    // Waves are too small to see, but spread out the reflections, mostly vertically
    vec2 slope = 0.11*vec2(rand() + rand() - 1.0, rand() + rand() - 1.0) + 0.02*vec2(noise2(pos.xz/90.0) - 0.5, noise2(pos.zx/90.0 + 31.7) - 0.5);
    if (dot(slope, dir.xz) < dir.y) slope = -slope; // (this side of the wave is hidden)
    vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
    vec3 R = reflect(dir, N);
    R.y = max(abs(R.y), 0.01);
    R = normalize(R);
    float fresnel = 0.02 + 0.98*pow(1.0 - clamp(-dot(dir, N), 0.0, 1.0), 5.0);
    vec3 glint = uSunLight*sunTransmittance(pos)*60.0*smoothstep(0.997, 0.9995, dot(R, uSunDir));
    vec3 reflected = coneRadiance(pos, R, 0.03, 0.5) + glint;
#if defined(HAS_STRUCTURE) && !defined(HAS_MODEL)
    // (buildings along the shore)
    float t;
    ivec3 cell;
    vec3 normal;
    if (R.y < 0.3 && traceStructure(fromCenter(pos), R, 400.0, t, cell, normal)) reflected = 0.25*skyRadiance(vec3(0.0, 1.0, 0.0));
#endif
    return fresnel*reflected + (1.0 - fresnel)*vec3(0.010, 0.030, 0.036)*E/PI_;
}

// Find what the camera sees before the given distance, or the ground there. Returns false if there is nothing but sky
#ifdef HAS_STRUCTURE
// This also finds which of the lights reach it. All of the rays are traced from one place in the program, because compilers write out the whole of every
// function again for each place which calls it, and then take far longer
bool findSurface(in vec3 pos, in vec3 dir, in float tg, out float t, out Surface surface, out Light light)
{
    const int CAMERA = 0, SUN = 1, FIREBALL = 2;
    t = tg;
    surface = Surface(vec3(0.0, 1.0, 0.0), vec3(0.0), vec3(0.0), 0.0, 0.0, 0.5, 0.0, false);
    light = Light(vec3(0.0), vec3(0.0), false, vec3(0.0), vec3(0.0), 0.0, false);
    vec3 s = fromCenter(pos);
    vec3 d = dir;
    float range = tg;
    for (int ray=ZERO; ray<3; ++ray)
    {
        if (ray == SUN)
        {
            s = fromCenter(light.origin);
            if (!needsSunRay(light, surface.normal)) continue;
            d = uSunDir;
            range = 1.0e5;
        }
        else if (ray == FIREBALL)
        {
            if (!needsFireballRay(light, surface.normal)) break;
            d = light.ray;
            range = light.distance;
        }
        float hit;
        ivec3 cell;
        vec3 normal;
        bool found = traceStructure(s, d, range, hit, cell, normal);
    #ifndef HAS_MODEL
        bool outskirts = false;
        ivec2 lot;
        if (!found && ((ray == CAMERA) ? uAroundWidth > 0.0 : ray == SUN && !onMap(s.xz)))
        {
            float farthest = (ray == CAMERA) ? min(range, min(0.5*uAroundWidth, 0.45*LOT*uResolution.y/uTanHalfFov)) : 400.0;
            outskirts = found = traceOutskirts(s, d, farthest, (ray == CAMERA) ? 120 : 10, hit, lot, normal);
        }
    #endif
        if (ray == SUN) light.sunlit = !found;
        else if (ray == FIREBALL) light.seen = !found;
        else
        {
            if (found) t = hit;
            vec3 p = pos + t*dir;
            if (!found)
            {
                if (tg >= FAR_AWAY || uTransparent) return false;
                surface = groundSurface(p, dir, t);
            }
        #ifndef HAS_MODEL
            else if (outskirts) surface = outskirtsSurface(p, t, lot, normal);
        #endif
            else surface = structureSurface(p, t, cell, normal);
            light = lightAt(p, surface.normal);
        }
    }
    return true;
}
#else
bool findSurface(in vec3 pos, in vec3 dir, in float tg, out float t, out Surface surface)
{
    t = tg;
    if (tg >= FAR_AWAY || uTransparent) return false;
    surface = groundSurface(pos + t*dir, dir, t);
    return true;
}
#endif

// Light leaving a surface towards the camera, given the light falling on it, and the part of that which comes straight from the fireball
vec3 surfaceRadiance(in vec3 pos, in vec3 dir, in Surface surface, in vec3 E, in vec3 facing)
{
    vec3 L = surface.albedo*E/PI_;
#ifdef HAS_STRUCTURE
    if (surface.window > 0.0) L = mix(L, windowRadiance(pos, dir, E, facing, surface), surface.window);
#endif
    if (surface.water > 0.0) L = mix(L, waterRadiance(pos, dir, E), surface.water);
    return L + surface.emission;
}

// Ranges of distant mountains, as silhouettes which fade into the haze
vec3 addMountains(in vec3 L, in vec3 dir)
{
    float azimuth = atan(dir.z, dir.x);
    vec3 haze = horizonRadiance(dir);
    float edge = 2.0*uTanHalfFov/uResolution.y; // (the height of a pixel)
    for (int range=2; range>=0; --range)
    {
        float r = float(range);
        float x = azimuth*(5.0 + 3.0*r) + 31.7*r + 4.0;
        float ridge = 0.0;
        float a = 0.5;
        for (int n=ZERO; n<7; ++n) { ridge += a*noise1(x); x = 2.17*x + 1.3; a *= 0.48; }
        float height = (0.018 + 0.014*r)*smoothstep(0.25, 0.85, ridge)*(0.6 + 0.4*sin(azimuth*2.0 + 2.1*r));
        float cover = smoothstep(-edge, edge, height - dir.y);
        if (cover <= 0.0) continue;

        // Ridges run down from the top, and face the sun on one side
        vec2 q = vec2(azimuth*(70.0 + 20.0*r) + 7.1*r, dir.y*(420.0 - 90.0*r));
        q.x += 1.3*noise2(0.5*q + 5.0) + 0.5*noise2(1.7*q);
        float facing = 1.6*(noise2(q + vec2(0.25, 0.0)) - noise2(q)) + 0.8*(noise2(2.7*q + vec2(0.3, 0.0)) - noise2(2.7*q));
        vec2 side = normalize(vec2(-dir.z, dir.x));
        float cosine = clamp(0.35*uSunDir.y - 0.45*dot(uSunDir.xz, normalize(dir.xz)) + 2.2*facing*dot(uSunDir.xz, side), 0.0, 1.0);
        vec3 rock = 0.55*uGroundColor*(uSunLight*cosine + PI_*skyRadiance(vec3(0.0, 1.0, 0.0)))/PI_;
        L = mix(L, mix(rock, haze, 0.50 + 0.15*r), cover);
    }
    return L;
}

/////////////////////////////// main ///////////////////////////////

void main()
{
    vec3 dir = cameraRay();
    vec3 pos = uCamPos;
    vec3 L = vec3(0.0);
    float t = FAR_AWAY;
    Surface surface;
    bool solid = false;

    float tg = FAR_AWAY;
    bool ground = uGround && traceGround(fromCenter(pos), dir, 2.0e5, tg);
    if (!ground) tg = (uGround && dir.y < 0.0) ? min(2.0e5, (uVolMin.y - pos.y)/dir.y) : FAR_AWAY;
#ifdef HAS_STRUCTURE
    Light light;
    solid = findSurface(pos, dir, tg, t, surface, light);
#else
    solid = findSurface(pos, dir, tg, t, surface);
#endif
    if (!solid) t = FAR_AWAY;
    float t0, t1, tc;
    if (intersectBox(pos, dir, uVolMin, uVolMax, t0, t1) && traceCollider(pos, dir, max(t0, 0.0), min(t1, t), tc))
    {
        t = tc;
        L = colliderRadiance(pos + t*dir, dir);
    }
    else if (solid)
    {
        vec3 p = pos + t*dir;
        vec3 facing = vec3(0.0);
#ifdef HAS_STRUCTURE
        vec3 E = cityIrradiance(light, surface.normal, facing);
#else
        vec3 E = uSunLight*max(0.0, dot(surface.normal, uSunDir))*sunTransmittance(p)*sunThroughClouds(p)*(behindHill(fromCenter(p)) ? 0.0 : 1.0)
               + textureLod(ground_sampler, groundToMap(p.xz), 0.0).rgb;
#endif
        L = surfaceRadiance(p, dir, surface, E, facing);
    }

    if (t < FAR_AWAY)
    {
        vec3 Tr = airTransmittance(pos, dir, t);
        L = L*Tr + horizonRadiance(dir)*(1.0 - Tr);
    }
    else if (!uTransparent)
    {
        L = skyRadiance(dir);
#ifdef HAS_STARS
        L += starlight(dir);
#endif
        if (uAtmosphere)
        {
            L = addClouds(L, pos, dir);
            L += 400.0*uSunLight*smoothstep(0.999985, 0.999991, dot(dir, uSunDir))*exp(-6.0*cloudThickness(pos.xz + (CLOUD_HEIGHT - pos.y)/max(0.01, dir.y)*dir.xz, 10.0));
        }
        if (uMountains) L = addMountains(L, dir);
    }
    if (any(isnan(L))) L = vec3(0.0);
    scene_out = vec4(clamp(L, vec3(0.0), vec3(6.0e4)), t);
}
`,

'render-shadow': `
// Optical depth between each voxel of the light grid and the sun.
// The steps grow with distance, while sampling coarser mips to match, so that only a few dozen are needed.
// The last channel leaves out the nearest voxel, so that it shows which parts of the surface of a dense cloud are in the sun.

uniform ivec3 uLightN;
uniform sampler3D extinction_sampler;

void kernel(in ivec3 X, out vec4 depth_out)
{
    vec3 uvw = (vec3(X) + 0.5)/vec3(uLightN);
    vec3 pos = fromVolume(uvw);
    float smallest = uDL*float(uN.x)/float(uLightN.x);
    float t0, t1;
    intersectBox(pos, uSunDir, uVolMin, uVolMax, t0, t1);
    vec3 depth = vec3(0.0);
    float beyond = 0.0;
    float t = 0.0;
    for (int n=ZERO; n<64; ++n)
    {
        float h = smallest*sizeAlong(toVolume(pos + t*uSunDir), uSunDir);
        float dt = max(h, 0.12*t);
        float lod = log2(dt/h);
        dt = min(dt, t1 - t);
        if (dt <= 0.0) break;
        vec3 q = toVolume(pos + (t + 0.5*dt)*uSunDir);
        vec3 step_ = dt*textureLod(extinction_sampler, q, lod).rgb;
        depth += step_;
        if (n > 0) beyond += dot(step_, vec3(1.0/3.0));
        t += dt;
    }
    depth_out = vec4(depth, beyond);
}
`,

'render-sky': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Tabulates the radiance of a clear sky, for unit irradiance from the sun at the top of the atmosphere.
//
// This integrates single scattering by air molecules (Rayleigh), haze (Mie), and absorption by ozone, along each line of sight.
// Higher orders of scattering are approximated by repeating this with progressively weaker and more
// isotropic scattering and extinction, as in "Oz: The Great and Volumetric", Wrenninge et al. (2013).
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform float uSunElevation;
uniform float uTurbidity;    // amount of haze, relative to clear air
uniform float uHeight;       // of the camera, in meters

in vec2 vTexCoord;
layout(location = 0) out vec4 sky_out;

const float PI_ = 3.141592653589793;
const float EARTH_RADIUS      = 6.360e6;
const float ATMOSPHERE_RADIUS = 6.460e6;
const vec3 RAYLEIGH = vec3(5.802, 13.558, 33.100)*1.0e-6;
const vec3 OZONE    = vec3(0.650,  1.881,  0.085)*1.0e-6;
const float MIE_SCATTERING = 3.996e-6;
const float MIE_EXTINCTION = 4.440e-6;

// Relative densities of air, haze and ozone
vec3 densities(in float altitude)
{
    return vec3(exp(-altitude/8.0e3), uTurbidity*exp(-altitude/1.2e3), max(0.0, 1.0 - abs(altitude - 25.0e3)/15.0e3));
}

vec3 extinction(in vec3 d) { return d.x*RAYLEIGH + d.y*MIE_EXTINCTION + d.z*OZONE; }

// Distance to a sphere centered on the origin, or a negative number
float intersectSphere(in vec3 p, in vec3 dir, in float radius, in bool inside)
{
    float b = dot(p, dir);
    float c = dot(p, p) - radius*radius;
    float d = b*b - c;
    if (d < 0.0) return -1.0;
    return inside ? -b + sqrt(d) : -b - sqrt(d);
}

vec3 opticalDepth(in vec3 p, in vec3 dir)
{
    float dt = intersectSphere(p, dir, ATMOSPHERE_RADIUS, true)/20.0;
    vec3 depth = vec3(0.0);
    for (int n=0; n<20; ++n)
        depth += dt*extinction(densities(length(p + (float(n) + 0.5)*dt*dir) - EARTH_RADIUS));
    return depth;
}

void main()
{
    float azimuth = PI_*vTexCoord.x;
    float elevation = 0.5*PI_*vTexCoord.y*vTexCoord.y;
    vec3 dir = vec3(cos(elevation)*cos(azimuth), sin(elevation), cos(elevation)*sin(azimuth));
    vec3 sun = vec3(cos(uSunElevation), sin(uSunElevation), 0.0);
    float mu = dot(dir, sun);

    vec3 eye = vec3(0.0, EARTH_RADIUS + uHeight, 0.0);
    float tmax = intersectSphere(eye, dir, ATMOSPHERE_RADIUS, true);
    vec3 L = vec3(0.0);
    vec3 depth = vec3(0.0);
    const int STEPS = 40;
    float t = 0.0;
    for (int n=ZERO; n<STEPS; ++n)
    {
        float s = float(n + 1)/float(STEPS);
        float tnext = tmax*s*s;
        float dt = tnext - t;
        vec3 p = eye + (t + 0.5*dt)*dir;
        vec3 d = densities(length(p) - EARTH_RADIUS);
        vec3 sigma = extinction(d);
        vec3 pathDepth = depth + 0.5*dt*sigma;
        float ground = intersectSphere(p, sun, EARTH_RADIUS, false);
        vec3 sunDepth = (ground > 0.0) ? vec3(1.0e3) : opticalDepth(p, sun);

        float strength = 1.0;
        for (int order=0; order<4; ++order)
        {
            float g = 0.8*strength;
            float mie = (1.0 - g*g)/(4.0*PI_*pow(1.0 + g*g - 2.0*g*mu, 1.5));
            float rayleigh = mix(1.0/(4.0*PI_), 3.0*(1.0 + mu*mu)/(16.0*PI_), strength);
            L += strength*dt*(d.x*RAYLEIGH*rayleigh + d.y*MIE_SCATTERING*mie)*exp(-strength*(sunDepth + pathDepth));
            strength *= 0.5;
        }
        depth += dt*sigma;
        t = tnext;
    }
    sky_out = vec4(L, 1.0);
}
`,

'render-soil': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// A pattern for the surface of the ground, which repeats seamlessly: soil, stones and bushes. This is drawn once, then looked up at several
// scales (see groundSurface, in render-scene.glsl). Graphics cards can average it over the long thin area seen by a pixel close to the horizon.
//////////////////////////////////////////////////////////////////////////////////////////////////////

in vec2 vTexCoord;
layout(location = 0) out vec4 soil_out;  // lightness of the soil, fraction covered by bushes, and slope in each direction (all from 0 to 1)

float hash(in ivec2 cell, in int period, in uint seed)
{
    // PCG, see "Hash Functions for GPU Rendering", Jarzynski & Olano (2020)
    uvec2 q = uvec2((cell % period + period) % period);
    uint state = (q.x + 1024u*q.y + seed*1048576u)*747796405u + 2891336453u;
    uint w = ((state >> ((state >> 28u) + 4u)) ^ state)*277803737u;
    return float(((w >> 22u) ^ w) >> 8u)/16777216.0;
}

float noise(in vec2 p, in int period, in uint seed)
{
    ivec2 i = ivec2(floor(p));
    vec2 f = p - vec2(i);
    f = f*f*f*(f*(f*6.0 - 15.0) + 10.0);
    return mix(mix(hash(i, period, seed), hash(i + ivec2(1, 0), period, seed), f.x), mix(hash(i + ivec2(0, 1), period, seed), hash(i + ivec2(1, 1), period, seed), f.x), f.y);
}

float bumps(in vec2 uv)
{
    float sum = 0.0;
    float amplitude = 0.5;
    int period = 6;
    for (int n=ZERO; n<7; ++n)
    {
        sum += amplitude*noise(uv*float(period), period, uint(n));
        amplitude *= 0.55;
        period = 2*period + 1;
    }
    return sum; // (about 1.1 at most)
}

// Scattered bushes of two sizes. Returns how high this is above the ground, relative to the tallest
float plants(in vec2 uv)
{
    float ragged = 1.0 + 0.9*(noise(uv*179.0, 179, 24u) - 0.5) + 0.5*(noise(uv*431.0, 431, 25u) - 0.5);
    float highest = 0.0;
    for (int n=ZERO; n<18; ++n)
    {
        int period = (n < 9) ? 17 : 29;
        uint seed = (n < 9) ? 20u : 30u;
        vec2 p = uv*float(period);
        ivec2 cell = ivec2(floor(p)) + ivec2(n % 3, (n/3) % 3) - 1;
        if (hash(cell, period, seed) > ((n < 9) ? 0.75 : 0.5)) continue;
        float size = hash(cell, period, seed + 3u);
        float radius = mix(0.10, 0.34, size*sqrt(size));
        float r = length(p - vec2(cell) - vec2(hash(cell, period, seed + 1u), hash(cell, period, seed + 2u)))/(radius*ragged);
        highest = max(highest, ((n < 9) ? 1.0 : 0.7)*radius/0.34*sqrt(max(0.0, 1.0 - r*r)));
    }
    return highest;
}

void main()
{
    // (in one loop, since compilers write out everything again for each place which uses it)
    const float E = 1.0/1024.0;
    vec2 here = vec2(0.0), sideways = vec2(0.0), upwards = vec2(0.0);
    for (int n=ZERO; n<5; ++n)
    {
        vec2 offset = (n == 1) ? vec2(E, 0.0) : (n == 2) ? vec2(-E, 0.0) : (n == 3) ? vec2(0.0, E) : (n == 4) ? vec2(0.0, -E) : vec2(0.0);
        vec2 height = vec2(bumps(vTexCoord + offset), plants(vTexCoord + offset));
        if (n == 0) here = height;
        else if (n < 3) sideways += sign(offset.x)*height/(2.0*E);
        else upwards += sign(offset.y)*height/(2.0*E);
    }
    vec2 slope = (here.y > 0.0) ? 0.035*vec2(sideways.y, upwards.y) : 0.02*vec2(sideways.x, upwards.x);
    float stones = smoothstep(0.80, 0.86, noise(vTexCoord*211.0, 211, 11u))*smoothstep(0.45, 0.6, noise(vTexCoord*13.0, 13, 12u));
    soil_out = vec4(clamp(here.x/1.1 + 0.25*stones, 0.0, 1.0), smoothstep(0.0, 0.25, here.y), clamp(0.5 + 0.25*slope, 0.0, 1.0));
}
`,

'render-sparks-vertex': `
// Sparks (see js/sparks.js). Each instance is a small quad around the streak which one of them leaves on the film while the shutter is open
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D paths_sampler;   // one row for each fragment: when it sets off, how long it lasts for, and its radius; its color, and how much redder that becomes; then points along its path
uniform sampler2D scene_sampler;   // distance to whatever solid thing the camera sees, in the alpha channel
uniform sampler2D gas_sampler;     // the same for the gas, but negative
uniform vec2  uImageSize;          // size of these two, in pixels
uniform int   uFirst;              // number of the first fragment to draw
uniform int   uEach;               // number of instances for each: itself, and the sparks which it sheds
uniform float uTime;
uniform float uShutter;            // how long the shutter is open for
uniform float uHidden;             // how far into the gas they can still be seen
uniform vec3  uOrigin;             // center of the floor
uniform vec3  uWind;

uniform vec2  uResolution;
uniform vec3  uCamPos;
uniform vec3  uCamDir;
uniform vec3  uCamX;
uniform vec3  uCamY;
uniform float uTanHalfFov;
uniform vec3  uAirScattering;
uniform float uHazeExtinction;

uniform float uGlow;               // (see Sparks.defaults)
uniform float uSparkGlow;
uniform float uSparkSize;
uniform vec3  uSparkColor;
uniform vec2  uLasts;
uniform float uSpeed;
uniform float uKeeps;
uniform float uDrag;
uniform float uFalls;
uniform float uGlitter;

flat out vec3  vLight;
flat out vec4  vEnds;              // of the streak, in pixels
flat out float vRadius;

const int SAMPLES = 24;
const int HEADER = 2;

vec4 random4(in ivec2 seed)
{
    uvec4 v = uvec4(seed.x, seed.y, seed.x + 5531*seed.y, 77)*1664525u + 1013904223u;
    v.x += v.y*v.w; v.y += v.z*v.x; v.z += v.x*v.y; v.w += v.y*v.z;
    v ^= v >> 16u;
    v.x += v.y*v.w; v.y += v.z*v.x; v.z += v.x*v.y; v.w += v.y*v.z;
    return vec4(v >> 8u)/16777216.0;
}

// Where a fragment is after a given fraction of its life, and how strongly it is burning
vec4 pathAt(in int piece, in float fraction)
{
    float f = clamp(fraction, 0.0, 1.0);
    int i = min(int(sqrt(f)*float(SAMPLES - 1)), SAMPLES - 2);
    vec2 t = vec2(i, i + 1)/float(SAMPLES - 1);
    t *= t;
    return mix(texelFetch(paths_sampler, ivec2(HEADER + i, piece), 0), texelFetch(paths_sampler, ivec2(HEADER + i + 1, piece), 0), clamp((f - t.x)/(t.y - t.x), 0.0, 1.0));
}

// Pixel coordinates, and the distance in front of the camera
vec3 project(in vec3 p)
{
    vec3 d = p - uCamPos;
    float z = dot(d, uCamDir);
    vec2 ndc = vec2(dot(d, uCamX)*uResolution.y/uResolution.x, dot(d, uCamY))/(uTanHalfFov*max(1.0e-3, z));
    return vec3((0.5*ndc + 0.5)*uResolution, z);
}

void main()
{
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // (out of sight)
    vLight = vec3(0.0);
    vEnds = vec4(0.0);
    vRadius = 1.0;

    int piece = uFirst + gl_InstanceID/uEach;
    int n = gl_InstanceID % uEach;
    vec4 when = texelFetch(paths_sampler, ivec2(0, piece), 0);
    vec4 color = texelFetch(paths_sampler, ivec2(1, piece), 0);
    float age = uTime - when.x;
    float life = when.y;
    float radius = when.z;
    if (age <= 0.0) return;

    vec3 a, b, light;
    if (n == 0)
    {
        // The fragment itself
        float before = max(0.0, age - uShutter);
        if (before >= life) return;
        vec4 p = pathAt(piece, before/life), q = pathAt(piece, age/life);
        a = p.xyz;
        b = q.xyz;
        float bright = random4(ivec2(piece, 0)).x; // (those made of hot metal are not all as hot)
        light = uGlow*max(p.w, q.w)*mix(1.0, 0.15 + 1.5*bright*bright, color.a)*color.rgb*mix(vec3(1.0), vec3(1.0, 0.50, 0.25), color.a*min(1.0, age/life));
    }
    else
    {
        // A spark which it shed somewhere along its way
        vec4 r = random4(ivec2(piece, n));
        vec4 s = random4(ivec2(piece + 7919, n));
        float shed = (float(n - 1) + r.x)/float(uEach - 1)*life;
        float old = age - shed;
        float lasts = mix(uLasts.x, uLasts.y, r.y*r.y);
        if (old <= 0.0 || old >= lasts) return;
        float dt = 0.02*life;
        vec4 start = pathAt(piece, shed/life);
        vec3 velocity = uKeeps*(pathAt(piece, (shed + dt)/life).xyz - start.xyz)/dt;
        float y = 2.0*r.z - 1.0, angle = 6.2831853*r.w;
        velocity += uSpeed*(0.3 + 1.2*s.x)*vec3(sqrt(1.0 - y*y)*vec2(cos(angle), sin(angle)), y).xzy;
        vec3 final = uWind - vec3(0.0, uFalls*(0.5 + s.y), 0.0);
        float before = max(0.0, old - uShutter);
        a = start.xyz + final*before + (velocity - final)*(1.0 - exp(-uDrag*before))/uDrag;
        b = start.xyz + final*old + (velocity - final)*(1.0 - exp(-uDrag*old))/uDrag;
        float f = old/lasts;
        float flicker = mix(1.0, 2.2*pow(random4(ivec2(piece*131 + n, int(floor(uTime*24.0 + 9.0*s.z)))).x, 3.0), uGlitter);
        light = uSparkGlow*(0.4 + 1.2*s.w)*min(1.0, 2.0*start.w)*(1.0 - f*f)*flicker*uSparkColor*mix(vec3(1.0), vec3(1.0, 0.45, 0.22), f);
        radius *= uSparkSize;
    }
    a += uOrigin;
    b += uOrigin;
    if (max(a.y, b.y) < uOrigin.y) return;

    // Is it in front of everything else?
    vec3 p = project(a), q = project(b);
    if (min(p.z, q.z) < 0.02) return;
    ivec2 texel = ivec2(q.xy/uResolution*uImageSize);
    if (any(lessThan(texel, ivec2(0))) || any(greaterThanEqual(texel, ivec2(uImageSize)))) return;
    float distance = length(b - uCamPos);
    if (texelFetch(scene_sampler, texel, 0).a < distance) return;
    float gas = texelFetch(gas_sampler, texel, 0).a;
    if (gas < 0.0) light *= exp(-max(0.0, distance + gas)/uHidden);
    light *= exp(-distance*(uAirScattering + uHazeExtinction));

    // Those which are smaller than a pixel are fainter instead
    float pixels = radius*uResolution.y/(2.0*uTanHalfFov*q.z);
    vRadius = max(0.85, pixels);
    vLight = light*min(1.0, pixels/vRadius);
    vEnds = vec4(p.xy, q.xy);

    vec2 along = q.xy - p.xy;
    along = (dot(along, along) > 1.0e-4) ? normalize(along) : vec2(1.0, 0.0);
    vec2 corner = vec2((gl_VertexID & 1) == 0 ? -1.0 : 1.0, (gl_VertexID & 2) == 0 ? -1.0 : 1.0);
    vec2 pixel = ((corner.x < 0.0) ? p.xy : q.xy) + 2.0*vRadius*(corner.x*along + corner.y*vec2(-along.y, along.x));
    gl_Position = vec4(2.0*pixel/uResolution - 1.0, 0.0, 1.0);
}
`,

'render-sparks': `
// The streak left by a spark (see render-sparks-vertex.glsl)

flat in vec3  vLight;
flat in vec4  vEnds;
flat in float vRadius;
layout(location = 0) out vec4 light_out;

void main()
{
    vec2 p = gl_FragCoord.xy - vEnds.xy;
    vec2 along = vEnds.zw - vEnds.xy;
    vec2 d = p - along*clamp(dot(p, along)/max(1.0e-4, dot(along, along)), 0.0, 1.0);
    light_out = vec4(vLight*exp(-2.0*dot(d, d)/(vRadius*vRadius)), 0.0);
}
`,

'render-structure': `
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
`,

'render-tonemap': `
// Combine the image with the bloom, apply the exposure, and convert to display colors

in vec2 vTexCoord;
layout(location = 0) out vec4 color_out;

uniform sampler2D image_sampler;
uniform sampler2D bloom_sampler;
uniform sampler2D exposure_sampler;
uniform float uBloom;
uniform bool  uAutoExposure;
uniform bool  uFilmic;
uniform float uExposure;     // in stops
uniform float uInvGamma;
uniform float uSaturation;
uniform float uContrast;
uniform bool  uTransparent;  // is there no background? (then the result has an alpha channel)

// The AgX transform by Troy Sobotka, in the polynomial form fitted by Benjamin Wrensch (MIT license).
// Intensely bright colors such as those of fire gracefully approach white, rather than turning into flat saturated patches.
vec3 agx(in vec3 c)
{
    const mat3 inset = mat3(0.842479062253094,  0.0423282422610123, 0.0423756549057051,
                            0.0784335999999992, 0.878468636469772,  0.0784336,
                            0.0792237451477643, 0.0791661274605434, 0.879142973793104);
    c = log2(max(inset*c, vec3(1.0e-10)));
    c = clamp((c + 12.47393)/(4.026069 + 12.47393), 0.0, 1.0);
    vec3 c2 = c*c;
    vec3 c4 = c2*c2;
    return 15.5*c4*c2 - 40.14*c4*c + 31.96*c4 - 6.868*c2*c + 0.4298*c2 + 0.1191*c - 0.00232;
}

vec3 agxOutset(in vec3 c)
{
    const mat3 outset = mat3( 1.19687900512017,   -0.0528968517574562, -0.0529716355144438,
                             -0.0980208811401368,  1.15190312990417,   -0.0980434501171241,
                             -0.0990297440797205, -0.0989611768448433,  1.15107367264116);
    return outset*c;
}

void main()
{
    vec4 image = texture(image_sampler, vTexCoord);
    vec3 c = image.rgb;
    if (uBloom > 0.0) c = mix(c, texture(bloom_sampler, vTexCoord).rgb, uBloom);

    if (uFilmic)
    {
        float exposure = uExposure;
        if (uAutoExposure) exposure += log2(0.18) - texelFetch(exposure_sampler, ivec2(0), 0).x/log(2.0);
        c = agx(c*exp2(exposure));
        c = pow(max(c, vec3(0.0)), vec3(uContrast));
        float Y = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = agxOutset(Y + uSaturation*(c - Y));
    }
    else
    {
        c = exp2(uExposure)*pow(c, vec3(uInvGamma));
        c = c/(1.0 + c);
        float mean = (c.r + c.g + c.b)/3.0;
        vec3 d = c - mean;
        c = mean + sign(d)*pow(abs(d), vec3(1.0/uSaturation));
    }

    // Light which the volume gives out also has to cover the background somewhat, or it would be lost
    if (uTransparent)
    {
        c = clamp(c, 0.0, 1.0);
        float alpha = clamp(max(image.a, max(c.r, max(c.g, c.b))), 0.0, 1.0);
        color_out = vec4(c/max(alpha, 1.0e-3), alpha);
        return;
    }

    // Dither, to hide the steps between display levels in smooth gradients
    float noise = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    color_out = vec4(c + (noise - 0.5)/255.0, 1.0);
}
`,

'render-upsample': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Builds up a detailed image while everything is moving.
//
// There is only time to take a few samples for each new image, and they are noisy. So they are spread out on a coarser grid of pixels, which is shifted
// slightly each time. This combines them with the previous result, after moving that to allow for the motion of the camera and the gas. If it no longer
// agrees with the new samples nearby, it is brought into their range. (See "A Survey of Temporal Antialiasing Techniques", Yang, Liu & Salvi, 2020)
//
// The light and the finest details only change when a new timestep has been worked out. On a slow machine there can be many images before the next one,
// so these changes are spread out over all of them.
//////////////////////////////////////////////////////////////////////////////////////////////////////

layout(location = 0) out vec4 result_out; // the color, and how many samples went into it (up to a limit, and negative for gas)

uniform sampler2D image_sampler;     // the new samples, and the distance to what they show (negative if that is gas)
uniform sampler2D history_sampler;   // the previous result
uniform sampler2D exposure_sampler;
uniform bool  uAutoExposure;
uniform float uExposure;
uniform vec2  uImageSize;            // in pixels
uniform vec2  uOutputSize;
uniform vec2  uJitter;               // where the new samples are within their pixels
uniform bool  uKeep;                 // is the previous result any use?

uniform vec3  uCamPos;               // the camera, now and for the previous result
uniform vec3  uCamDir;
uniform vec3  uCamX;
uniform vec3  uCamY;
uniform float uTanHalfFov;
uniform vec3  uOldPos;
uniform vec3  uOldDir;
uniform vec3  uOldX;
uniform vec3  uOldY;
uniform float uOldTanHalfFov;

uniform float uMoved;                // time simulated since then, in timesteps
uniform float uFade;                 // how much of the change due to the last timestep is still to come
uniform sampler3D motion_sampler;    // how the gas moves (see render-volume.glsl)
uniform float uBehind;
uniform vec3  uOldVolMin;
uniform float uOldDL;

// Average in a space where the brightest samples do not count for more than what can be seen of them, and with the brightness separate from the hue
float gain;
vec3 squash(in vec3 c)
{
    c /= 1.0 + gain*max(c.r, max(c.g, c.b));
    return vec3(0.25*(c.r + c.b) + 0.5*c.g, 0.5*(c.r - c.b), 0.5*c.g - 0.25*(c.r + c.b));
}
vec3 unsquash(in vec3 c)
{
    c = max(vec3(0.0), vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z));
    return c/max(1.0e-4, 1.0 - gain*max(c.r, max(c.g, c.b)));
}

// Sharper than bilinear interpolation (this is a Catmull-Rom spline, without its corners, see "Filmic SMAA", Jimenez, 2016)
vec4 sampleHistory(in vec2 x)
{
    vec2 center = floor(x - 0.5) + 0.5;
    vec2 f = x - center;
    vec2 w0 = f*(-0.5 + f*(1.0 - 0.5*f));
    vec2 w1 = 1.0 + f*f*(-2.5 + 1.5*f);
    vec2 w2 = f*(0.5 + f*(2.0 - 1.5*f));
    vec2 w3 = f*f*(-0.5 + 0.5*f);
    vec2 w12 = w1 + w2;
    vec2 a = (center - 1.0)/uOutputSize, b = (center + w2/w12)/uOutputSize, c = (center + 2.0)/uOutputSize;
    vec4 sum = textureLod(history_sampler, vec2(b.x, a.y), 0.0)*w12.x*w0.y + textureLod(history_sampler, vec2(a.x, b.y), 0.0)*w0.x*w12.y +
               textureLod(history_sampler, b, 0.0)*w12.x*w12.y + textureLod(history_sampler, vec2(c.x, b.y), 0.0)*w3.x*w12.y +
               textureLod(history_sampler, vec2(b.x, c.y), 0.0)*w12.x*w3.y;
    return vec4(max(vec3(0.0), sum.rgb/(w12.x*(w0.y + w12.y + w3.y) + (w0.x + w3.x)*w12.y)), texelFetch(history_sampler, ivec2(x), 0).a);
}

void main()
{
    float stops = uExposure;
    if (uAutoExposure) stops += log2(0.18) - texelFetch(exposure_sampler, ivec2(0), 0).x/log(2.0);
    gain = exp2(stops);

    // The new samples around here
    vec2 ratio = uOutputSize/uImageSize;
    vec2 p = gl_FragCoord.xy/ratio;
    ivec2 center = ivec2(floor(p - uJitter + 0.5));
    ivec2 last = ivec2(uImageSize) - 1;
    float depth = texelFetch(image_sampler, clamp(center, ivec2(0), last), 0).a;
    bool gas = (depth < 0.0);
    vec3 mean = vec3(0.0), square = vec3(0.0), close = vec3(0.0);
    float total = 0.0, weight = 0.0;
    for (int j=-1; j<=1; ++j)
        for (int i=-1; i<=1; ++i)
        {
            ivec2 q = center + ivec2(i, j);
            vec4 s = texelFetch(image_sampler, clamp(q, ivec2(0), last), 0);
            vec3 c = squash(s.rgb);
            vec2 d = vec2(q) + uJitter - p;
            float w = exp(-1.5*dot(d, d));
            mean += w*c;
            square += w*c*c;
            total += w;

            // Only those which are really within this pixel, or nearly, are added to the result. (Gas is noisier, and not so sharp)
            d *= gas ? min(ratio, vec2(1.3)) : ratio;
            w = exp(-2.0*dot(d, d));
            close += w*c;
            weight += w;
        }
    mean /= total;
    vec3 deviation = sqrt(max(vec3(0.0), square/total - mean*mean));

    // Where was this before?
    float aspect = uOutputSize.x/uOutputSize.y;
    vec2 ndc = 2.0*gl_FragCoord.xy/uOutputSize - 1.0;
    vec3 x = uCamPos + abs(depth)*normalize(uCamDir + uTanHalfFov*(ndc.x*aspect*uCamX + ndc.y*uCamY));
    if (gas && uMoved > 0.0)
    {
        vec3 uvw = toVolume(x);
        vec3 motion = textureLod(motion_sampler, uvw - uBehind*textureLod(motion_sampler, uvw, 0.0).xyz/vec3(uN), 0.0).xyz;
        x = uOldVolMin + (trueScale(uvw*vec3(uN) + uMoved*motion) + GRID_CENTER*uL/uDL)*uOldDL;
    }
    x -= uOldPos;
    float z = dot(x, uOldDir);
    vec2 before = (0.5 + 0.5*vec2(dot(x, uOldX)/aspect, dot(x, uOldY))/(max(z, 1.0e-6)*uOldTanHalfFov))*uOutputSize;

    vec3 result = vec3(0.0);
    float known = 0.0, count = 0.0;
    if (uKeep && z > 0.0 && all(greaterThan(before, vec2(0.0))) && all(lessThan(before, uOutputSize)))
    {
        vec2 motion = before - gl_FragCoord.xy;
        vec4 history = (dot(motion, motion) < 0.01) ? texelFetch(history_sampler, ivec2(gl_FragCoord.xy), 0) : sampleHistory(before);
        vec3 previous = squash(history.rgb) - mean;
        vec3 range = deviation*(1.0 + 4.0*uFade) + 0.003 + 0.03*uFade;
        vec3 outside = abs(previous)/range;
        float excess = max(1.0, max(outside.x, max(outside.y, outside.z)));
        result = mean + previous/excess;
        known = min(abs(history.a), 16.0)/excess;
        if (gas != (history.a < 0.0)) known *= 0.3;
        count = min(known, max(gas ? 4.0 : 8.0, 1.2*uFade/max(0.05, 1.0 - uFade)));
    }

    // Until there are enough, make up the rest from further away
    float missing = max(0.0, 0.5 - count - weight);
    result = (result*count + close + mean*missing)/(count + weight + missing);
    result_out = vec4(min(unsquash(result), vec3(6.0e4)), gas ? -known - weight : known + weight);
    if (any(isnan(result_out))) result_out = vec4(0.0);
}
`,

'render-view': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Shared by the passes which draw the image (render-scene and render-volume): the camera, and the air between it and whatever it sees
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform vec2  uResolution;
uniform vec3  uCamPos;
uniform vec3  uCamDir;
uniform vec3  uCamX;
uniform vec3  uCamY;
uniform float uTanHalfFov;
uniform int   uSampleIndex;
uniform vec2  uJitter;             // where to take the sample within each pixel, or negative to choose at random
uniform bool  uTransparent;        // leave out the background, and store the opacity of the volume

uniform vec3  uAirScattering;      // extinction by the air at the ground, for each color, per meter
uniform float uHazeExtinction;     // the same for haze (both are zero if there is none)

uint rngState;

float rand()
{
    // PCG, see "Hash Functions for GPU Rendering", Jarzynski & Olano (2020)
    rngState = rngState*747796405u + 2891336453u;
    uint w = ((rngState >> ((rngState >> 28u) + 4u)) ^ rngState)*277803737u;
    w = (w >> 22u) ^ w;
    return float(w >> 8u)/16777216.0;
}

// A random number for this pixel which is as different as possible from those of its neighbors, and from the last few images. So the
// noise cancels out when they are averaged (see "Next Generation Post Processing in Call of Duty: Advanced Warfare", Jimenez, 2014)
vec2 dithers() // (two of them, which are independent)
{
    vec2 p = floor(gl_FragCoord.xy) + 5.588238*float(uSampleIndex % 64);
    return fract(52.9829189*fract(vec2(dot(p, vec2(0.06711056, 0.00583715)), dot(p, vec2(0.00583715, 0.06711056)))));
}

float dither() { return dithers().x; }

// Direction of the ray through this pixel. It is jittered for antialiasing (in the same way by both passes)
vec3 cameraRay()
{
    rngState = (uint(gl_FragCoord.x)*1973u + uint(gl_FragCoord.y)*9277u + uint(uSampleIndex)*26699u) | 1u;
    rand();
    vec2 jitter = vec2(rand(), rand());
    if (uJitter.x >= 0.0) jitter = uJitter;
    vec2 ndc = 2.0*(floor(gl_FragCoord.xy) + jitter)/uResolution - 1.0;
    return normalize(uCamDir + uTanHalfFov*(ndc.x*uResolution.x/uResolution.y*uCamX + ndc.y*uCamY));
}

// Integral along part of a ray of something whose density falls off exponentially with height
float column(in float height, in float slope, in float t, in float scale)
{
    float a = slope*t/scale;
    return exp(-max(0.0, height)/scale)*t*(abs(a) < 1.0e-3 ? 1.0 - 0.5*a : (1.0 - exp(-clamp(a, -60.0, 60.0)))/a);
}

// Fraction of light (of each color) which gets through the air between two points. The air thins out with height, and the haze sooner
vec3 airTransmittance(in vec3 pos, in vec3 dir, in float t)
{
    float height = pos.y - uVolMin.y;
    return exp(-uAirScattering*column(height, dir.y, t, 8.0e3) - uHazeExtinction*column(height, dir.y, t, 1.2e3));
}

// What can be seen through an infinite distance of haze, in a given direction. Nearer things fade towards this
vec3 horizonRadiance(in vec3 dir)
{
    return skyRadiance(normalize(vec3(dir.x, 0.012*length(dir.xz), dir.z)));
}
`,

'render-volume': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Draws the gas: march a ray through the volume for each pixel, in front of what was drawn by render-scene.
//////////////////////////////////////////////////////////////////////////////////////////////////////

layout(location = 0) out vec4 radiance_out;

uniform float uBlend;              // weight of this sample relative to those accumulated so far
uniform bool  uStoreDistance;      // in the last channel (see render-upsample.glsl)
uniform sampler3D motion_sampler;  // where the gas was one timestep ago, in voxels, relative to where it is in the current state,
uniform float uBehind;             // and how long before that to draw it, as a fraction of the timestep
uniform sampler2D radiance_sampler;
uniform sampler2D scene_sampler;   // the radiance of whatever is behind the gas, and its distance

uniform float uVoxel;              // size of the finest voxels, where they are smallest
uniform float uStepSize;           // in units of that
uniform int   uShadowSteps;        // number of extra samples towards the sun at full resolution
uniform float uAnisotropy;
uniform ivec3 uFluenceN;           // resolution of the table of indirect light

// Where the gas which is now at some point will have got to in the current state, as an offset in texture coordinates
vec3 drift(in vec3 uvw)
{
    vec3 offset = -uBehind*textureLod(motion_sampler, uvw, 0.0).xyz/vec3(uN);
    return -uBehind*textureLod(motion_sampler, uvw + offset, 0.0).xyz/vec3(uN);
}

// The table of sunlight is too coarse to contain the shadows which small features cast on each other. So the first part of the way from each point towards
// the sun is done at full resolution instead. This is the length of that part,
float nearby(in vec3 uvw)
{
    return 0.75*uVoxel*sizeAlong(uvw, uSunDir)*(pow(1.8, float(uShadowSteps)) - 1.0)/0.8;
}

// and the fraction of the light which gets through it
vec3 selfShadow(in vec3 pos, in float xi)
{
    vec3 depth = vec3(0.0);
    float t = 0.0;
    float dt = 0.75*uVoxel*sizeAlong(toVolume(pos), uSunDir);
    for (int n=0; n<uShadowSteps; ++n)
    {
        vec3 extinction, scattering, emission;
        evaluateMedium(toVolume(pos + (t + xi*dt)*uSunDir), extinction, scattering, emission);
        depth += dt*extinction;
        t += dt;
        dt *= 1.8;
    }
    return exp(-depth);
}

float meanFluence(in vec3 uvw) { return dot(textureLod(fluence_sampler, uvw, 0.0).rgb, vec3(1.0/3.0)); }

// Indirect light reaching a point, relative to that in the table. The table is too coarse to contain the shading of small features, so look for
// whatever is in the way close by, in the direction from which most of the light comes
float shelter(in vec3 pos, in float xi)
{
    vec3 uvw = toVolume(pos);
    float mean = meanFluence(uvw);
    vec2 e = vec2(1.0, 0.0);
    vec3 n = 1.0/vec3(uFluenceN);
    vec3 change = vec3(meanFluence(uvw + e.xyy*n) - meanFluence(uvw - e.xyy*n), meanFluence(uvw + e.yxy*n) - meanFluence(uvw - e.yxy*n), meanFluence(uvw + e.yyx*n) - meanFluence(uvw - e.yyx*n));
    float steepness = length(change);
    float directed = smoothstep(0.05, 0.6, steepness/max(1.0e-9, mean));
    if (directed < 0.02) return 1.0;
    vec3 dir = normalize(change/voxelSize(uvw*vec3(uN)));
    float depth = 0.0;
    float t = 0.0;
    float dt = 1.2*uVoxel*sizeAlong(uvw, dir);
    for (int i=ZERO; i<4; ++i)
    {
        vec3 extinction, scattering, emission;
        evaluateMedium(toVolume(pos + (t + xi*dt)*dir), extinction, scattering, emission);
        depth += dt*dot(extinction, vec3(1.0/3.0));
        t += dt;
        dt *= 2.0;
    }
    return mix(1.0, 0.15 + 1.6*exp(-0.35*depth), 0.8*directed);
}

void main()
{
    init();
    vec3 dir = cameraRay();
    vec3 pos = uCamPos;
    vec4 behind = texelFetch(scene_sampler, ivec2(gl_FragCoord.xy), 0);

    vec3 L = vec3(0.0);
    vec3 Tr = vec3(1.0);
    float meanDepth = 0.0;
    float meanWeight = 0.0;
    float t0, t1;
    bool hit = intersectBox(pos, dir, uVolMin, uVolMax, t0, t1);
    t0 = max(t0, 0.0);
    t1 = min(t1, behind.a);
    if (hit && t1 > t0)
    {
        float phase = phaseFunction(dot(dir, uSunDir), uAnisotropy);
        float pixel = 1.4*uTanHalfFov/uResolution.y; // (there is no point in steps which are much smaller than this, relative to the distance)
        float h = max(uStepSize*uVoxel*sizeAlong(toVolume(pos + t0*dir), dir), pixel*t0);
        float hLight = uDL*float(uN.x)/float(uLightN.x); // (where the voxels are smallest)
        bool building = (uJitter.x >= 0.0);
        vec2 random = building ? dithers() : vec2(rand(), rand());
        float offset = random.x;
        float t = t0;
        float dt = h*offset;

        // The light which the gas scatters towards us, before taking account of what is in the way close to each point. Finding that out takes much longer
        // than everything else, so it is only done for one point, chosen at random (in proportion to how much it contributes)
        vec3 sunlit = vec3(0.0), skylit = vec3(0.0), chosen = vec3(0.0);
        float total = 0.0;
        float dice = random.y;
        for (int n=ZERO; n<1024; ++n)
        {
            if (t >= t1) break;

            // Take large steps through empty space
            vec3 uvw = toVolume(pos + t*dir);
            float size = sizeAlong(uvw, dir);
            if (textureLod(extinction_sampler, uvw, 3.0).a < 1.0e-5)
            {
                t += 3.0*hLight*size;
                h = max(uStepSize*uVoxel*size, pixel*t);
                dt = h*(building ? offset : rand());
                continue;
            }

            // and fairly large ones through the thin gas inside a fireball, as long as its crust is not too close
            vec3 around = textureLod(extinction_sampler, uvw, 1.0).rgb;
            dt *= clamp(0.06/max(1.0e-6, max(around.x, max(around.y, around.z))*h), 1.0, 4.0);

            dt = min(dt, t1 - t);
            float xi = building ? offset : rand();
            vec3 p = pos + (t + xi*dt)*dir;
            uvw = toVolume(p);
            if (uBehind > 0.0)
            {
                uvw += drift(uvw);
                p = fromVolume(uvw);
            }
            vec3 extinction, scattering, emission;
            evaluateMedium(uvw, extinction, scattering, emission);
            float hidden = crevice;
            float density = max(extinction.x, max(extinction.y, extinction.z));
            if (density + dot(emission, vec3(1.0)) > 0.0)
            {
                vec3 dTr = exp(-extinction*dt);
                vec3 weight = Tr*mix((1.0 - dTr)/max(extinction, vec3(1.0e-12)), vec3(dt), lessThan(extinction*dt, vec3(1.0e-4)));
                L += weight*emission;
                if (max(scattering.x, max(scattering.y, scattering.z)) > 0.0)
                {
                    vec3 sun = weight*scattering*phase*uSunLight*sunTransmittance(p + nearby(uvw)*uSunDir);
                    vec3 sky = weight*scattering*uMultipleScattering*textureLod(fluence_sampler, uvw, 0.0).rgb*exp(-1.5*hidden)/(4.0*PI_);
                    sunlit += sun;
                    skylit += sky;
                    float share = dot(sun + sky, vec3(1.0));
                    total += share;
                    dice = fract(dice + 0.618034);
                    if (dice*total < share) chosen = p;
                }
                float w = dot(Tr*(1.0 - dTr), vec3(1.0)) + 1.0e-6;
                meanDepth += w*t;
                meanWeight += w;
                Tr *= dTr;
                if (max(Tr.x, max(Tr.y, Tr.z)) < 0.005) { Tr = vec3(0.0); break; }
            }
            t += dt;
            h = max(uStepSize*uVoxel*size, pixel*t);

            // Take smaller steps through dense regions to resolve their surfaces, and larger ones once most of the light is blocked
            dt = h*clamp(0.6/max(1.0e-6, density*h), 0.3, 1.0)*mix(3.0, 1.0, max(Tr.x, max(Tr.y, Tr.z)));
        }
        if (total > 1.0e-3*dot(L, vec3(1.0))) L += sunlit*selfShadow(chosen, offset) + skylit*((uShadowSteps > 2) ? shelter(chosen, offset) : 1.0);
    }

    // Haze between the camera and the gas
    vec3 opacity = 1.0 - Tr;
    if (meanWeight > 0.0)
    {
        vec3 clear = airTransmittance(pos, dir, meanDepth/meanWeight);
        L = L*clear + (1.0 - clear)*opacity*horizonRadiance(dir);
    }
    L += Tr*behind.rgb;

    L = clamp(L, vec3(0.0), vec3(6.0e4));
    if (any(isnan(L))) L = vec3(0.0);
    float alpha = (uTransparent && behind.a > 1.0e8) ? dot(opacity, vec3(1.0/3.0)) : 1.0;
    if (uStoreDistance) alpha = (meanWeight > 0.0 && dot(opacity, vec3(1.0/3.0)) > 0.4) ? -min(meanDepth/meanWeight, 6.0e4) : min(behind.a, 6.0e4);
    radiance_out = vec4(L, alpha);
    if (uBlend < 1.0) radiance_out = mix(texelFetch(radiance_sampler, ivec2(gl_FragCoord.xy), 0), radiance_out, uBlend);
}
`,

'sim-activity': `
// In each voxel of the coarse grid: how visible is the gas (i.e. its optical depth, plus its brightness relative to
// daylight)? And its optical depth alone.

uniform float uLightLevel;

void kernel(in ivec3 X, out vec4 activity_out)
{
    vec3 extinction, scattering, emission;
    evaluateMedium((vec3(X) + 0.5)/vec3(uN), extinction, scattering, emission);
    float size = uDL*dot(voxelSize(vec3(X) + 0.5), vec3(1.0/3.0));
    float depth = size*dot(extinction, vec3(1.0/3.0));
    activity_out = vec4(min(3.0*depth + size*dot(emission, vec3(1.0))/uLightLevel, 6.0e4), min(depth, 6.0e4), 0.0, 0.0);
}
`,

'sim-advect-scalars': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// First stage of scalar advection (temperature, and optionally the absorption and scattering of the medium).
// This is compiled in two versions: for the regular grid, and for the bricks of the sparse fine grid.
//////////////////////////////////////////////////////////////////////////////////////////////////////

#ifndef REFINED_FLOW
uniform sampler3D back_sampler;
#endif
uniform sampler3D T_sampler;
#ifdef BRICKS
uniform sampler3D pool_sampler;
uniform usampler3D table_sampler;
uniform bool  uStarting; // is this the first step?
uniform float uDLold;    // voxel size of the coarse grid at the start of the step
#else
float brickVoxel() { return 1.0; }
#endif

#ifdef HAS_MEDIUM
uniform sampler3D absorption_sampler;
uniform sampler3D scattering_sampler;

void kernel(in ivec3 X, out vec4 T_out, out vec4 absorption_out, out vec4 scattering_out)
#else
void kernel(in ivec3 X, out vec4 T_out)
#endif
{
    vec3 invN = 1.0/vec3(uN);
    vec3 x = (vec3(X) + 0.5)*brickVoxel();
#ifdef REFINED_FLOW
    vec3 p = x + sampleFlow(flow_back_sampler, x);
#else
    vec3 p = x + textureLod(back_sampler, x*invN, 0.0).xyz;
#endif
#ifdef HAS_TURBULENCE
    p -= turbulentDisplacement(x);
#endif

#ifdef AMBIENT_INFLOW
    // Fluid which entered through an open side (or which the domain just expanded over) is undisturbed
    vec3 further;
    float entered = enteredFrom(p, brickVoxel(), further);
    vec4 T_entered = vec4(0.0);
    vec3 medium_entered = vec3(0.0);
    vec3 albedo_entered = vec3(0.0);
    if (entered > 0.0)
    {
        vec3 v = vec3(0.0);
        vec3 wsP = worldPosition(x + further);
        initial_conditions(wsP, uL, uDL*brickVoxel(), v, T_entered, medium_entered, albedo_entered);
        T_entered = packFields(T_entered, wsP.y);
        if (entered == 1.0)
        {
            T_out = T_entered;
        #ifdef HAS_MEDIUM
            absorption_out = vec4(medium_entered*(1.0 - albedo_entered), 0.0);
            scattering_out = vec4(medium_entered*albedo_entered, 0.0);
        #endif
            return;
        }
    }
#endif

#if defined(BRICKS) && defined(HAS_BLAST) && defined(AMBIENT_INFLOW)
    if (uStarting)
    {
        // Evaluate the initial state of the explosion at this resolution too, rather than blowing up that of the coarse grid
        vec3 L = uL*uDLold/uDL, wsP = GRID_CENTER*L + uDLold*trueScale(p), v = vec3(0.0);
        vec4 T = vec4(0.0);
        vec3 medium = vec3(0.0), mediumAlbedo = vec3(0.0);
        float pressure = airPressure(wsP.y), density = airDensity(wsP.y);
        initial_conditions(wsP, L, uDLold*brickVoxel(), v, T, medium, mediumAlbedo);
        initial_blast(wsP, L, uDLold*brickVoxel(), pressure, density, v, T);
        T.r = pressure/(GAS_CONSTANT*density) - airTemperature(wsP.y);
        T_out = toHalf(packFields(T, wsP.y));
        return;
    }
#endif
#ifdef BRICKS
    T_out = sampleNearby(pool_sampler, table_sampler, T_sampler, p);
#else
    T_out = textureLod(T_sampler, p*invN, 0.0);
#endif
#ifdef HAS_MEDIUM
    absorption_out = textureLod(absorption_sampler, p*invN, 0.0);
    scattering_out = textureLod(scattering_sampler, p*invN, 0.0);
#endif
#ifdef AMBIENT_INFLOW
    if (entered > 0.0)
    {
        T_out = mix(T_out, T_entered, entered);
    #ifdef HAS_MEDIUM
        absorption_out = mix(absorption_out, vec4(medium_entered*(1.0 - albedo_entered), 0.0), entered);
        scattering_out = mix(scattering_out, vec4(medium_entered*albedo_entered, 0.0), entered);
    #endif
    }
#endif
    T_out = toHalf(T_out);
#ifdef HAS_MEDIUM
    absorption_out = toHalf(absorption_out);
    scattering_out = toHalf(scattering_out);
#endif
}
`,

'sim-advect-velocity': `
// First stage of velocity advection: semi-Lagrangian, i.e. look up the velocity where the flow came from.

uniform sampler3D V_sampler;     // velocity at the start of the step
uniform sampler3D back_sampler;  // backward displacements

#ifdef AMBIENT_INFLOW
float fetchAmbient(in vec3 p, in int axis, in float v)
{
    float entered = fromOutside(p, axis);
    if (entered <= 0.0) return v;
    vec3 wind = vec3(0.0);
    vec4 T = vec4(0.0);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
    initial_conditions(worldPosition(p), uL, uDL, wind, T, medium, mediumAlbedo);
    return mix(v, wind[axis], entered);
}
#endif

void kernel(in ivec3 X, out vec4 V_out)
{
    vec3 invN = 1.0/vec3(uN);
    vec3 xu = vec3(X) + vec3(0.0, 0.5, 0.5);
    vec3 xv = vec3(X) + vec3(0.5, 0.0, 0.5);
    vec3 xw = vec3(X) + vec3(0.5, 0.5, 0.0);
    vec3 pu = xu + textureLod(back_sampler, xu*invN, 0.0).xyz;
    vec3 pv = xv + textureLod(back_sampler, xv*invN, 0.0).xyz;
    vec3 pw = xw + textureLod(back_sampler, xw*invN, 0.0).xyz;
    vec3 v = vec3(textureLod(V_sampler, (pu + vec3(0.5, 0.0, 0.0))*invN, 0.0).x,
                  textureLod(V_sampler, (pv + vec3(0.0, 0.5, 0.0))*invN, 0.0).y,
                  textureLod(V_sampler, (pw + vec3(0.0, 0.0, 0.5))*invN, 0.0).z);
#ifdef AMBIENT_INFLOW
    v = vec3(fetchAmbient(pu, 0, v.x), fetchAmbient(pv, 1, v.y), fetchAmbient(pw, 2, v.z));
#endif
    V_out = toHalf(vec4(v, 0.0));
}
`,

'sim-aprons': `
// Copy the tiles of the sparse grid from one pool to another, while filling in the extra layer of voxels all round each of them from its neighbors

uniform sampler3D pool_sampler;    // (where this layer is missing)
uniform usampler3D table_sampler;
uniform sampler3D T_sampler;       // what to use next to bricks which are not stored: this, at lower resolution,
uniform bool uExtend;              // or the nearest voxel of the same brick

void kernel(in ivec3 X, out vec4 result)
{
    ivec3 Y = clamp(X, ivec3(0), ((uN*uScale) >> brickLevel) - 1);
    ivec3 own = clamp(Y, brickIndex*BRICK, brickIndex*BRICK + BRICK - 1);
    if (Y != own)
    {
        ivec3 brick = (Y << brickLevel)/BRICK;
        uvec4 tile = findBrick(table_sampler, brick);
        int level = int(tile.a) - 1;
        if (level == brickLevel)
        {
            result = texelFetch(pool_sampler, ivec3(tile.xyz)*TILE + 1 - (brick >> level)*BRICK + Y, 0);
            return;
        }
        vec3 x = (vec3(Y) + 0.5)*brickVoxel();
        if (level >= 0)
        {
            // (the same layer is missing there, so stay within the rest of that tile)
            vec3 corner = vec3(ivec3(tile.xyz)*TILE);
            vec3 p = clamp(inPool(tile, brick, x*float(uScale)), corner + 1.5, corner + float(TILE) - 1.5);
            result = toHalf(textureLod(pool_sampler, p/vec3(textureSize(pool_sampler, 0)), 0.0));
            return;
        }
        if (!uExtend)
        {
            result = toHalf(textureLod(T_sampler, x/vec3(uN), 0.0));
            return;
        }
    }
    result = texelFetch(pool_sampler, brickTexel + own - X, 0);
}
`,

'sim-billows': `
// A tiling pattern of rounded bumps with creases between them, like the surface of a cauliflower. This is the height of a crowd of
// overlapping balls of various sizes, which have been squashed and bent out of shape, at three scales: with 8, 16 and 32 of them across the texture.
// See billows.glsl for its use.

uvec3 random(in ivec3 cell, in int count, in int seed)
{
    uvec3 q = uvec3((cell % count + count) % count) + uvec3(seed*131 + 17, seed*57 + 5, seed*23 + 11);
    // PCG3D, see "Hash Functions for GPU Rendering", Jarzynski & Olano (2020)
    q = q*1664525u + 1013904223u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    q ^= q >> 16u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    return q;
}

vec3 smoothNoise(in vec3 p, in int count, in int seed)
{
    ivec3 i = ivec3(floor(p));
    vec3 f = p - vec3(i);
    f = f*f*(3.0 - 2.0*f);
    vec3 sum = vec3(0.0);
    for (int n=0; n<8; ++n)
    {
        ivec3 o = ivec3(n & 1, (n >> 1) & 1, n >> 2);
        vec3 w = mix(1.0 - f, f, vec3(o));
        sum += w.x*w.y*w.z*vec3(random(i + o, count, seed) >> 8u)/8388608.0;
    }
    return sum - 1.0;
}

float height(in vec3 uvw, in int count, in int seed)
{
    vec3 p = uvw*float(count);
    p += 0.35*smoothNoise(p, count, seed + 40) + 0.5*smoothNoise(0.5*p, count/2, seed + 50);
    ivec3 i = ivec3(floor(p));
    float highest = 0.0;
    for (int k=-1; k<=1; ++k)
    for (int j=-1; j<=1; ++j)
    for (int i0=-1; i0<=1; ++i0)
    {
        ivec3 cell = i + ivec3(i0, j, k);
        uvec3 q = random(cell, count, seed);
        vec3 d = p - vec3(cell) - vec3(q >> 8u)/16777216.0;
        float radius = 0.35 + 0.65*pow(float((q.x ^ q.y) & 255u)/255.0, 0.7);
        highest = max(highest, radius*radius - dot(d, d));
    }
    return sqrt(highest);
}

void kernel(in ivec3 X, out vec4 billows_out)
{
    vec3 uvw = (vec3(X) + 0.5)/128.0;
    billows_out = vec4(height(uvw, 8, 1), height(uvw, 16, 2), height(uvw, 32, 3), 1.0);
}
`,

'sim-budget': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Adds up the heat in the gas. The advection scheme keeps the edges of the cloud sharp, but at a price: it slightly increases the total, step after
// step, so that the cloud would rise too fast. This finds out by how much (see Solver.updateBudget), for which it needs
// the sum along each row of voxels of the following (written to a 2D image, to be read back by the CPU):
//
//   red:    the lightness of the gas (see atmosphere.glsl), which is proportional to its excess heat per unit volume
//   green:  the rate at which that should be changing, due to heating, rising, and gas leaving the domain
//   blue:   how much of it is where hot and cold gas are mixing, which is where the errors are made
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D T_sampler;
uniform sampler3D V_sampler;
uniform sampler3D heating_sampler;
layout(location = 0) out vec4 budget_out;

void main()
{
    ivec2 ij = ivec2(gl_FragCoord.xy);
    float height = heightAt(float(ij.y) + 0.5);
    float ambient = airTemperature(height);
    float cooling = risingCools(height, 0.0)/ambient;
    float expansion = uGravity/(1.4*GAS_CONSTANT*ambient);
    vec3 sum = vec3(0.0);
    for (int k=0; k<uN.z; ++k)
    {
        ivec3 X = ivec3(ij, k);
        float b = texelFetch(T_sampler, X, 0).x;
        vec3 v = texelFetch(V_sampler, X, 0).xyz;
        float change = texelFetch(heating_sampler, X, 0).x + v.y*(b*expansion - (1.0 - b)*cooling);
        vec3 outwards = max(-v, vec3(0.0))*vec3(equal(X, ivec3(0)))*vec3(uOpenLo) + max(v, vec3(0.0))*vec3(equal(X, uN - 1))*vec3(uOpenHi);
        vec3 size = voxelSize(vec3(X) + 0.5);
        change -= b*dot(outwards/size, vec3(1.0))/uDL;
        sum += size.x*size.y*size.z*vec3(b, change, max(0.0, b*(1.0 - b)));
    }
    budget_out = vec4(sum, 1.0);
}
`,

'sim-coefficients': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Coefficients of the pressure equation, on the lower faces of each voxel:
//
//   aperture:     fraction of the face which is not covered by a collider, estimated from the SDF. Allowing this to vary
//                 continuously gives smooth colliders rather than staircases, see "A Fast Variational Framework for
//                 Accurate Solid-Fluid Coupling", Batty, Bertails & Bridson (2007).
//   coefficient:  aperture/density. Hot gas is much lighter than cold, so the same pressure gradient accelerates it more. This also includes the area
//                 of the face, divided by the distance between the voxels on either side, both relative to those of the smallest voxels.
//
// In SI units this also allows for rising gas to expand as the pressure of the atmosphere falls. What is conserved is then its volume
// times airCompression(height), and the coefficient includes further factors which keep the equation symmetric (and energy conserved):
//   "Energy Conservation and Gravity Waves in Sound-proof Treatments of Stellar Interiors", Brown, Vasil & Zweibel (2012)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D T_sampler;
#ifdef HAS_MEDIUM
uniform sampler3D absorption_sampler;
uniform sampler3D scattering_sampler;
#endif

// Distance from the nearest solid obstacle, or the ground
float solidSDF(in vec3 wsP)
{
    float distance = collisionSDF(wsP, uTime, uL, uDL);
#ifdef HAS_STRUCTURE
    distance = min(distance, 0.9*(wsP.y - groundLevel(wsP.xz - 0.5*uL.xz)));
#endif
    return distance;
}

float aperture(in vec3 x)
{
    float a = clamp(0.5 + solidSDF(worldPosition(x))/(uDL*voxelSize(x).y), 0.0, 1.0);
    return (a < 0.05) ? 0.0 : floor(a*255.0 + 0.5)/255.0; // (exactly as it will be stored)
}

float gasDensity(in vec3 x)
{
#ifdef HAS_DENSITY
    x = clamp(x, vec3(0.5), vec3(uN) - 0.5);
    vec3 wsP = worldPosition(x);
    vec4 T = unpackFields(textureLod(T_sampler, x/vec3(uN), 0.0), wsP.y);
    #ifdef HAS_MEDIUM
    vec3 medium = textureLod(absorption_sampler, x/vec3(uN), 0.0).rgb + textureLod(scattering_sampler, x/vec3(uN), 0.0).rgb;
    #else
    vec3 medium = vec3(0.0);
    #endif
    return max(1.0e-2, fluidDensity(wsP, uTime, uL, uDL, T, medium));
#else
    return 1.0;
#endif
}

float stratification(in float height)
{
#ifdef SI_UNITS
    // i.e. the square of airCompression, over the density relative to that at the ground
    return pow(airPressure(height)/uAirPressure, 3.0/7.0)*airTemperature(height)/uAirTemperature;
#else
    return 1.0;
#endif
}

void kernel(in ivec3 X, out vec4 coefficient_out, out vec4 aperture_out)
{
    vec3 c = vec3(X) + 0.5;
    vec3 a = vec3(aperture(c - vec3(0.5, 0.0, 0.0)),
                  aperture(c - vec3(0.0, 0.5, 0.0)),
                  aperture(c - vec3(0.0, 0.0, 0.5)));

    // Obstacles which reach the edge of the domain also keep out the gas beyond it (however small the gap above a thin floor)
    vec3 first = vec3(equal(X, uOpenLo))*vec3(uOpenLo);
    vec3 last = vec3(equal(X, uN - uOpenHi))*vec3(uOpenHi);
    if (dot(first + last, vec3(1.0)) > 0.0)
    {
        vec3 outside = vec3(solidSDF(worldPosition(c - vec3(1.0, 0.0, 0.0))), solidSDF(worldPosition(c - vec3(0.0, 1.0, 0.0))), solidSDF(worldPosition(c - vec3(0.0, 0.0, 1.0))));
        a *= 1.0 - first*vec3(lessThan(outside, vec3(0.0)));
        if (solidSDF(worldPosition(c)) < 0.0) a *= 1.0 - last;
    }

    float rho = gasDensity(c);
    vec3 rhoFace = 0.5*vec3(rho + gasDensity(c - vec3(1.0, 0.0, 0.0)),
                            rho + gasDensity(c - vec3(0.0, 1.0, 0.0)),
                            rho + gasDensity(c - vec3(0.0, 0.0, 1.0)));
    float s = stratification(heightAt(c.y));
    vec3 size = voxelSize(c);
    vec3 shape = size.yzx*size.zxy/voxelSize(vec3(X));
    coefficient_out = vec4(a*shape*vec3(s, stratification(heightAt(float(X.y))), s)/rhoFace, 0.0);
    aperture_out = vec4(a, solidSDF(worldPosition(c)) < 0.0 ? 0.0 : 1.0);
}
`,

'sim-common': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Shared by all the simulation kernels.
//
// The grid is staggered (marker-and-cell). With h the voxel size, and voxel (i, j, k) having its center at
// (i+1/2, j+1/2, k+1/2)*h, the components of the velocity texel (i, j, k) live on the lower faces of the voxel:
//
//      V.x  at  (i,     j+1/2, k+1/2)*h
//      V.y  at  (i+1/2, j,     k+1/2)*h
//      V.z  at  (i+1/2, j+1/2, k    )*h
//
// while pressure and all the advected scalars live at voxel centers.
// Positions named x below are in "voxel units", i.e. x = wsP/h, so the domain is the box [0, uN].
// (That is if all the voxels are the same size. If not, see grid.glsl)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform ivec3 uN;       // resolution of the velocity and pressure grid
uniform vec3  uL;       // world-space extents of the grid
uniform float uDL;      // world-space size of the (smallest) voxels (h)
uniform ivec3 uOpenLo;  // per axis: 1 if the lower side of the domain is open, 0 if it is a solid wall
uniform ivec3 uOpenHi;  // per axis: 1 if the upper side of the domain is open, 0 if it is a solid wall
uniform float uTime;
uniform float uDt;

// These can be used by user programs:
#define timestep uDt
float pressure_ratio = 1.0;  // pressure of the gas, relative to the undisturbed air (this only varies during a blast)

// Trilinearly interpolated velocity at any point (the offsets account for the staggering)
vec3 sampleVelocity(in sampler3D V, in vec3 x)
{
    vec3 invN = 1.0/vec3(uN);
    return vec3(textureLod(V, (x + vec3(0.5, 0.0, 0.0))*invN, 0.0).x,
                textureLod(V, (x + vec3(0.0, 0.5, 0.0))*invN, 0.0).y,
                textureLod(V, (x + vec3(0.0, 0.0, 0.5))*invN, 0.0).z);
}

// How much of the gas which is now somewhere came in through an open side of the domain (or from where that just expanded), given where it was at the start of the step, and
// the size of the voxels there? This goes from zero at the centers of the outermost voxels to one at those of the next ones, which would be outside. In between, interpolate between
// the two. So this also returns how far away the latter are. (Otherwise, while the domain grows slowly, the outermost voxels would keep the values which they had lower down)
float enteredFrom(in vec3 p, in float size, out vec3 further)
{
    vec3 beyond = clamp(max(vec3(uOpenLo)*(0.5 - p/size), vec3(uOpenHi)*((p - vec3(uN))/size + 0.5)), 0.0, 1.0);
    further = size*(2.0*step(0.5*vec3(uN), p) - 1.0)*(1.0 - beyond)*vec3(greaterThan(beyond, vec3(0.0)));
    return max(beyond.x, max(beyond.y, beyond.z));
}

// How much of the gas arriving at a face (i.e. one of the components of the velocity) came from outside the domain during the step, given where it was at the start? This goes from zero
// at the outermost faces which are solved for to one at the next ones, which are outside. Gas which enters has the momentum of the undisturbed air, and not that of the gas which was
// already there. Otherwise a draft through one of the sides could feed on itself, until it has blown everything out of the domain
float fromOutside(in vec3 p, in int axis)
{
#ifdef AMBIENT_INFLOW
    vec3 edge = 1.5 - 0.5*vec3(axis == 0, axis == 1, axis == 2);
    vec3 beyond = max(vec3(uOpenLo)*(edge - p), vec3(uOpenHi)*(p - vec3(uN) + edge));
    return clamp(max(beyond.x, max(beyond.y, beyond.z)), 0.0, 1.0);
#else
    return 0.0;
#endif
}

// Round to the nearest value which a 16-bit float can represent. Graphics hardware may round towards zero when writing to
// half float textures. The loss is tiny, but always in the same direction, so over many steps it would slow the flow down.
vec4 toHalf(in vec4 v)
{
#ifdef CPU
    return v; // (this is already done when writing)
#else
    return uintBitsToFloat((floatBitsToUint(v) + 0x1000u) & 0xffffe000u);
#endif
}
`,

'sim-coordinates': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Advect the coordinates used to look up the noise (stored as offsets from the position of each voxel, in units of the smallest), so that the pattern moves
// along with the gas. Over time the flow stretches the coordinates out of shape, so there are two
// sets which are reset alternately, and faded in and out to hide this, as in:
//   "Advected Textures", Neyret (2003)
//
// The last channel records how many units of the pattern there are to each voxel, in any direction (the log to base 2). This is more than one if it
// has been squeezed together, or if the voxels are larger there, so that details which are too small for the grid can be left out.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D back_sampler;
uniform sampler3D offsets0_sampler;
uniform sampler3D offsets1_sampler;
uniform vec2 uKeep;   // zero for the set to be reset, otherwise one

void offsets(in ivec3 X, out vec3 offset0, out vec3 offset1)
{
    vec3 back = texelFetch(back_sampler, min(X, uN - 1), 0).xyz;
    vec3 x = vec3(X) + 0.5;
    vec3 uvw = (x + back)/vec3(uN);
    vec3 moved = trueScale(x + back) - trueScale(x);
    offset0 = uKeep.x*(textureLod(offsets0_sampler, uvw, 0.0).xyz + moved);
    offset1 = uKeep.y*(textureLod(offsets1_sampler, uvw, 0.0).xyz + moved);
}

void kernel(in ivec3 X, out vec4 offsets0_out, out vec4 offsets1_out)
{
    vec3 a, b;
    offsets(X, a, b);
    vec2 longest = vec2(1.0);
    for (int n=ZERO; n<3; ++n)
    {
        ivec3 e = ivec3(n == 0, n == 1, n == 2);
        vec3 a1, b1;
        offsets(X + e, a1, b1);
        vec3 apart = voxelSize(vec3(X) + 0.5)*vec3(e);
        longest = max(longest, vec2(length(a1 - a + apart), length(b1 - b + apart)));
    }
    offsets0_out = toHalf(vec4(a, log2(longest.x)));
    offsets1_out = toHalf(vec4(b, log2(longest.y)));
}
`,

'sim-correct-scalars': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Second stage of scalar advection (MacCormack, see sim-correct-velocity.glsl), then apply the user's sources.
// This is compiled in two versions: for the regular grid, and for the bricks of the sparse fine grid.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D V_sampler;
#ifndef REFINED_FLOW
uniform sampler3D back_sampler;
uniform sampler3D forward_sampler;
#endif
uniform sampler3D T_sampler;    // at the start of the step
uniform sampler3D T1_sampler;   // result of the first stage
#ifdef BRICKS
uniform sampler3D pool_sampler;
uniform usampler3D table_sampler;
uniform sampler3D pool1_sampler;
uniform usampler3D table1_sampler;
uniform sampler3D T2_sampler;   // updated coarse field
#ifdef HAS_BLAST
uniform bool uBlast;            // is the coarse temperature that of compressible gas, calculated separately?
uniform sampler3D V0_sampler;   // velocity at the start of the step
#endif
uniform float uHeatSmoothing;   // fraction of any detail in the temperature to remove
#else
float brickVoxel() { return 1.0; }
#endif
#ifdef HAS_MEDIUM
uniform sampler3D absorption_sampler;
uniform sampler3D scattering_sampler;
uniform sampler3D absorption1_sampler;
uniform sampler3D scattering1_sampler;
#endif

#ifdef SI_UNITS
uniform float uExcessHeat;      // fraction of the heat in mixing gas to remove, see sim-budget.glsl
#endif

// Limit a value to the range of the 8 texels surrounding a point, i.e. those interpolated by the first stage
vec4 limit(in vec4 q, in sampler3D Q, in ivec3 a, in ivec3 b)
{
    vec4 q000 = texelFetch(Q, a, 0);
    vec4 q100 = texelFetch(Q, ivec3(b.x, a.y, a.z), 0);
    vec4 q010 = texelFetch(Q, ivec3(a.x, b.y, a.z), 0);
    vec4 q110 = texelFetch(Q, ivec3(b.x, b.y, a.z), 0);
    vec4 q001 = texelFetch(Q, ivec3(a.x, a.y, b.z), 0);
    vec4 q101 = texelFetch(Q, ivec3(b.x, a.y, b.z), 0);
    vec4 q011 = texelFetch(Q, ivec3(a.x, b.y, b.z), 0);
    vec4 q111 = texelFetch(Q, b, 0);
    vec4 lo = min(min(min(q000, q100), min(q010, q110)), min(min(q001, q101), min(q011, q111)));
    vec4 hi = max(max(max(q000, q100), max(q010, q110)), max(max(q001, q101), max(q011, q111)));
    return clamp(q, lo, hi);
}

vec4 correct(in sampler3D Q0, in sampler3D Q1, in ivec3 X, in vec3 x, in vec3 back, in vec3 forward)
{
    vec4 q0  = texelFetch(Q0, X, 0);
    vec4 q1  = texelFetch(Q1, X, 0);
    vec4 q0r = textureLod(Q1, (x + forward)/vec3(uN), 0.0);
    ivec3 a = ivec3(floor(x + back - 0.5));
    return limit(q1 + 0.5*(q0 - q0r), Q0, clamp(a, ivec3(0), uN - 1), clamp(a + 1, ivec3(0), uN - 1));
}

#ifdef BRICKS
// Smoother than trilinear interpolation, which would show the shape of the coarse voxels. This is a cubic B-spline, in terms of 8 ordinary samples
// (see "Fast Third-Order Texture Filtering", Sigg & Hadwiger, in GPU Gems 2)
vec4 sampleSmoothly(in sampler3D Q, in vec3 x)
{
    vec3 c = floor(x - 0.5);
    vec3 f = x - 0.5 - c;
    vec3 w0 = (1.0 - f)*(1.0 - f)*(1.0 - f)/6.0;
    vec3 w3 = f*f*f/6.0;
    vec3 w1 = (4.0 - 6.0*f*f + 3.0*f*f*f)/6.0;
    vec3 g1 = 1.0 - w0 - w1;
    vec3 g0 = 1.0 - g1;
    vec3 a = (c - 0.5 + w1/g0)/vec3(uN);
    vec3 b = (c + 1.5 + w3/g1)/vec3(uN);
    vec4 sum = vec4(0.0);
    for (int n=ZERO; n<8; ++n)
    {
        bvec3 upper = bvec3((n & 1) != 0, (n & 2) != 0, (n & 4) != 0);
        vec3 w = mix(g0, g1, upper);
        sum += w.x*w.y*w.z*textureLod(Q, mix(a, b, upper), 0.0);
    }
    return sum;
}

vec4 correctBricks(in ivec3 X, in vec3 x, in vec3 back, in vec3 forward)
{
    vec4 q1 = texelFetch(pool1_sampler, brickTexel, 0);

    // Where did the flow come from? Use the same brick if possible, otherwise the one which contains that point
    vec3 p = clamp(x + back, vec3(0.0), vec3(uN));
    uvec4 tile = findBrick(table_sampler, brickIndex << brickLevel);
    ivec3 local = ivec3(floor(p/brickVoxel() - 0.5)) + 1 - brickIndex*BRICK;
    if (int(tile.a) != brickLevel + 1 || any(lessThan(local, ivec3(0))) || any(greaterThan(local, ivec3(TILE - 2))))
    {
        vec3 P = p*float(uScale);
        ivec3 brick = brickAt(P);
        tile = findBrick(table_sampler, brick);
        if (tile.a == 0u) return q1; // (if it was not stored at high resolution, there is no detail to recover)
        local = ivec3(floor(inPool(tile, brick, P) - 0.5)) - ivec3(tile.xyz)*TILE;
    }

    vec4 q0  = fetchNearby(pool_sampler, table_sampler, T_sampler, X);
    vec4 q0r = sampleNearby(pool1_sampler, table1_sampler, T1_sampler, x + forward);
    ivec3 a = ivec3(tile.xyz)*TILE + local;
    return limit(q1 + 0.5*(q0 - q0r), pool_sampler, a, a + 1);
}
#endif

#if defined(BRICKS) && defined(SI_UNITS)
// The stored form of a temperature (see packFields), after multiplying it by a given factor
float heated(in float q, in float factor) { return clamp(1.0 - (1.0 - q)/max(factor, 1.0e-3), -3.0, 0.998); }
#endif

// In SI units, T.r is the temperature relative to the undisturbed air at the same height. Gas expands in proportion as it is heated,
// at a rate which is recorded for use when solving for the pressure.
#if defined(SI_UNITS) && !defined(BRICKS)
    #define RECORD_HEATING
#endif

#if defined(HAS_MEDIUM) && defined(RECORD_HEATING)
void kernel(in ivec3 X, out vec4 T_out, out vec4 absorption_out, out vec4 scattering_out, out vec4 heating_out)
#elif defined(HAS_MEDIUM)
void kernel(in ivec3 X, out vec4 T_out, out vec4 absorption_out, out vec4 scattering_out)
#elif defined(RECORD_HEATING)
void kernel(in ivec3 X, out vec4 T_out, out vec4 heating_out)
#else
void kernel(in ivec3 X, out vec4 T_out)
#endif
{
    vec3 invN = 1.0/vec3(uN);
    vec3 x = (vec3(X) + 0.5)*brickVoxel();
#ifdef REFINED_FLOW
    vec3 back    = sampleFlow(flow_back_sampler, x);
    vec3 forward = sampleFlow(flow_forward_sampler, x);
#else
    vec3 back    = textureLod(back_sampler,    x*invN, 0.0).xyz;
    vec3 forward = textureLod(forward_sampler, x*invN, 0.0).xyz;
#endif
#ifdef HAS_TURBULENCE
    vec3 displacement = turbulentDisplacement(x);
    back -= displacement;
    forward += displacement;
#endif

    // Fluid which just entered has no history to correct with
    vec3 p = x + back;
#ifdef AMBIENT_INFLOW
    vec3 further;
    bool entered = (enteredFrom(p, brickVoxel(), further) > 0.0);
#else
    bool entered = any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(uN)));
#endif

#ifdef BRICKS
    vec4 T = entered ? texelFetch(pool1_sampler, brickTexel, 0) : correctBricks(X, x, back, forward);
#else
    vec4 T = entered ? texelFetch(T1_sampler, X, 0) : correct(T_sampler, T1_sampler, X, x, back, forward);
#endif
#ifdef SI_UNITS
    T.x -= uExcessHeat*max(0.0, T.x*(1.0 - T.x));
#endif
#if defined(BRICKS) && defined(HAS_BLAST)
    // During a blast, gas cools as it expands, and heats up when it is compressed (see blast-fields.glsl)
    float squeezed = 1.0;
    if (uBlast)
    {
        float after = textureLod(V_sampler, x*invN, 0.0).w;
        squeezed = after/max(0.05, textureLod(V0_sampler, p*invN, 0.0).w);
        T.x = heated(T.x, squeezed);
        pressure_ratio = pow(after, 3.5);
    }
#endif
#ifdef HAS_MEDIUM
    vec3 absorption = entered ? texelFetch(absorption1_sampler, X, 0).rgb : correct(absorption_sampler, absorption1_sampler, X, x, back, forward).rgb;
    vec3 scattering = entered ? texelFetch(scattering1_sampler, X, 0).rgb : correct(scattering_sampler, scattering1_sampler, X, x, back, forward).rgb;
#endif

    vec3 wsP = worldPosition(x);
    float dL = uDL*brickVoxel();
#ifdef RECORD_HEATING
    heating_out = vec4(0.0);
#endif
    if (collisionSDF(wsP, uTime, uL, dL) >= 0.0)
    {
        vec3 v = sampleVelocity(V_sampler, x);
        vec3 vInflow      = vec3(0.0);
        vec4 Tinflow      = vec4(0.0);
        vec3 mediumInflow = vec3(0.0);
        vec3 mediumAlbedo = vec3(0.5);
        T = unpackFields(T, wsP.y);
#ifdef SI_UNITS
        float ambient = airTemperature(wsP.y);
        float before = T.r;
        float rising = v.y;
#endif
        inject(wsP, uTime, uL, dL, v, vInflow, T, Tinflow, mediumInflow, mediumAlbedo);
        T += uDt*Tinflow;
#ifdef SI_UNITS
    #ifdef RECORD_HEATING
        heating_out.x = clamp(log(max(0.2, (ambient + T.r)/max(50.0, ambient + before))), -0.3, 0.3)/uDt;
    #endif
        // Rising gas cools as it expands, by more than the undisturbed air does with height. This is what eventually stops clouds from rising
        T.r -= uDt*rising*risingCools(wsP.y, T.r);
#endif
        T = packFields(T, wsP.y);
#ifdef HAS_MEDIUM
        vec3 scatteringInflow = mediumAlbedo*mediumInflow;
        scattering += uDt*scatteringInflow;
        absorption += uDt*(mediumInflow - scatteringInflow);
#endif
    }

#ifdef BRICKS
    #ifdef HAS_BLAST
    if (uBlast)
    {
        // At the scale of the coarse grid, follow the solution for the blast. Anything smaller is worked out here. But that leaves out the heating of the air
        // by the shock wave, so outside the cloud of debris just use the coarse solution
        float inside = smoothstep(0.02, 0.25, T.g);
        if (inside == 0.0) T.r = textureLod(T2_sampler, x*invN, 0.0).r;
        else
        {
            float coarse = sampleSmoothly(T2_sampler, x).r;
            T.r += 0.2*(coarse - heated(textureLod(T1_sampler, x*invN, 0.0).r, squeezed));
            T.r = mix(coarse, T.r, inside);
        }
    }
    else
    #endif
    T.r = mix(T.r, textureLod(T2_sampler, x*invN, 0.0).r, uHeatSmoothing);
#endif
    T_out = toHalf(T);
#ifdef HAS_MEDIUM
    absorption_out = toHalf(vec4(absorption, 0.0));
    scattering_out = toHalf(vec4(scattering, 0.0));
#endif
}
`,

'sim-correct-velocity': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Second stage of velocity advection, then add the forces.
//
// Advecting the result of the first stage back again should recover the original field. The difference measures the
// error of the round trip, so subtracting half of it cancels most of the numerical diffusion which otherwise smears
// away the small vortices. This is the MacCormack scheme of:
//   "An Unconditionally Stable MacCormack Method", Selle, Fedkiw, Kim, Liu & Rossignac (2008)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D V_sampler;        // field being advected (see sim-project.glsl)
uniform sampler3D V1_sampler;       // result of the first stage
uniform sampler3D back_sampler;     // backward displacements
uniform sampler3D forward_sampler;  // forward displacements
uniform sampler3D W_sampler;        // vorticity
uniform floatSampler3D P_sampler;        // pressure (of the previous step)
uniform sampler3D T_sampler;        // temperature
#ifdef HAS_MEDIUM
uniform sampler3D absorption_sampler;
uniform sampler3D scattering_sampler;
#endif
uniform float uVorticityScale;
uniform float uImplicit;            // fraction of the force applied at the end of the step
uniform float uMomentumKept;        // fraction of the velocity left after drag

#define FETCH(i, j, k, C) texelFetch(V_sampler, clamp(q + ivec3(i, j, k), ivec3(0), uN - 1), 0).C

// Each component has its own macro-generated function, since each lives at different points
#define CORRECT(NAME, AXIS, C, OFFSET)                                                                        \\
float NAME(in vec3 x)                                                                                   \\
{                                                                                                       \\
    vec3 invN = 1.0/vec3(uN);                                                                           \\
    vec3 back    = textureLod(back_sampler,    x*invN, 0.0).xyz;                                        \\
    vec3 forward = textureLod(forward_sampler, x*invN, 0.0).xyz;                                        \\
    float v0  = textureLod(V_sampler,  (x + OFFSET)*invN, 0.0).C;                                       \\
    float v1  = textureLod(V1_sampler, (x + OFFSET)*invN, 0.0).C;                                       \\
    if (fromOutside(x + back, AXIS) > 0.0) return v1;                                                   \\
    float v0r = textureLod(V1_sampler, (x + forward + OFFSET)*invN, 0.0).C;                             \\
    float v = v1 + 0.5*(v0 - v0r);                                                                      \\
    /* limit to the range of the values interpolated by the first stage, which guarantees stability */  \\
    ivec3 q = ivec3(floor(x + back + OFFSET - 0.5));                                                    \\
    vec4 a = vec4(FETCH(0,0,0,C), FETCH(1,0,0,C), FETCH(0,1,0,C), FETCH(1,1,0,C));                      \\
    vec4 b = vec4(FETCH(0,0,1,C), FETCH(1,0,1,C), FETCH(0,1,1,C), FETCH(1,1,1,C));                      \\
    vec4 lo = min(a, b);                                                                                \\
    vec4 hi = max(a, b);                                                                                \\
    return clamp(v, min(min(lo.x, lo.y), min(lo.z, lo.w)), max(max(hi.x, hi.y), max(hi.z, hi.w)));      \\
}
CORRECT(correct_u, 0, x, vec3(0.5, 0.0, 0.0))
CORRECT(correct_v, 1, y, vec3(0.0, 0.5, 0.0))
CORRECT(correct_w, 2, z, vec3(0.0, 0.0, 0.5))

vec3 forceOnGas(in vec3 x)
{
    vec3 invN = 1.0/vec3(uN);
    vec3 uvw = x*invN;
    vec3 v = sampleVelocity(V1_sampler, x);
    float P = uDL*fetchFloat(P_sampler, clamp(ivec3(x), ivec3(0), uN - 1)).x;
    vec3 wsP = worldPosition(x);
    vec3 size = voxelSize(x);
    vec4 T = unpackFields(textureLod(T_sampler, uvw, 0.0), wsP.y);
#ifdef HAS_MEDIUM
    vec3 medium = textureLod(absorption_sampler, uvw, 0.0).rgb + textureLod(scattering_sampler, uvw, 0.0).rgb;
#else
    vec3 medium = vec3(0.0);
#endif
    vec3 f = externalForces(wsP, uTime, uL, uDL, v, P, T, medium);

    // Vorticity confinement pushes the flow around regions of concentrated vorticity, to counteract their decay:
    //   "Visual Simulation of Smoke", Fedkiw, Stam & Jensen (2001)
    if (uVorticityScale > 0.0)
    {
        vec3 w = textureLod(W_sampler, uvw, 0.0).xyz;
        vec3 eta = vec3(textureLod(W_sampler, uvw + vec3(invN.x, 0.0, 0.0), 0.0).w - textureLod(W_sampler, uvw - vec3(invN.x, 0.0, 0.0), 0.0).w,
                        textureLod(W_sampler, uvw + vec3(0.0, invN.y, 0.0), 0.0).w - textureLod(W_sampler, uvw - vec3(0.0, invN.y, 0.0), 0.0).w,
                        textureLod(W_sampler, uvw + vec3(0.0, 0.0, invN.z), 0.0).w - textureLod(W_sampler, uvw - vec3(0.0, 0.0, invN.z), 0.0).w)/size;
        vec3 confinement = cross(eta/(length(eta) + 1.0e-6), w);
#ifdef SI_UNITS
        // dimensionally consistent form, so that the scale is a pure number independent of resolution and timestep
        confinement *= uVorticityScale*uDL*size*min(length(w), 0.5/uDt);
#else
        // (scenes in arbitrary units can ask for more than is stable, so never speed up by more than 2% at a time)
        confinement *= uVorticityScale*uDL;
        confinement *= min(1.0, 0.02*length(v)/max(1.0e-12, uDt*length(confinement)));
#endif
        f += confinement;
    }
    return f;
}

void kernel(in ivec3 X, out vec4 V_out, out vec4 impulse_out)
{
    vec3 xu = vec3(X) + vec3(0.0, 0.5, 0.5);
    vec3 xv = vec3(X) + vec3(0.5, 0.0, 0.5);
    vec3 xw = vec3(X) + vec3(0.5, 0.5, 0.0);
    vec3 impulse = uImplicit*uDt*vec3(forceOnGas(xu).x, forceOnGas(xv).y, forceOnGas(xw).z);
    V_out = toHalf(vec4(uMomentumKept*vec3(correct_u(xu), correct_v(xv), correct_w(xw)) + impulse, 0.0));
    impulse_out = toHalf(vec4(impulse, 0.0));
}
`,

'sim-divergence': `
// Right hand side of the pressure equation: the excess of outflow from each voxel over any expansion of the fluid in it

uniform sampler3D V_sampler;
uniform sampler3D aperture_sampler;
uniform sampler3D T_sampler;
uniform float uExpansion;
#ifdef SI_UNITS
uniform sampler3D heating_sampler;
uniform float uHeating;
#endif

void kernel(in ivec3 X, out vec4 div_out)
{
    // The outermost layer of voxels on open sides represents the outside, where the pressure is fixed
    if (any(lessThan(X, uOpenLo)) || any(greaterThanEqual(X, uN - uOpenHi)))
    {
        div_out = vec4(0.0);
        return;
    }

    vec4 aLo = texelFetch(aperture_sampler, X, 0);
    vec3 flowLo = aLo.xyz*texelFetch(V_sampler, X, 0).xyz*vec3(notEqual(X, ivec3(0)));
    vec3 flowHi = vec3(0.0);
    const ivec2 e = ivec2(1, 0);
    if (X.x < uN.x-1) flowHi.x = texelFetch(aperture_sampler, X + e.xyy, 0).x * texelFetch(V_sampler, X + e.xyy, 0).x;
    if (X.y < uN.y-1) flowHi.y = texelFetch(aperture_sampler, X + e.yxy, 0).y * texelFetch(V_sampler, X + e.yxy, 0).y;
    if (X.z < uN.z-1) flowHi.z = texelFetch(aperture_sampler, X + e.yyx, 0).z * texelFetch(V_sampler, X + e.yyx, 0).z;
#ifdef SI_UNITS
    // (see sim-coefficients.glsl)
    float compression = airCompression(heightAt(float(X.y) + 0.5));
    flowLo *= vec3(compression, airCompression(heightAt(float(X.y))), compression);
    flowHi *= vec3(compression, airCompression(heightAt(float(X.y) + 1.0)), compression);
#endif
    vec3 size = voxelSize(vec3(X) + 0.5);
    float div = dot(flowHi - flowLo, size.yzx*size.zxy);

    if (aLo.w > 0.0)
    {
        vec3 wsP = worldPosition(vec3(X) + 0.5);
        vec4 T = unpackFields(texelFetch(T_sampler, X, 0), wsP.y);
        float expansion = uExpansion*T.x;
#ifdef HAS_EXPANSION
        expansion += expansionRate(wsP, uTime, uL, uDL, T);
#endif
#ifdef SI_UNITS
        expansion = compression*(expansion + uHeating*texelFetch(heating_sampler, X, 0).x);
#endif
        div -= uDL*size.x*size.y*size.z*expansion;
    }
    div_out = vec4(div);
}
`,

'sim-fragments': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Burning fragments which fly through the air (see js/fragments.js). This fills the voxels which they passed through during a step with burning gas.
//
// The result is combined with what is there already: for each of the fields, the larger of the two is kept.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler2D paths_sampler; // one column for each of them: its position at the start and at the end of the step, relative to the center of the floor, and how
                                 // strongly it was burning. Then the radius of its trail, and the fields in the middle of that
uniform sampler2D lists_sampler; // one row for each tile: the numbers of those which could affect it (then negative)

const int MOST = 24;
const float UNCHANGED = -6.0e4;

int listRow = -1;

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
    if (listRow < 0)
    {
        // (the number of the row comes along with the level of the tile)
        listRow = brickLevel >> 2;
        brickLevel = brickLevel & 3;
    }
    vec3 x = (vec3(X) + 0.5)*brickVoxel();
    vec3 wsP = worldPosition(x);
    vec3 s = wsP - GRID_CENTER*uL;
    float voxel = brickVoxel()*uDL*dot(voxelSize(x), vec3(1.0/3.0));
    result = vec4(UNCHANGED);
    for (int n=ZERO; n<MOST; ++n)
    {
        vec4 four = texelFetch(lists_sampler, ivec2(n >> 2, listRow), 0);
        int piece = int(((n & 3) == 0) ? four.x : ((n & 3) == 1) ? four.y : ((n & 3) == 2) ? four.z : four.w);
        if (piece < 0) break;
        vec4 a = texelFetch(paths_sampler, ivec2(piece, 0), 0);
        vec4 b = texelFetch(paths_sampler, ivec2(piece, 1), 0);
        float width = texelFetch(paths_sampler, ivec2(piece, 2), 0).x;
        vec3 along = b.xyz - a.xyz;
        float t = clamp(dot(s - a.xyz, along)/max(1.0e-9, dot(along, along)), 0.0, 1.0);
        float strength = mix(a.w, b.w, t);
        float d = distance(s, a.xyz + t*along);
        if (strength <= 0.0 || d > 1.5*max(width, 1.3*voxel)) continue;

        // (the trail is never thinner than the grid can resolve, but then it contains less)
        float radius = width*(0.4 + 0.6*strength)*(0.5 + lumps(s/(2.5*width) + 7.0*float(piece)));
        float wide = max(radius, 1.3*voxel);
        float amount = smoothstep(1.0, 0.25, d/wide)*min(1.0, strength*2.0)*min(1.0, radius/wide + 0.3);
        if (amount <= 0.0) continue;
        vec4 gives = texelFetch(paths_sampler, ivec2(piece, 3), 0);
        result = max(result, mix(packFields(amount*gives, wsP.y), vec4(UNCHANGED), equal(gives, vec4(0.0))));
    }
    result = toHalf(result);
}
`,

'sim-importance': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// How visible is the gas in each brick of the fine grid? This is written to a 2D image, with the horizontal slices of the grid
// of bricks laid out side by side, which is read back by the CPU to decide which bricks to store (see js/bricks.js).
//
//   red:    0 if there is nothing to see, 1 if only just, otherwise increases by 8 for each doubling of the visibility (up to about 70, since there is no point in
//           telling opaque gas from even denser gas, or anything which is brighter than daylight from a fireball)
//   green:  optical depth of the brick
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform int uScale;
uniform ivec3 uBricks;
uniform int uColumns;
uniform float uThreshold;
uniform int uMargin;       // include bricks this close to anything visible, in coarse voxels
uniform sampler3D activity_sampler;

layout(location = 0) out vec4 importance_out;

void main()
{
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 slice = p/uBricks.xy;
    ivec3 brick = ivec3(p - slice*uBricks.xy, slice.x + slice.y*uColumns);
    float visible = 0.0;
    float depth = 0.0;
    if (brick.z < uBricks.z)
    {
        int size = 16/uScale;
        for (int k=-uMargin; k<size+uMargin; ++k)
        for (int j=-uMargin; j<size+uMargin; ++j)
        for (int i=-uMargin; i<size+uMargin; ++i)
        {
            ivec3 o = ivec3(i, j, k);
            vec2 a = texelFetch(activity_sampler, clamp(brick*size + o, ivec3(0), uN - 1), 0).xy;
            visible = max(visible, a.x);
            if (all(equal(clamp(o, ivec3(0), ivec3(size - 1)), o))) depth += a.y;
        }
        depth /= float(size*size);
    }
    visible /= 1.0 + 0.3*visible;
    float code = 0.0;
    if (visible > uThreshold) code = 2.0 + clamp(8.0*log2(visible/uThreshold), 0.0, 253.0);
    else if (visible > 0.4*uThreshold) code = 1.0;
    importance_out = vec4(floor(code)/255.0, 1.0 - exp(-0.25*depth), 0.0, 1.0);
}
`,

'sim-initial-scalars': `
// Initial temperature and medium, evaluated at the voxel centers

#ifdef HAS_MEDIUM
void kernel(in ivec3 X, out vec4 T_out, out vec4 absorption_out, out vec4 scattering_out)
#else
void kernel(in ivec3 X, out vec4 T_out)
#endif
{
    vec3 x = vec3(X) + 0.5;
    vec3 v = vec3(0.0);
    vec4 T = vec4(0.0);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
    vec3 wsP = worldPosition(x);
    initial_conditions(wsP, uL, uDL, v, T, medium, mediumAlbedo);
    T_out = packFields(T, wsP.y);
#ifdef HAS_MEDIUM
    vec3 scattering = medium*mediumAlbedo;
    absorption_out = vec4(medium - scattering, 0.0);
    scattering_out = vec4(scattering, 0.0);
#endif
}
`,

'sim-initial-velocity': `
// Initial velocity, evaluated at the voxel faces

vec3 initialVelocity(in vec3 x)
{
    vec3 v = vec3(0.0);
    vec4 T = vec4(0.0);
    vec3 medium = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.0);
    initial_conditions(worldPosition(x), uL, uDL, v, T, medium, mediumAlbedo);
    return v;
}

void kernel(in ivec3 X, out vec4 V_out)
{
    vec3 c = vec3(X);
    V_out = vec4(initialVelocity(c + vec3(0.0, 0.5, 0.5)).x,
                 initialVelocity(c + vec3(0.5, 0.0, 0.5)).y,
                 initialVelocity(c + vec3(0.5, 0.5, 0.0)).z, 0.0);
}
`,

'sim-inject-velocity': `
// Apply the user's sources to the velocity field

uniform sampler3D V_sampler;
uniform sampler3D T_sampler;

vec3 injected(in vec3 x)
{
    vec3 wsP = worldPosition(x);
    vec3 v = sampleVelocity(V_sampler, x);
    if (collisionSDF(wsP, uTime, uL, uDL) < 0.0) return v;
    vec4 T = unpackFields(textureLod(T_sampler, x/vec3(uN), 0.0), wsP.y);
    vec3 vInflow      = vec3(0.0);
    vec4 Tinflow      = vec4(0.0);
    vec3 mediumInflow = vec3(0.0);
    vec3 mediumAlbedo = vec3(0.5);
    inject(wsP, uTime, uL, uDL, v, vInflow, T, Tinflow, mediumInflow, mediumAlbedo);
    return v + uDt*vInflow;
}

void kernel(in ivec3 X, out vec4 V_out)
{
    V_out = toHalf(vec4(injected(vec3(X) + vec3(0.0, 0.5, 0.5)).x,
                 injected(vec3(X) + vec3(0.5, 0.0, 0.5)).y,
                 injected(vec3(X) + vec3(0.5, 0.5, 0.0)).z, 0.0));
}
`,

'sim-noise': `
// A tiling, random, divergence-free vector field, used to synthesize turbulence below the scale of the grid.
// It is the curl of a vector potential made of gradient noise, scaled to have unit variance.

const int PERIOD = 16;    // number of noise cells across the texture
const float TEXELS = 4.0; // texels per noise cell

vec3 gradient(in ivec3 cell, in int seed)
{
    uvec3 q = uvec3((cell % PERIOD + PERIOD) % PERIOD) + uvec3(seed*131 + 17, seed*57 + 5, seed*23 + 11);
    // PCG3D, see "Hash Functions for GPU Rendering", Jarzynski & Olano (2020)
    q = q*1664525u + 1013904223u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    q ^= q >> 16u;
    q.x += q.y*q.z; q.y += q.z*q.x; q.z += q.x*q.y;
    return 2.0*vec3(q >> 8u)/16777216.0 - 1.0;
}

float gradientNoise(in vec3 p, in int seed)
{
    vec3 i = floor(p);
    vec3 f = p - i;
    vec3 u = f*f*f*(f*(f*6.0 - 15.0) + 10.0);
    float sum = 0.0;
    for (int n=ZERO; n<8; ++n)
    {
        ivec3 o = ivec3(n & 1, (n >> 1) & 1, (n >> 2) & 1);
        vec3 w = mix(1.0 - u, u, vec3(o));
        sum += w.x*w.y*w.z*dot(gradient(ivec3(i) + o, seed), f - vec3(o));
    }
    return sum;
}

vec3 potential(in vec3 p)
{
    return vec3(gradientNoise(p, 1), gradientNoise(p, 2), gradientNoise(p, 3));
}

void kernel(in ivec3 X, out vec4 noise_out)
{
    vec3 p = (vec3(X) + 0.5)/TEXELS;
    const vec2 e = vec2(0.02, 0.0);
    vec3 dx = (potential(p + e.xyy) - potential(p - e.xyy))/(2.0*e.x);
    vec3 dy = (potential(p + e.yxy) - potential(p - e.yxy))/(2.0*e.x);
    vec3 dz = (potential(p + e.yyx) - potential(p - e.yyx))/(2.0*e.x);
    noise_out = vec4(1.1*vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x), 0.0);
}
`,

'sim-openness': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Fraction of the thermal radiation emitted at each point which escapes from the gas, rather than being absorbed again nearby. This is
// close to zero inside a fireball, which therefore stays hot, and about a half at its surface, which cools quickly.
//
// The optical depth is found by stepping outwards in several directions, through coarser and coarser mips.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D activity_sampler;
uniform ivec3 uOpennessN;

float escape(in vec3 x, in vec3 dir)
{
    float depth = 0.0;
    float t = 0.0;
    for (int n=ZERO; n<9; ++n)
    {
        float dt = max(1.0, 0.7*t);
        vec3 uvw = (x + (t + 0.5*dt)*dir)/vec3(uN);
        if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) break;
        depth += dt*textureLod(activity_sampler, uvw, log2(dt)).y;
        if (depth > 8.0) break;
        t += dt;
    }
    return exp(-depth);
}

void kernel(in ivec3 X, out vec4 openness_out)
{
    vec3 x = (vec3(X) + 0.5)*vec3(uN)/vec3(uOpennessN);
    const float c = 0.57735;
    float sum = 0.0;
    for (int n=ZERO; n<14; ++n)
    {
        // towards the corners of a cube, then its faces
        vec3 dir = c*(2.0*vec3(ivec3(n, n >> 1, n >> 2) & 1) - 1.0);
        if (n >= 8) dir = vec3(equal(ivec3((n - 8) >> 1), ivec3(0, 1, 2)))*(((n & 1) == 0) ? 1.0 : -1.0);
        sum += escape(x, dir);
    }
    openness_out = vec4(sum/14.0);
}
`,

'sim-project': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Subtract the pressure gradient, which leaves the velocity field with the required divergence.
//
// The second output is the field to advect in the next step. Simply advecting the velocity, then projecting, is only first
// order accurate in time, and steadily drains energy from the flow. Instead, part of the force and pressure gradient is applied
// at the start of each step, and the rest at the end (at the other end of the trajectory). If they are split equally this
// is second order accurate, i.e. Crank-Nicolson, and amounts to advecting the velocity "reflected" by the projection:
//   "An Advection-Reflection Solver for Detail-Preserving Fluid Simulation", Zehnder, Narain & Thomaszewski (2018)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D V_sampler;
uniform floatSampler3D P_sampler;
uniform sampler3D coefficient_sampler;
uniform sampler3D aperture_sampler;
uniform sampler3D impulse_sampler;  // force applied at the end of the last step
uniform float uReflect;             // ratio of the impulse to apply at the start of the next step to this

void kernel(in ivec3 X, out vec4 V_out, out vec4 advected_out)
{
    // On open sides, extrapolate outwards from the nearest solved-for face
    ivec3 lo = uOpenLo;
    ivec3 hi = uN - 1 - uOpenHi;
    ivec3 Fx = ivec3(max(X.x, lo.x), clamp(X.yz, lo.yz, hi.yz));
    ivec3 Fy = ivec3(clamp(X.x, lo.x, hi.x), max(X.y, lo.y), clamp(X.z, lo.z, hi.z));
    ivec3 Fz = ivec3(clamp(X.xy, lo.xy, hi.xy), max(X.z, lo.z));

    vec3 v = vec3(texelFetch(V_sampler, Fx, 0).x, texelFetch(V_sampler, Fy, 0).y, texelFetch(V_sampler, Fz, 0).z);
    vec3 a = vec3(texelFetch(aperture_sampler, Fx, 0).x, texelFetch(aperture_sampler, Fy, 0).y, texelFetch(aperture_sampler, Fz, 0).z);
    vec3 b = vec3(texelFetch(coefficient_sampler, Fx, 0).x, texelFetch(coefficient_sampler, Fy, 0).y, texelFetch(coefficient_sampler, Fz, 0).z);

    const ivec2 e = ivec2(1, 0);
    vec3 dp = vec3(fetchFloat(P_sampler, Fx).x - fetchFloat(P_sampler, max(Fx - e.xyy, 0)).x,
                   fetchFloat(P_sampler, Fy).x - fetchFloat(P_sampler, max(Fy - e.yxy, 0)).x,
                   fetchFloat(P_sampler, Fz).x - fetchFloat(P_sampler, max(Fz - e.yyx, 0)).x);

    // There is no flow through walls or colliders
    vec3 flows = vec3(greaterThan(a, vec3(0.0))) * vec3(notEqual(ivec3(Fx.x, Fy.y, Fz.z), ivec3(0)));
    vec3 gradp = dp*b/max(a, vec3(1.0e-3));
#ifdef STRETCHED
    vec3 sx = voxelSize(vec3(Fx) + 0.5), sy = voxelSize(vec3(Fy) + 0.5), sz = voxelSize(vec3(Fz) + 0.5);
    gradp /= vec3(sx.y*sx.z, sy.x*sy.z, sz.x*sz.y); // (see sim-coefficients.glsl)
#endif
#ifdef SI_UNITS
    float compression = airCompression(heightAt(float(Fx.y) + 0.5));
    gradp /= vec3(compression, airCompression(heightAt(float(Fy.y))), compression); // (the same)
#endif
    V_out = toHalf(vec4(flows*(v - gradp), 0.0));

    vec3 impulse = vec3(texelFetch(impulse_sampler, Fx, 0).x, texelFetch(impulse_sampler, Fy, 0).y, texelFetch(impulse_sampler, Fz, 0).z);
    advected_out = toHalf(vec4(V_out.xyz + uReflect*flows*(impulse - gradp), 0.0));
}
`,

'sim-restrict-bricks': `
// Update the coarse field from the fine one, by averaging over the fine voxels within each coarse voxel

uniform sampler3D T_sampler;       // coarse field, kept where there are no bricks
uniform sampler3D pool_sampler;
uniform usampler3D table_sampler;

void kernel(in ivec3 X, out vec4 T_out)
{
    ivec3 F = X*uScale;
    ivec3 brick = F/BRICK;
    uvec4 tile = findBrick(table_sampler, brick);
    if (tile.a == 0u)
    {
        T_out = texelFetch(T_sampler, X, 0);
        return;
    }

    // each lookup averages 2^3 fine voxels
    vec3 corner = inPool(tile, brick, vec3(F));
    vec3 size = vec3(textureSize(pool_sampler, 0));
    int taps = uScale >> int(tile.a);
    vec4 sum = vec4(0.0);
    for (int k=0; k<taps; ++k)
    for (int j=0; j<taps; ++j)
    for (int i=0; i<taps; ++i)
        sum += textureLod(pool_sampler, (corner + 2.0*vec3(i, j, k) + 1.0)/size, 0.0);
    T_out = toHalf(sum/float(taps*taps*taps));
}
`,

'sim-surface': `
// Which way is out? Finds the direction in which the smoke gets thinner, in and around the surface of anything dense. This is smoothed over
// a few voxels, so that it is defined some way below the surface. The last channel is close to one wherever there is a surface. Also estimates the
// height above it (which is negative below it), in units of the smallest voxels. See billows.glsl

uniform sampler3D activity_sampler;
uniform ivec3 uSurfaceN;

// Fraction of light absorbed by a voxel of one of the coarser grids
float opacity(in vec3 uvw, in float lod)
{
    return 1.0 - exp(-exp2(lod)*textureLod(activity_sampler, uvw, lod).y);
}

void kernel(in ivec3 X, out vec4 surface_out, out vec4 height_out)
{
    vec3 uvw = (vec3(X) + 0.5)/vec3(uSurfaceN);
    vec3 outwards = vec3(0.0);
    float weight = 1.0;
    for (float lod=1.0; lod<4.0; ++lod)
    {
        vec3 e = exp2(lod)/vec3(uN);
        outwards -= weight*vec3(opacity(uvw + vec3(e.x, 0.0, 0.0), lod) - opacity(uvw - vec3(e.x, 0.0, 0.0), lod),
                                opacity(uvw + vec3(0.0, e.y, 0.0), lod) - opacity(uvw - vec3(0.0, e.y, 0.0), lod),
                                opacity(uvw + vec3(0.0, 0.0, e.z), lod) - opacity(uvw - vec3(0.0, 0.0, e.z), lod));
        weight *= 0.7;
    }
    float steepness = length(outwards);
    outwards /= max(steepness, 1.0e-6);

    // (but not if there is only a thin wisp)
    float thick = smoothstep(0.5, 0.95, opacity(uvw - 4.0*outwards/vec3(uN), 2.0));

    // So far this assumed that the voxels are cubes
    outwards /= voxelSize(uvw*vec3(uN));
    float scale = 1.0/max(length(outwards), 1.0e-6);
    surface_out = vec4(scale*outwards, thick*smoothstep(0.1, 0.5, steepness));

    // (each of the coarser grids blurs it over about twice the size of its voxels)
    float fine = 0.5 - opacity(uvw, 2.0);
    float coarse = 0.5 - opacity(uvw, 3.0);
    height_out = vec4(scale*mix(8.0*fine, 16.0*coarse, smoothstep(0.35, 0.5, abs(fine))));
}
`,

'sim-trace': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Follow the flow through each voxel center, both backwards and forwards in time over one timestep.
// The resulting displacements (in voxel units) are then used to advect every field.
//
// The domain may expand during the step, about the center of its floor. This just changes the mapping between a voxel
// of the new grid and its position in the old one, so it costs nothing extra: like a comoving grid in cosmology.
//
// This is compiled in two versions: for the regular grid, and for the tiles in which the flow is refined (see js/flow.js).
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D V_sampler;  // velocity at the start of the step
uniform float uDLold;         // voxel size at the start of the step

// Trajectories can leave through open sides (by at most a few voxels), but not through walls
vec3 confine(in vec3 x)
{
    return clamp(x, -8.0*vec3(uOpenLo), vec3(uN) + 8.0*vec3(uOpenHi));
}

#ifdef REFINED
uniform sampler3D flow_sampler;
uniform usampler3D flow_table_sampler;
vec3 speed(in vec3 x) { return (sampleVelocity(V_sampler, x) + sampleDetail(flow_sampler, flow_table_sampler, x))/voxelSize(x); }
#else
vec3 speed(in vec3 x) { return sampleVelocity(V_sampler, x)/voxelSize(x); }
#endif

// Third order Runge-Kutta (Ralston)
vec3 trace(in vec3 x, in float c)
{
    vec3 k1 = speed(x);
    vec3 k2 = speed(x + 0.50*c*k1);
    vec3 k3 = speed(x + 0.75*c*k2);
    return confine(x + c*(2.0*k1 + 3.0*k2 + 4.0*k3)/9.0);
}

void kernel(in ivec3 X, out vec4 back_out, out vec4 forward_out)
{
    vec3 x = vec3(X) + 0.5;
#ifdef REFINED
    x *= 0.5;
#endif
    float c = uDt/uDLold;
    float expanded = uDL/uDLold;
    back_out    = toHalf(vec4(trace(inVoxels(trueScale(x)*expanded), -c) - x, 0.0));
    forward_out = toHalf(vec4(inVoxels(trueScale(trace(x, c))/expanded) - x, 0.0));
}
`,

'sim-turbulence': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Turbulence below the scale of the grid.
//
// Vortices which the grid is too coarse to resolve are replaced by noise. Its strength is that expected of the next scales
// down in a turbulent cascade: a grid which just resolves vortices of size h and angular velocity w misses motions of speed
// about w*h, which then fall off with the cube root of size. This is in the spirit of:
//   "Wavelet Turbulence for Fluid Simulation", Kim, Thurey, James & Gross (2008)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D noise_sampler;
uniform sampler3D vorticity_sampler;
uniform sampler3D offsets0_sampler;
uniform sampler3D offsets1_sampler;
uniform vec2  uNoiseWeights;
uniform vec3  uNoiseShift0;
uniform vec3  uNoiseShift1;
uniform float uNoisePhase;
uniform float uTurbulence;

// Displacement due to the unresolved motion over the timestep, in voxel units
vec3 turbulentDisplacement(in vec3 x)
{
    vec3 uvw = x/vec3(uN);
    float amplitude = uTurbulence*min(1.0, uDt*textureLod(vorticity_sampler, uvw, 0.0).w);
    if (amplitude < 0.01) return vec3(0.0);
    vec3 c0 = trueScale(x) + textureLod(offsets0_sampler, uvw, 0.0).xyz + 48.0*uNoiseShift0;
    vec3 c1 = trueScale(x) + textureLod(offsets1_sampler, uvw, 0.0).xyz + 48.0*uNoiseShift1;
    vec3 sum = vec3(0.0);
    float frequency = 1.0/3.0;  // of the largest vortices, per voxel
    float octaves = log2(float(uScale)) + 1.0 - float(brickLevel);
    float phase = uNoisePhase;
#ifdef REFINED_FLOW
    const float SKIP = 1.0; // (the refined flow includes the largest of them)
#else
    const float SKIP = 0.0;
#endif
    for (float n=0.0; n<octaves; ++n)
    {
        // The pattern drifts through the gas, so that vortices come and go in about the time they take to turn over (which is less for small
        // ones). Otherwise each would keep stirring the same bit of gas, which draws out its surface into something like fur.
        vec3 drift = phase*vec3(sin(2.4*n + 0.6), cos(2.4*n + 0.6), sin(1.7*n + 2.0));
        if (n >= SKIP) sum += amplitude*(uNoiseWeights.x*textureLod(noise_sampler, (c0*frequency + drift)/16.0, 0.0).xyz +
                                         uNoiseWeights.y*textureLod(noise_sampler, (c1*frequency - drift)/16.0, 0.0).xyz);
        amplitude *= 0.79;
        frequency *= 2.03;
        phase *= 1.6;
    }
    return sum;
}
`,

'sim-vorticity': `
// Vorticity at voxel centers (xyz), and its magnitude (w)

uniform sampler3D V_sampler;

void kernel(in ivec3 X, out vec4 W_out)
{
    vec3 x = vec3(X) + 0.5;
    vec3 ddx = sampleVelocity(V_sampler, x + vec3(1.0, 0.0, 0.0)) - sampleVelocity(V_sampler, x - vec3(1.0, 0.0, 0.0));
    vec3 ddy = sampleVelocity(V_sampler, x + vec3(0.0, 1.0, 0.0)) - sampleVelocity(V_sampler, x - vec3(0.0, 1.0, 0.0));
    vec3 ddz = sampleVelocity(V_sampler, x + vec3(0.0, 0.0, 1.0)) - sampleVelocity(V_sampler, x - vec3(0.0, 0.0, 1.0));
    vec3 size = voxelSize(x);
    ddx /= size.x;
    ddy /= size.y;
    ddz /= size.z;
    vec3 curl = vec3(ddy.z - ddz.y, ddz.x - ddx.z, ddx.y - ddy.x) * 0.5/uDL;
    W_out = vec4(curl, length(curl));
}
`,

'structure-activity': `
// Copy whether there is anything in each brick to an image, with the horizontal slices laid out side by side, for the CPU to read

uniform sampler3D blocks_sampler;
uniform ivec3 uBricks;
uniform int uColumns;
layout(location = 0) out vec4 activity_out;

void main()
{
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 slice = p/uBricks.xy;
    ivec3 brick = ivec3(p - slice*uBricks.xy, slice.x + slice.y*uColumns);
    activity_out = (brick.z < uBricks.z) ? texelFetch(blocks_sampler, brick, 0) : vec4(0.0);
}
`,

'structure-blocks': `
// What is there in each brick?
//
//      r:  one if there is anything solid, so that rays can skip over empty ones
//      g:  one if something is moving, or about to
//      b:  one if there is a fire
//      a:  one if there are any loose blocks

uniform sampler3D summary_sampler;

void kernel(in ivec3 X, out vec4 block_out)
{
    float most = 0.0;
    float fire = 0.0;
    for (int n=0; n<8; ++n)
    {
        vec4 summary = texelFetch(summary_sampler, 2*X + ivec3(n & 1, (n >> 1) & 1, n >> 2), 0);
        most = max(most, summary.a);
        fire = max(fire, summary.b);
    }
    block_out = vec4(greaterThan(vec4(most, most, fire, most), vec4(0.2, 0.9, 0.0, 0.6)));
}
`,

'structure-busy': `
// In which bricks of a city could something happen during this step? Most of it stands still most of the time, so the others are left out. This is
// written to a texture with one texel for each brick:
//
//      1    anything can happen here
//      0.5  there is only a fire, or the light of the flash. That is slow enough to update these bricks in turn, every few steps
//      0    nothing

uniform sampler3D blocks_sampler;  // what each brick contains, see structure-blocks.glsl
uniform int uTurn;                 // whose turn is it?
const int TURNS = 4;

void kernel(in ivec3 X, out vec4 busy_out)
{
    busy_out = vec4(0.0);
    if (texelFetch(structure_table, X, 0).a == 0u) return;

    // Whatever is in the next brick can spread to this one
    vec4 near = vec4(0.0);
    for (int n=ZERO; n<27; ++n)
        near = max(near, texelFetch(blocks_sampler, clamp(X + ivec3(n % 3, (n/3) % 3, n/9) - 1, ivec3(0), textureSize(blocks_sampler, 0) - 1), 0));
    float busy = near.g;

    // The strongest load on any part of this brick. (Rubble can also be blown about by the wind)
    float least = (near.a > 0.0) ? 120.0 : 0.5*LEAST_LOAD;
    for (int n=ZERO; n<9; ++n)
    {
        if (busy > 0.0) break;
        ivec3 P = 8*X + ((n == 8) ? ivec3(4) : 7*ivec3(n & 1, (n >> 1) & 1, n >> 2));
        float acting;
        if (pressureAt(P, gasPosition(P), acting) > least) busy = 1.0;
    }
    if (length(groundPosition(8*X + 4).xz) < uCrater.x + 6.0*uStructureH) busy = 1.0;

    bool lit = (1.3*uFlashEnergy.y*exposureAt(vec3(8*X + 4)) > LEAST_EXPOSURE);
    if (busy == 0.0 && (near.b > 0.0 || lit) && (X.x + 2*X.y + 3*X.z + uTurn) % TURNS == 0) busy = 0.5;
    busy_out = vec4(busy);
}
`,

'structure-common': `
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Buildings and trees (see js/structure.js), stored as voxels in a box which stays the same size, while the domain of the gas expands
// around it. Positions named s below are relative to the center of the floor, which both boxes share.
//
// Only the bricks of 8^3 voxels near buildings are stored, one after another in a "pool" texture. The state of each voxel is:
//      r:  what it is, see describe() below (zero if it is empty). The names of the materials are defined by js/structure.js
//      g:  damage: 0 if it is intact, 0.5 if only the frame of the building is left, and 1 once it has broken loose.
//          (For empty voxels, this is the mass of anything there which just turned to dust)
//      b:  how fiercely it is burning
//      a:  fuel left to burn
//
// There is also a summary of this, at a quarter of the resolution but covering the whole box:
//      r:  fraction which is solid
//      g:  how much of it turned to dust in the last step
//      b:  fire
//      a:  zero if there is nothing there, 0.5 if it is intact, 0.75 if some of it is loose, and 1 if that is still moving (only the first or last in models)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D  structure_sampler;   // the pool
uniform usampler3D structure_table;     // position of each brick within it (the last channel is zero if it is not stored)
uniform sampler3D  summary_sampler;
uniform sampler3D  movement_sampler;    // mean velocity of the loose blocks in each voxel of the summary, and what fraction of it they fill (only in models)
uniform ivec3 uStructureN;              // resolution
uniform float uStructureH;              // size of the voxels

// State of a voxel, which also sets whether it is stored
vec4 structureState(in ivec3 X, out bool stored)
{
    stored = false;
    if (any(lessThan(X, ivec3(0))) || any(greaterThanEqual(X, uStructureN))) return vec4(0.0);
    uvec4 tile = texelFetch(structure_table, X >> 3, 0);
    stored = (tile.a != 0u);
    return stored ? texelFetch(structure_sampler, ivec3(tile.xyz)*8 + (X & 7), 0) : vec4(0.0);
}

// What a voxel is made of, and a number from 0 to 1 which varies between buildings
int describe(in float r, out float shade)
{
    int code = int(r*255.0 + 0.5);
    shade = float(code & 31)/31.0;
    return code >> 5;
}

vec3 structureCoordinates(in vec3 s)
{
    return s/(uStructureH*vec3(uStructureN)) + vec3(0.5, 0.0, 0.5);
}

// Interpolated summary at a point (zero outside the box)
vec4 sampleStructure(in vec3 s)
{
    vec3 uvw = structureCoordinates(s);
    if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) return vec4(0.0);
    return textureLod(summary_sampler, uvw, 0.0);
}

// The velocity of any debris at a point, and how much of it there is. (Only for an object defined by the scene)
vec4 sampleDebris(in vec3 s)
{
    vec3 uvw = structureCoordinates(s);
    if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) return vec4(0.0);
    vec4 movement = textureLod(movement_sampler, uvw, 0.0);
    return vec4(movement.xyz/max(1.0e-3, movement.w), movement.w);
}
`,

'structure-initial': `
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
`,

'structure-load': `
// How hard the gas presses on the buildings of a city. Shared by the kernels which find out where something could happen, and what does

uniform sampler3D V_sampler;      // velocity of the gas
uniform floatSampler3D U0_sampler;     // state of the gas during the blast
uniform floatSampler3D U1_sampler;
uniform ivec3 uBlastN;            // size of the grid which that is stored on
uniform bool  uBlasting;
uniform float uPeak;              // the peak of the shock wave, relative to what the grid can resolve
uniform vec3  uShock;             // beyond the domain of the gas: where the shock wave starts and ends this step, and its pressure
uniform vec3  uFlash;             // position of the center of the fireball
uniform vec2  uFlashEnergy;       // thermal energy which it radiated, as joules over 4 pi, during this step, and during the last few (see structure-busy.glsl)

// Position relative to the center of the floor, in meters
vec3 groundPosition(in ivec3 X) { return (vec3(X) + 0.5 - vec3(0.5, 0.0, 0.5)*vec3(uStructureN))*uStructureH; }

// Position within the domain of the gas, in voxel units
vec3 gasPosition(in ivec3 X) { return inVoxels(groundPosition(X)/uDL); }

bool inGas(in vec3 x) { return all(greaterThan(x, vec3(0.0))) && all(lessThan(x, vec3(uN))); }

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
    ivec3 G = clamp(ivec3(x*vec3(uBlastN)/vec3(uN)), ivec3(0), uBlastN - 1);
    toPrimitive(fetchFloat(U0_sampler, G), fetchFloat(U1_sampler, G), a, b);
    return uPeak*(abs(b.x - airPressure(heightAt(x.y))) + 0.5*a.x*dot(v, v));
}

// Energy of the flash which falls on each square meter of a surface facing it, per unit of uFlashEnergy
float exposureAt(in vec3 X)
{
    vec3 ray = uFlash - X - 0.5;
    return 1.0/(dot(ray, ray)*uStructureH*uStructureH);
}

const float LEAST_LOAD = 1.0e3;      // pressures below this do nothing, in Pascals
const float LEAST_EXPOSURE = 1.0e4;  // neither does less energy than this
`,

'structure-model': `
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
`,

'structure-pieces': `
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
    vec3 x = inVoxels(s/uDL);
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
        vec3 uvw = inVoxels(x/uDL)/vec3(uN);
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
`,

'structure-summary': `
// Summarize the state of the buildings at a quarter of the resolution (see structure-common.glsl)

#ifdef HAS_MODEL
uniform sampler3D motion_sampler;
#else
uniform sampler3D map_sampler;
uniform sampler3D busy_sampler;
uniform bool uAll; // or only the bricks which could have changed? (see structure-busy.glsl)

// Is a loose block about to fall, or be squashed by others on top of it?
bool unsettled(in ivec3 X)
{
    bool stored;
    vec4 below = structureState(X - ivec3(0, 1, 0), stored);
    if (below.r > 0.0) return below.g >= 1.0;
    return stored && X.y > int(floor(texelFetch(map_sampler, ivec3(X.xz, 0), 0).w/uStructureH));
}
#endif
#ifdef HAS_MODEL
void kernel(in ivec3 X, out vec4 summary_out, out vec4 movement_out)
#else
void kernel(in ivec3 X, out vec4 summary_out)
#endif
{
    summary_out = vec4(0.0);
#ifdef HAS_MODEL
    movement_out = vec4(0.0);
#endif
    uvec4 tile = texelFetch(structure_table, X >> 1, 0);
    if (tile.a == 0u) return;
#ifndef HAS_MODEL
    if (!uAll && texelFetch(busy_sampler, X >> 1, 0).r == 0.0)
    {
        // Leave it as it is
    #ifdef CPU
        summary_out = texelFetch(summary_sampler, X, 0);
        return;
    #else
        discard;
    #endif
    }
    bool loose = false, moving = false;
#endif
    ivec3 corner = ivec3(tile.xyz)*8 + (X & 1)*4;
    float solid_ = 0.0;
    float dust = 0.0;
    float fire = 0.0;
    for (int n=ZERO; n<64; ++n)
    {
        ivec3 p = corner + ivec3(n & 3, (n >> 2) & 3, n >> 4);
        vec4 state = texelFetch(structure_sampler, p, 0);
        if (state.r > 0.0) solid_ += 1.0;
        else dust += state.g;
        fire += state.b;
    #ifdef HAS_MODEL
        if (state.r > 0.0 && state.g >= 1.0) movement_out += vec4(texelFetch(motion_sampler, p, 0).xyz, 1.0)/64.0;
    #else
        if (state.r > 0.0 && state.g >= 1.0) { loose = true; if (!moving) moving = unsettled(4*X + p - corner); }
        else if (state.g > (state.r > 0.0 ? 0.55 : 0.0)) moving = true; // (a frame which could give way, or something which just turned to dust)
    #endif
    }
    summary_out = vec4(vec3(solid_, 1.5*dust, fire)/64.0, solid_ > 0.0 ? 1.0 : 0.0);
#ifndef HAS_MODEL
    summary_out.a = moving ? 1.0 : loose ? 0.75 : (solid_ > 0.0) ? 0.5 : 0.0;
#endif
}
`,

'structure-update': `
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
uniform sampler3D busy_sampler;   // (see structure-busy.glsl)
uniform ivec3 uMove;
uniform bool  uReact;             // apply damage and fire this time?
uniform float uMoveDt;            // time available for each move
uniform int   uSeed;
uniform float uFireSpeed;         // speeds up the spread of fire
uniform float uSlowDt;            // time since the last turn of those bricks which are only updated every few steps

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
        bool slow = (texelFetch(busy_sampler, X/8, 0).r < 0.75);
        float dt = slow ? uSlowDt : uDt;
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
            if (load > LEAST_LOAD)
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
                    if (supports < 2.0 && random.y < 1.0 - exp(-dt/0.25)) state.g = 1.0;
                }

                // A damaged frame can give way under the weight of whatever stands on it
                vec4 map = texelFetch(map_sampler, ivec3(X.xz, 0), 0);
                float weight = map.w + map.x - (float(X.y) + 0.5)*uStructureH; // (as the height of building above)
                if (framed && state.g > 0.55 && random.y < dt*0.9*(state.g - 0.5)*max(0.0, weight - 25.0)/60.0) state.g = 1.0;
            }

            if (state.g >= 1.0)
            {
                state.g = 1.0;
                if (random.z < 0.5) { state_out = dust(material); return; }
            }
            else state.g = min(254.0/255.0, dither(state.g, random.z));
        }

        // The flash sets fire to whatever faces it. About 1 J/mm^2 is enough to char wood and ignite paper and cloth
        float exposure = (slow ? uFlashEnergy.y : uFlashEnergy.x)*exposureAt(vec3(X));
        if (exposed && exposure > LEAST_EXPOSURE)
        {
            if (visible(vec3(X) + 0.5 + normalize(uFlash - vec3(X) - 0.5), uFlash))
            {
                float chance = 1.0 - exp(-exposure/2.5e6*((material == TREE || material == WOOD) ? 1.0 : 0.35));
                if (state.a > 0.02 && uniformRandom(X/2, 77 + uSeed).z < chance) state.b = max(state.b, 0.3);
            }
        }

        // Fire spreads to its neighbors, and upwards fastest
        if (state.a > 0.02)
        {
            float near = max(max(max(east.b, west.b), max(south.b, north.b)), max(above.b, 3.0*fetchState(X - up).b));
            if (state.b <= 0.0 && random.x < 1.0 - exp(-dt*uFireSpeed*0.02*near)) state.b = 0.1;
        }
        if (state.b > 0.0)
        {
            state.b = (state.a > 0.02) ? dither(min(1.0, state.b + dt*uFireSpeed*0.03), random.y) : dither(state.b - 0.1*dt*uFireSpeed, random.y);
            state.a = dither(state.a - dt*uFireSpeed*0.004*state.b, random.z);
            if (state.a <= 0.02 && !loose && !framed && random.x < dt*uFireSpeed*0.03) state.g = 1.0; // burnt out shells collapse
        }
    }
    state_out = state;
}
`,

};
