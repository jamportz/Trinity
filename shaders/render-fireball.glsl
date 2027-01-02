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
