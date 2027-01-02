//////////////////////////////////////////////////////////////////////////////////////////////////////
// Where the voxels are.
//
// In most scenes, nearly everything worth seeing happens in the middle of the domain. So the voxels can be smaller there than they are further out. The size
// of a voxel along each axis only depends on its position along that axis. So as far as most of the program is concerned, this is still a regular
// grid, and anything which just moves values around in it can ignore the difference. Positions are given in two ways:
//
//   - in voxels, from 0 to uN (or as texture coordinates, from 0 to 1, which only differ by a factor of uN)
//   - or true to scale, in units of the smallest voxels (uDL), relative to the center of the floor
//
// Going outwards from there, the voxels all have the same size up to a certain point (uCore, as a fraction of the way to the sides, in voxels). After that they
// get steadily larger.
//////////////////////////////////////////////////////////////////////////////////////////////////////

const vec3 GRID_CENTER = vec3(0.5, 0.0, 0.5); // the center of the floor, in texture coordinates,
const vec3 GRID_REACH  = vec3(0.5, 1.0, 0.5); // and the distance from there to the sides

#ifdef STRETCHED
uniform vec3 uCore;
uniform vec3 uGrowth;  // how quickly the size increases

// From a position in voxels to one which is true to scale
vec3 trueScale(in vec3 x)
{
    vec3 reach = GRID_REACH*vec3(uN);
    vec3 s = (x - GRID_CENTER*vec3(uN))/reach;
    vec3 t = max(abs(s) - uCore, 0.0);
    return reach*(s + sign(s)*uGrowth*t*t);
}

// The opposite
vec3 inVoxels(in vec3 p)
{
    vec3 reach = GRID_REACH*vec3(uN);
    vec3 s = p/reach;
    vec3 t = max(abs(s) - uCore, 0.0);
    return GRID_CENTER*vec3(uN) + reach*sign(s)*(min(abs(s), uCore) + 2.0*t/(1.0 + sqrt(1.0 + 4.0*uGrowth*t)));
}

// Size of the voxels at some position (in voxels) along each axis, relative to the smallest
vec3 voxelSize(in vec3 x)
{
    return 1.0 + 2.0*uGrowth*max(abs((x - GRID_CENTER*vec3(uN))/(GRID_REACH*vec3(uN))) - uCore, 0.0);
}
#else
vec3 trueScale(in vec3 x) { return x - GRID_CENTER*vec3(uN); }
vec3 inVoxels(in vec3 p)  { return p + GRID_CENTER*vec3(uN); }
vec3 voxelSize(in vec3 x) { return vec3(1.0); }
#endif

// Position relative to the lower corner of the domain, in meters
vec3 worldPosition(in vec3 x) { return GRID_CENTER*uL + uDL*trueScale(x); }

float heightAt(in float y) { return uDL*trueScale(vec3(0.0, y, 0.0)).y; }
