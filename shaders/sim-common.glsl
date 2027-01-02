//////////////////////////////////////////////////////////////////////////////////////////////////////
// Shared by all the simulation kernels.
//
// The grid is staggered (marker-and-cell). With h the voxel size, and voxel (i, j, k) having its center at
// (i+1/2, j+1/2, k+1/2)*h, the components of the velocity texel (i, j, k) live on the lower faces of the voxel:
//
//      V.x  at  (i,     j+1/2, k+1/2)*h
//      V.y  at  (i+1/2, j,     k+1/2)*h
//      V.z  at  (i+1/2, j+1/2, k    )*h
//
// while pressure and all the advected scalars live at voxel centers.
// Positions named x below are in "voxel units", i.e. x = wsP/h, so the domain is the box [0, uN].
// (That is if all the voxels are the same size. If not, see grid.glsl)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform ivec3 uN;       // resolution of the velocity and pressure grid
uniform vec3  uL;       // world-space extents of the grid
uniform float uDL;      // world-space size of the (smallest) voxels (h)
uniform ivec3 uOpenLo;  // per axis: 1 if the lower side of the domain is open, 0 if it is a solid wall
uniform ivec3 uOpenHi;  // per axis: 1 if the upper side of the domain is open, 0 if it is a solid wall
uniform float uTime;
uniform float uDt;

// These can be used by user programs:
#define timestep uDt
float pressure_ratio = 1.0;  // pressure of the gas, relative to the undisturbed air (this only varies during a blast)

// Trilinearly interpolated velocity at any point (the offsets account for the staggering)
vec3 sampleVelocity(in sampler3D V, in vec3 x)
{
    vec3 invN = 1.0/vec3(uN);
    return vec3(textureLod(V, (x + vec3(0.5, 0.0, 0.0))*invN, 0.0).x,
                textureLod(V, (x + vec3(0.0, 0.5, 0.0))*invN, 0.0).y,
                textureLod(V, (x + vec3(0.0, 0.0, 0.5))*invN, 0.0).z);
}

// Round to the nearest value which a 16-bit float can represent. Graphics hardware may round towards zero when writing to
// half float textures. The loss is tiny, but always in the same direction, so over many steps it would slow the flow down.
vec4 toHalf(in vec4 v)
{
#ifdef CPU
    return v; // (this is already done when writing)
#else
    return uintBitsToFloat((floatBitsToUint(v) + 0x1000u) & 0xffffe000u);
#endif
}
