//////////////////////////////////////////////////////////////////////////////////////////////////////
// Second stage of velocity advection, then add the forces.
//
// Advecting the result of the first stage back again should recover the original field. The difference measures the
// error of the round trip, so subtracting half of it cancels most of the numerical diffusion which otherwise smears
// away the small vortices. This is the MacCormack scheme of:
//   "An Unconditionally Stable MacCormack Method", Selle, Fedkiw, Kim, Liu & Rossignac (2008)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D V_sampler;        // field being advected (see sim-project.glsl)
uniform sampler3D V1_sampler;       // result of the first stage
uniform sampler3D back_sampler;     // backward displacements
uniform sampler3D forward_sampler;  // forward displacements
uniform sampler3D W_sampler;        // vorticity
uniform floatSampler3D P_sampler;        // pressure (of the previous step)
uniform sampler3D T_sampler;        // temperature
#ifdef HAS_MEDIUM
uniform sampler3D absorption_sampler;
uniform sampler3D scattering_sampler;
#endif
uniform float uVorticityScale;
uniform float uImplicit;            // fraction of the force applied at the end of the step
uniform float uMomentumKept;        // fraction of the velocity left after drag

#ifdef AMBIENT_INFLOW
bool entered(in vec3 p) { return any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(uN))); } // (see sim-advect-velocity.glsl)
#else
bool entered(in vec3 p) { return false; }
#endif

#define FETCH(i, j, k, C) texelFetch(V_sampler, clamp(q + ivec3(i, j, k), ivec3(0), uN - 1), 0).C

// Each component has its own macro-generated function, since each lives at different points
#define CORRECT(NAME, C, OFFSET)                                                                        \
float NAME(in vec3 x)                                                                                   \
{                                                                                                       \
    vec3 invN = 1.0/vec3(uN);                                                                           \
    vec3 back    = textureLod(back_sampler,    x*invN, 0.0).xyz;                                        \
    vec3 forward = textureLod(forward_sampler, x*invN, 0.0).xyz;                                        \
    float v0  = textureLod(V_sampler,  (x + OFFSET)*invN, 0.0).C;                                       \
    float v1  = textureLod(V1_sampler, (x + OFFSET)*invN, 0.0).C;                                       \
    if (entered(x + back)) return v1;                                                                   \
    float v0r = textureLod(V1_sampler, (x + forward + OFFSET)*invN, 0.0).C;                             \
    float v = v1 + 0.5*(v0 - v0r);                                                                      \
    /* limit to the range of the values interpolated by the first stage, which guarantees stability */  \
    ivec3 q = ivec3(floor(x + back + OFFSET - 0.5));                                                    \
    vec4 a = vec4(FETCH(0,0,0,C), FETCH(1,0,0,C), FETCH(0,1,0,C), FETCH(1,1,0,C));                      \
    vec4 b = vec4(FETCH(0,0,1,C), FETCH(1,0,1,C), FETCH(0,1,1,C), FETCH(1,1,1,C));                      \
    vec4 lo = min(a, b);                                                                                \
    vec4 hi = max(a, b);                                                                                \
    return clamp(v, min(min(lo.x, lo.y), min(lo.z, lo.w)), max(max(hi.x, hi.y), max(hi.z, hi.w)));      \
}
CORRECT(correct_u, x, vec3(0.5, 0.0, 0.0))
CORRECT(correct_v, y, vec3(0.0, 0.5, 0.0))
CORRECT(correct_w, z, vec3(0.0, 0.0, 0.5))

vec3 acceleration(in vec3 x)
{
    vec3 invN = 1.0/vec3(uN);
    vec3 uvw = x*invN;
    vec3 v = sampleVelocity(V1_sampler, x);
    float P = uDL*fetchFloat(P_sampler, clamp(ivec3(x), ivec3(0), uN - 1)).x;
    vec3 wsP = worldPosition(x);
    vec3 size = voxelSize(x);
    vec4 T = unpackFields(textureLod(T_sampler, uvw, 0.0), wsP.y);
#ifdef HAS_MEDIUM
    vec3 medium = textureLod(absorption_sampler, uvw, 0.0).rgb + textureLod(scattering_sampler, uvw, 0.0).rgb;
#else
    vec3 medium = vec3(0.0);
#endif
    vec3 f = externalForces(wsP, uTime, uL, uDL, v, P, T, medium);

    // Vorticity confinement pushes the flow around regions of concentrated vorticity, to counteract their decay:
    //   "Visual Simulation of Smoke", Fedkiw, Stam & Jensen (2001)
    if (uVorticityScale > 0.0)
    {
        vec3 w = textureLod(W_sampler, uvw, 0.0).xyz;
        vec3 eta = vec3(textureLod(W_sampler, uvw + vec3(invN.x, 0.0, 0.0), 0.0).w - textureLod(W_sampler, uvw - vec3(invN.x, 0.0, 0.0), 0.0).w,
                        textureLod(W_sampler, uvw + vec3(0.0, invN.y, 0.0), 0.0).w - textureLod(W_sampler, uvw - vec3(0.0, invN.y, 0.0), 0.0).w,
                        textureLod(W_sampler, uvw + vec3(0.0, 0.0, invN.z), 0.0).w - textureLod(W_sampler, uvw - vec3(0.0, 0.0, invN.z), 0.0).w)/size;
        vec3 confinement = cross(eta/(length(eta) + 1.0e-6), w);
#ifdef SI_UNITS
        // dimensionally consistent form, so that the scale is a pure number independent of resolution and timestep
        confinement *= uVorticityScale*uDL*size*min(length(w), 0.5/uDt);
#else
        // (scenes in arbitrary units can ask for more than is stable, so never speed up by more than 2% at a time)
        confinement *= uVorticityScale*uDL;
        confinement *= min(1.0, 0.02*length(v)/max(1.0e-12, uDt*length(confinement)));
#endif
        f += confinement;
    }
    return f;
}

void kernel(in ivec3 X, out vec4 V_out, out vec4 impulse_out)
{
    vec3 xu = vec3(X) + vec3(0.0, 0.5, 0.5);
    vec3 xv = vec3(X) + vec3(0.5, 0.0, 0.5);
    vec3 xw = vec3(X) + vec3(0.5, 0.5, 0.0);
    vec3 impulse = uImplicit*uDt*vec3(acceleration(xu).x, acceleration(xv).y, acceleration(xw).z);
    V_out = toHalf(vec4(uMomentumKept*vec3(correct_u(xu), correct_v(xv), correct_w(xw)) + impulse, 0.0));
    impulse_out = toHalf(vec4(impulse, 0.0));
}
