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
