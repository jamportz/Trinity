//////////////////////////////////////////////////////////////////////////////////////////////////////
// Second stage of advection of the refined flow (MacCormack, see sim-correct-velocity.glsl), then add the forces. The result is the whole velocity, rather than
// just the detail.
//
// The forces are those on the coarse grid, apart from what is due to differences in density which that can't resolve. This is the buoyancy of each fine voxel relative to its
// surroundings, i.e. to the gas in the coarse voxels there. (Its buoyancy relative to the undisturbed air would be far too much, since inside a fireball nearly all of that is balanced
// by the pressure, which also accelerates light gas more than heavy gas).
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D flow_sampler;         // the detail which is to be advected, at the start of the step,
uniform usampler3D flow_table_sampler;  // and where to find it
uniform sampler3D flow1_sampler;        // the result of the first stage (in the new tiles)
uniform usampler3D flow1_table_sampler;
uniform sampler3D forward_sampler;      // forward displacements (also in the new tiles)
uniform sampler3D V_sampler;            // on the coarse grid: the velocity to be advected at the start of the step (see sim-project.glsl),
uniform sampler3D V2_sampler;           // the same after advection, with the forces,
uniform sampler3D V1_sampler;           // and after injecting more gas
uniform sampler3D impulse_sampler;
uniform float uMomentumKept;

float advected(in vec3 face, in int axis)
{
    vec3 x = 0.5*face;
    vec3 p = x + sampleOwn(back_sampler, face);
    if (any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(uN)))) // (it has just entered)
        return sampleComponent(V2_sampler, x, axis) - sampleComponent(impulse_sampler, x, axis);

    float w1 = fetchOwn(flow1_sampler, ivec3(0))[axis];
    vec3 q;
    if (findFlow(flow_table_sampler, p, q))
    {
        float w0  = sampleDetail(flow_sampler, flow_table_sampler, x, axis);
        float w0r = sampleDetail(flow1_sampler, flow1_table_sampler, x + sampleOwn(forward_sampler, face), axis);
        ivec3 a = ivec3(floor(q + 0.5*axisVector(axis) - 0.5));
        float lo = 1.0e10, hi = -1.0e10;
        for (int n=ZERO; n<8; ++n)
        {
            float w = texelFetch(flow_sampler, a + ivec3(n & 1, (n >> 1) & 1, n >> 2), 0)[axis];
            lo = min(lo, w);
            hi = max(hi, w);
        }
        w1 = clamp(w1 + 0.5*(w0 - w0r), lo, hi);
    }
    return uMomentumKept*(sampleComponent(V_sampler, p, axis) + w1);
}

float buoyancy(in vec3 x, in vec4 q)
{
    vec3 wsP = worldPosition(x);
    return externalForces(wsP, uTime, uL, uDL, vec3(0.0), 0.0, unpackFields(q, wsP.y), vec3(0.0)).y;
}

void kernel(in ivec3 X, out vec4 flow_out)
{
    findTile(X);
    flow_out = vec4(0.0);
    for (int axis=ZERO; axis<3; ++axis)
    {
        vec3 face = vec3(X) + 0.5 - 0.5*axisVector(axis);
        vec3 x = 0.5*face;
        flow_out[axis] = advected(face, axis) + sampleComponent(impulse_sampler, x, axis) + sampleComponent(V1_sampler, x, axis) - sampleComponent(V2_sampler, x, axis);
    }
    vec3 x = 0.5*(vec3(X) + vec3(0.5, 0.0, 0.5));
    vec4 fine = smokeAt(x), coarse = textureLod(T2_sampler, x/vec3(uN), 0.0);
    flow_out.y += uDt*(buoyancy(x, fine) - buoyancy(x, coarse)*density(x, coarse)/density(x, fine));
    flow_out = toHalf(flow_out);
}
