//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the indirect fluence, i.e. the light arriving from all directions, at each voxel of a coarse grid.
//
// The gas scatters the fluence found in the previous frame, so that each frame adds a further bounce of light, and over several
// frames this converges to the full multiple scattering solution (known in astrophysics as lambda iteration).
// The cones are rotated randomly each frame, and the results blended over time.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform ivec3 uFluenceN;
uniform mat3  uRotation;
uniform float uBlend;
uniform int   uCones;        // number of directions to look in

// Change of the extinction between the neighbors on either side in the given direction
float change(in vec3 uvw, in vec3 offset)
{
    vec3 o = offset/vec3(uFluenceN);
    return dot(textureLod(extinction_sampler, uvw + o, 1.0).rgb - textureLod(extinction_sampler, uvw - o, 1.0).rgb, vec3(1.0/3.0));
}

void kernel(in ivec3 X, out vec4 fluence_out)
{
    vec3 uvw = (vec3(X) + 0.5)/vec3(uFluenceN);
    vec3 pos = fromVolume(uvw);

    // This grid is too coarse to resolve how the light falls off below the surface of a dense cloud. Only the surface itself can be seen,
    // so find the light there instead
    vec3 size = voxelSize(uvw*vec3(uN))*uDL*vec3(uN)/vec3(uFluenceN);
    vec3 steepness = vec3(change(uvw, vec3(1.0, 0.0, 0.0)), change(uvw, vec3(0.0, 1.0, 0.0)), change(uvw, vec3(0.0, 0.0, 1.0)));
    vec3 inwards = steepness/size/max(1.0e-9, length(steepness/size));
    pos -= inwards/max(1.0e-9, length(inwards/size))*smoothstep(0.5, 2.0, length(size*steepness));

    // From far away, the light of a fireball comes from a small part of the view, which could often fall between a few wide cones. That would look like
    // beams sweeping around at random. So that part is found separately
    vec3 axis;
    float covers, apart;
    vec3 fluence = fireballLight(pos, axis, covers, apart);

    float cosine = 1.0 - 2.0/float(uCones); // of the half-angle of a cone which covers its share of the sphere
    float aperture = 0.75*sqrt(1.0 - cosine*cosine)/cosine;
    float overlaps = covers*cosine - sqrt((1.0 - covers*covers)*(1.0 - cosine*cosine));
    for (int n=0; n<uCones; ++n)
    {
        // spread evenly over a sphere, along a spiral, in random orientation
        float y = 1.0 - (2.0*float(n) + 1.0)/float(uCones);
        float phi = 2.399963*float(n);
        vec3 dir = uRotation*vec3(sqrt(1.0 - y*y)*cos(phi), y, sqrt(1.0 - y*y)*sin(phi));
        fluence += 4.0*PI_/float(uCones)*coneRadiance(pos, dir, aperture, 0.5, (dot(dir, axis) > overlaps) ? 1.0 - apart : 1.0);
    }
    vec3 previous = textureLod(fluence_sampler, uvw, 0.0).rgb;

    // Blend over time to hide the noise, but follow quickly if the light is fading away
    float fading = smoothstep(0.8, 0.5, dot(fluence, vec3(1.0))/max(dot(previous, vec3(1.0)), 1.0e-9));
    fluence_out = vec4(min(mix(previous, fluence, max(uBlend, 0.9*fading)), vec3(6.0e4)), 0.0);
}
