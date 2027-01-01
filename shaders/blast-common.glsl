//////////////////////////////////////////////////////////////////////////////////////////////////////
// Compressible gas dynamics, used for the blast phase of explosions (see js/blast.js).
//
// The conserved quantities are stored at voxel centers, per unit volume, in two textures:
//      U0 = (density, momentum)
//      U1 = (total energy, density times each of the passive scalars T.gba)
//
// SI units are assumed (see atmosphere.glsl). Air is treated as an ideal gas with a ratio of specific heats of 1.4.
//////////////////////////////////////////////////////////////////////////////////////////////////////

const float GAMMA = 1.4;

// Primitive variables: a = (density, velocity), b = (pressure, scalars)
void toPrimitive(in vec4 U0, in vec4 U1, out vec4 a, out vec4 b)
{
    float rho = max(U0.x, 1.0e-4);
    vec3 v = U0.yzw/rho;
    float p = (GAMMA - 1.0)*(U1.x - 0.5*rho*dot(v, v));
    a = vec4(rho, v);
    b = vec4(max(p, 1.0), U1.yzw/rho);
}

void toConserved(in vec4 a, in vec4 b, out vec4 U0, out vec4 U1)
{
    U0 = vec4(a.x, a.x*a.yzw);
    U1 = vec4(b.x/(GAMMA - 1.0) + 0.5*a.x*dot(a.yzw, a.yzw), a.x*b.yzw);
}
