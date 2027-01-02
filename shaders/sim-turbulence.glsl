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
