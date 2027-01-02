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
