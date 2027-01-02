//////////////////////////////////////////////////////////////////////////////////////////////////////
// Subtract the velocity of the coarse grid again. Since that is now the average of the refined flow, what is left has some divergence, but only at the scale of the
// fine voxels. Anything larger is dealt with by the pressure on the coarse grid.
//
// The last channel is the specific volume (i.e. one over the density) at the center of the voxel, or zero if it is solid.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D flow_sampler;         // the result of flow-correct.glsl
uniform sampler3D V_sampler;            // that of flow-restrict.glsl

void kernel(in ivec3 X, out vec4 flow_out)
{
    findTile(X);
    vec4 velocity = fetchOwn(flow_sampler, ivec3(0));
    flow_out = vec4(0.0);
    for (int axis=ZERO; axis<3; ++axis) flow_out[axis] = velocity[axis] - sampleComponent(V_sampler, 0.5*(vec3(X) + 0.5 - 0.5*axisVector(axis)), axis);

    vec3 x = 0.5*(vec3(X) + 0.5);
    vec3 wsP = worldPosition(x);
    bool solid = any(lessThan(x, -1.0e3*vec3(uOpenLo))) || any(greaterThan(x, vec3(uN) + 1.0e3*vec3(uOpenHi))); // (beyond the walls of the domain)
    solid = solid || collisionSDF(wsP, uTime, uL, 0.5*uDL) < 0.0;
#ifdef HAS_STRUCTURE
    solid = solid || wsP.y < groundLevel(wsP.xz - 0.5*uL.xz);
#endif
    flow_out.w = solid ? 0.0 : 1.0/gasDensity(x, smokeAt(x));
    flow_out = toHalf(flow_out);
}
