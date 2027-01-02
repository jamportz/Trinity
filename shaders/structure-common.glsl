//////////////////////////////////////////////////////////////////////////////////////////////////////
// Buildings and trees (see js/structure.js), stored as voxels in a box which stays the same size, while the domain of the gas expands
// around it. Positions named s below are relative to the center of the floor, which both boxes share.
//
// Only the bricks of 8^3 voxels near buildings are stored, one after another in a "pool" texture. The state of each voxel is:
//      r:  what it is, see describe() below (zero if it is empty). The names of the materials are defined by js/structure.js
//      g:  damage: 0 if it is intact, 0.5 if only the frame of the building is left, and 1 once it has broken loose.
//          (For empty voxels, this is the mass of anything there which just turned to dust)
//      b:  how fiercely it is burning
//      a:  fuel left to burn
//
// There is also a summary of this, at a quarter of the resolution but covering the whole box:
//      r:  fraction which is solid
//      g:  how much of it turned to dust in the last step
//      b:  fire
//      a:  zero if there is nothing there, 0.5 if it is intact, 0.75 if some of it is loose, and 1 if that is still moving (only the first or last in models)
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform sampler3D  structure_sampler;   // the pool
uniform usampler3D structure_table;     // position of each brick within it (the last channel is zero if it is not stored)
uniform sampler3D  summary_sampler;
uniform sampler3D  movement_sampler;    // mean velocity of the loose blocks in each voxel of the summary, and what fraction of it they fill (only in models)
uniform ivec3 uStructureN;              // resolution
uniform float uStructureH;              // size of the voxels

// State of a voxel, which also sets whether it is stored
vec4 structureState(in ivec3 X, out bool stored)
{
    stored = false;
    if (any(lessThan(X, ivec3(0))) || any(greaterThanEqual(X, uStructureN))) return vec4(0.0);
    uvec4 tile = texelFetch(structure_table, X >> 3, 0);
    stored = (tile.a != 0u);
    return stored ? texelFetch(structure_sampler, ivec3(tile.xyz)*8 + (X & 7), 0) : vec4(0.0);
}

// What a voxel is made of, and a number from 0 to 1 which varies between buildings
int describe(in float r, out float shade)
{
    int code = int(r*255.0 + 0.5);
    shade = float(code & 31)/31.0;
    return code >> 5;
}

vec3 structureCoordinates(in vec3 s)
{
    return s/(uStructureH*vec3(uStructureN)) + vec3(0.5, 0.0, 0.5);
}

// Interpolated summary at a point (zero outside the box)
vec4 sampleStructure(in vec3 s)
{
    vec3 uvw = structureCoordinates(s);
    if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) return vec4(0.0);
    return textureLod(summary_sampler, uvw, 0.0);
}

// The velocity of any debris at a point, and how much of it there is. (Only for an object defined by the scene)
vec4 sampleDebris(in vec3 s)
{
    vec3 uvw = structureCoordinates(s);
    if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) return vec4(0.0);
    vec4 movement = textureLod(movement_sampler, uvw, 0.0);
    return vec4(movement.xyz/max(1.0e-3, movement.w), movement.w);
}
