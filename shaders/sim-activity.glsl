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
