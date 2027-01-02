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
