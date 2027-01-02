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
