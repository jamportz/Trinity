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
