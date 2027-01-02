// Where are the voxels in the scene? (See grid.glsl)

// Texture coordinates in the volume of a point in the scene, and the opposite
vec3 toVolume(in vec3 pos)
{
#ifdef STRETCHED
    return inVoxels((pos - uVolMin - GRID_CENTER*uL)/uDL)/vec3(uN);
#else
    return (pos - uVolMin)/uL;
#endif
}

vec3 fromVolume(in vec3 uvw) { return uVolMin + worldPosition(uvw*vec3(uN)); }

// Size of the voxels there relative to the smallest: on average,
float sizeAt(in vec3 uvw) { return dot(voxelSize(uvw*vec3(uN)), vec3(1.0/3.0)); }

// and how far it is through one in the given direction
float sizeAlong(in vec3 uvw, in vec3 dir)
{
#ifdef STRETCHED
    return 1.0/length(dir/voxelSize(uvw*vec3(uN)));
#else
    return 1.0;
#endif
}
