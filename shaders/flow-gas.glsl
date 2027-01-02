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
