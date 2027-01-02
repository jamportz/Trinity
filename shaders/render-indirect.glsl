//////////////////////////////////////////////////////////////////////////////////////////////////////
// Indirect light arriving at a point inside or outside the volume: light emitted by hot gas, scattered by the gas any number of
// times, or from the sky or ground. This is estimated by marching cones through the mip-mapped optical properties.
//////////////////////////////////////////////////////////////////////////////////////////////////////

uniform ivec3 uLightN;
uniform sampler3D extinction_sampler;
uniform sampler3D scatter_sampler;
uniform sampler3D emission_sampler;
uniform sampler3D shadow_sampler;    // optical depth towards the sun
uniform sampler3D fluence_sampler;   // indirect light found in the previous iteration
uniform sampler2D ground_sampler;    // irradiance of the ground found in the previous iteration
uniform sampler2D fireball_sampler;  // center of the light given out by the gas, and its size (see render-fireball.glsl)
uniform sampler2D intensity_sampler; // how bright that looks from each direction (see render-intensity.glsl)
uniform float uGroundRange;
uniform float uMultipleScattering;

// The irradiance of the ground is tabulated on a square centered on the volume. Distances are compressed so
// that it covers the whole plane, with most of the resolution close to the volume.
vec2 groundToMap(in vec2 xz)
{
    vec2 r = (xz - 0.5*(uVolMin.xz + uVolMax.xz))/uGroundRange;
    return 0.5 + 0.5*r/(1.0 + max(abs(r.x), abs(r.y)));
}

vec2 mapToGround(in vec2 uv)
{
    vec2 m = 2.0*uv - 1.0;
    return 0.5*(uVolMin.xz + uVolMax.xz) + uGroundRange*m/max(1.0e-3, 1.0 - max(abs(m.x), abs(m.y)));
}

// Size of a voxel of the tables of light, at a point with the given texture coordinates
float lightVoxel(in vec3 uvw) { return uDL*float(uN.x)/float(uLightN.x)*sizeAt(uvw); }

// Fraction of sunlight reaching any point, inside or outside the volume
vec3 sunTransmittance(in vec3 pos)
{
    float t0, t1;
    if (!intersectBox(pos, uSunDir, uVolMin, uVolMax, t0, t1)) return vec3(1.0);
    return exp(-textureLod(shadow_sampler, toVolume(pos + max(t0, 0.0)*uSunDir), 0.0).rgb);
}

// Light leaving the ground (which is a diffuse reflector)
vec3 groundRadiance(in vec3 pos, in vec3 albedo)
{
    vec3 E = uSunLight*max(0.0, uSunDir.y)*sunTransmittance(pos) + textureLod(ground_sampler, groundToMap(pos.xz), 0.0).rgb;
    return albedo*E/PI_;
}

// Light which comes straight from the fireball to a point well outside it, as the irradiance of a surface facing it. Also returns the direction it comes
// from, the cosine of half the angle which it covers, and a factor which falls to zero closer to the fireball (where the light comes from all around)
vec3 fireballLight(in vec3 pos, out vec3 axis, out float covers, out float apart)
{
    vec4 fireball = texelFetch(fireball_sampler, ivec2(0), 0);
    axis = fireball.xyz - pos;
    float distance = length(axis);
    axis /= max(1.0e-6, distance);
    float radius = FIREBALL_RADIUS*fireball.w;
    covers = distance/max(1.0e-6, sqrt(distance*distance + radius*radius));
    apart = (fireball.w > 0.0) ? smoothstep(1.0, 1.5, distance/fireball.w) : 0.0;
    if (apart <= 0.0) return vec3(0.0);

    // Some of it is blocked by whatever is in the way
    vec3 depth = vec3(0.0);
    float t0, t1;
    if (intersectBox(pos, axis, uVolMin, uVolMax, t0, t1))
    {
        const int STEPS = 10;
        t0 = max(t0, 0.0);
        t0 += 0.5*lightVoxel(toVolume(pos + t0*axis));
        t1 = min(t1, distance - radius);
        float dt = max(0.0, t1 - t0)/float(STEPS);
        for (int n=ZERO; n<STEPS; ++n)
        {
            float t = t0 + (float(n) + 0.5)*dt;
            vec3 uvw = toVolume(pos + t*axis);
            depth += dt*textureLod(extinction_sampler, uvw, log2(max(1.0, max(dt, 0.7*radius*t/distance)/lightVoxel(uvw)))).rgb;
        }
    }
    return apart*2.0*PI_*(1.0 - covers)*textureLod(intensity_sampler, directionToMap(-axis), 0.0).rgb*exp(-depth);
}

