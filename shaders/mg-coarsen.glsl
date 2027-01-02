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
