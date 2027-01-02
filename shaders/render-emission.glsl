// Tabulate the light given out by the gas on the light grid.
//
// A fireball is mostly hidden by a crust of cooler smoke, which is too thin for this grid to resolve. Averaging the two together, or with the
// hot gas further inside, would make it light up its surroundings far too strongly. So
//   - close to the surface of any dense cloud, look at it from outside at full resolution to find out how bright it really is,
//   - and leave out whatever is hidden deep inside. The last channel contains the optical depth per voxel of the rest, as needed
//     to recover the average brightness of what is visible from the mips of this texture (see coneRadiance).

uniform ivec3 uLightN;
uniform sampler3D extinction_sampler;

// Extinction in the given direction, a little way from the voxel
float extinctionTowards(in vec3 uvw, in vec3 dir)
{
    return dot(textureLod(extinction_sampler, uvw + 1.5*dir/vec3(uLightN), 1.0).rgb, vec3(1.0/3.0));
}

void kernel(in ivec3 X, out vec4 emission_out)
{
    vec3 uvw = (vec3(X) + 0.5)/vec3(uLightN);
    vec3 extinction, scattering, emission;
    evaluateCoarse(uvw, extinction, scattering, emission);

    vec3 size = voxelSize(uvw*vec3(uN))*uDL*vec3(uN)/vec3(uLightN);
    vec3 above = vec3(extinctionTowards(uvw, vec3(1.0, 0.0, 0.0)), extinctionTowards(uvw, vec3(0.0, 1.0, 0.0)), extinctionTowards(uvw, vec3(0.0, 0.0, 1.0)));
    vec3 below = vec3(extinctionTowards(uvw, vec3(-1.0, 0.0, 0.0)), extinctionTowards(uvw, vec3(0.0, -1.0, 0.0)), extinctionTowards(uvw, vec3(0.0, 0.0, -1.0)));
    vec3 least = size*min(above, below);
    float visible = exp(-2.5*min(least.x, min(least.y, least.z)));

    float surface = smoothstep(0.3, 1.0, 2.0*length(size*(above - below)));
    if (surface > 0.0 && dot(emission, vec3(1.0)) > 0.0)
    {
        const int STEPS = 24;
        const float range = 3.0; // in voxels, on each side
        vec3 dir = normalize((above - below)/size);
        float dt = 2.0*range/length(dir/size)/float(STEPS);
        vec3 pos = fromVolume(uvw);
        vec3 L = vec3(0.0);
        vec3 Tr = vec3(1.0);
        for (int n=ZERO; n<STEPS; ++n)
        {
            vec3 k, s, e;
            evaluateMedium(toVolume(pos + (float(n) + 0.5 - 0.5*float(STEPS))*dt*dir), k, s, e);
            vec3 dTr = exp(-k*dt);
            L += Tr*e*mix((1.0 - dTr)/max(k, vec3(1.0e-12)), vec3(dt), lessThan(k*dt, vec3(1.0e-4)));
            Tr *= dTr;
            if (max(Tr.x, max(Tr.y, Tr.z)) < 0.01) break;
        }
        emission = mix(emission, extinction*L/max(1.0 - Tr, vec3(1.0e-3)), surface);
    }

    float depth = dot(size, vec3(1.0/3.0))*dot(extinction, vec3(1.0/3.0)) + FAINT;
    emission_out = visible*vec4(min(emission, vec3(6.0e4)), depth);
}