// Sunlight which enters a dense cloud is scattered many times before it finds its way out again, just below the surface. This is how much brighter that makes
// it than the light scattered only once or twice, which is all that a coarse grid can follow. (From the exact solution for a deep cloud which scatters light
// evenly in all directions, see "Radiative Transfer", Chandrasekhar (1960), using the approximation of Hapke (1981) for his H-function)
vec3 trappedLight(in vec3 albedo)
{
    vec3 e = sqrt(clamp(1.0 - albedo, 0.0, 1.0));
    vec3 H = 3.0/(1.0 + 2.0*e);
    return max(vec3(1.0), (H*H - 1.0)*(1.0 + e*e)/max(vec3(0.1), 1.0 - e*e));
}

// Average radiance arriving at a point from within a cone of directions, with the given tangent of its half-angle. The light from the gas (but not
// from whatever is behind it) is multiplied by the last argument
vec3 coneRadiance(in vec3 pos, in vec3 dir, in float aperture, in float start, in float brightness)
{
    vec3 L = vec3(0.0);
    vec3 Tr = vec3(1.0);
    float t0, t1;
    if (intersectBox(pos, dir, uVolMin, uVolMax, t0, t1))
    {
        float t = max(t0, 0.0);
        float h = lightVoxel(toVolume(pos + t*dir));
        t += start*h;
        for (int n=ZERO; n<24; ++n)
        {
            float width = max(h, 2.0*aperture*t);
            float dt = min(0.75*width, t1 - t);
            if (dt <= 0.0 || max(Tr.x, max(Tr.y, Tr.z)) < 0.01) break;
            vec3 uvw = toVolume(pos + (t + 0.5*dt)*dir);
            h = lightVoxel(uvw);
            float lod = log2(max(1.0, width/h));
            vec3 extinction = textureLod(extinction_sampler, uvw, lod).rgb;
            vec4 glow       = textureLod(emission_sampler,   uvw, lod);
            vec4 scattered  = textureLod(scatter_sampler,    uvw, lod);
            float mean      = dot(extinction, vec3(1.0/3.0));
            vec3 emission   = glow.rgb*(h*mean + FAINT)/max(glow.a, 1.0e-7);
            vec3 scattering = scattered.rgb*mean/max(scattered.a, 1.0e-7);
            vec3 fluence    = textureLod(fluence_sampler, uvw, 0.0).rgb;
            vec4 shade      = textureLod(shadow_sampler, uvw, 0.0);

            // If the gas is so dense that light can't get far into a voxel, what matters is whether the side which can be seen from here is in the sun
            float dense     = 1.0 - exp(-0.4*h*mean);
            vec3 sunlight   = mix(exp(-shade.rgb), vec3(0.25*(1.0 - dot(dir, uSunDir))*exp(-shade.a)), dense);
            sunlight *= uSunLight*mix(vec3(1.0), trappedLight(scattering/max(extinction, vec3(1.0e-12))), dense);
            vec3 source = brightness*(emission + scattering*(sunlight + uMultipleScattering*fluence)/(4.0*PI_));
            vec3 dTr = exp(-extinction*dt);
            L += Tr*source*mix((1.0 - dTr)/max(extinction, vec3(1.0e-12)), vec3(dt), lessThan(extinction*dt, vec3(1.0e-4)));
            Tr *= dTr;
            t += dt;
        }
    }
    if (dir.y < 0.0 && uGround)
    {
        vec3 hit = pos + dir*(uVolMin.y - pos.y)/min(dir.y, -1.0e-4);
        L += Tr*groundRadiance(hit, uGroundColor);
    }
    else if (!uGround || dir.y >= 0.0)
        L += Tr*skyRadiance(dir.y < 0.0 ? vec3(dir.x, 0.0, dir.z) : dir);
    return L;
}

vec3 coneRadiance(in vec3 pos, in vec3 dir, in float aperture, in float start) { return coneRadiance(pos, dir, aperture, start, 1.0); }
