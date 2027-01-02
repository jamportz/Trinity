// Optical depth between each voxel of the light grid and the sun.
// The steps grow with distance, while sampling coarser mips to match, so that only a few dozen are needed.
// The last channel leaves out the nearest voxel, so that it shows which parts of the surface of a dense cloud are in the sun.

uniform ivec3 uLightN;
uniform sampler3D extinction_sampler;

void kernel(in ivec3 X, out vec4 depth_out)
{
    vec3 uvw = (vec3(X) + 0.5)/vec3(uLightN);
    vec3 pos = fromVolume(uvw);
    float smallest = uDL*float(uN.x)/float(uLightN.x);
    float t0, t1;
    intersectBox(pos, uSunDir, uVolMin, uVolMax, t0, t1);
    vec3 depth = vec3(0.0);
    float beyond = 0.0;
    float t = 0.0;
    for (int n=ZERO; n<64; ++n)
    {
        float h = smallest*sizeAlong(toVolume(pos + t*uSunDir), uSunDir);
        float dt = max(h, 0.12*t);
        float lod = log2(dt/h);
        dt = min(dt, t1 - t);
        if (dt <= 0.0) break;
        vec3 q = toVolume(pos + (t + 0.5*dt)*uSunDir);
        vec3 step_ = dt*textureLod(extinction_sampler, q, lod).rgb;
        depth += step_;
        if (n > 0) beyond += dot(step_, vec3(1.0/3.0));
        t += dt;
    }
    depth_out = vec4(depth, beyond);
}
