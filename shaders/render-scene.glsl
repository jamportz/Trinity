//////////////////////////////////////////////////////////////////////////////////////////////////////
// Draws everything apart from the gas: the sky, the ground, and any solid objects. The result includes the distance to them, so
// that the next pass (render-volume) can draw the gas in front.
//////////////////////////////////////////////////////////////////////////////////////////////////////

layout(location = 0) out vec4 scene_out;   // radiance, and distance

uniform bool  uMountains;
uniform bool  uSea;                // is the ground water?
uniform float uClouds;             // amount of cloud, high above

#if !defined(HAS_STRUCTURE) || defined(HAS_MODEL)
#define HAS_SOIL
uniform sampler2D soil_sampler;    // (see render-soil.glsl)
uniform float uBushes;             // how common are they, from 0 to 1?
#endif
uniform vec3  uCraterColor;
uniform vec2  uHills;              // height of the highest ground, and the slope of the steepest

uniform vec3  uColliderDiffuse;
uniform vec3  uColliderSpec;
uniform float uColliderRoughness;

const float FAR_AWAY = 1.0e9;

// Something which the camera can see
struct Surface
{
    vec3 normal;
    vec3 albedo;
    vec3 emission;
    float water;      // fraction covered by water
    float window;     // fraction covered by glass
    float pane;       // a random number for each pane of it
    float polish;     // how much light it reflects, when seen face on
    bool broken;
};

/////////////////////////////// random patterns ///////////////////////////////

float hash1(in float x) { return fract(sin(x*127.1)*43758.5453); }

float hash2(in vec2 p)
{
    vec3 q = fract(vec3(p.xyx)*0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y)*q.z);
}

float noise1(in float x)
{
    float i = floor(x);
    float f = x - i;
    return mix(hash1(i), hash1(i + 1.0), f*f*(3.0 - 2.0*f));
}

float noise2(in vec2 p)
{
    vec2 i = floor(p);
    vec2 f = p - i;
    f = f*f*(3.0 - 2.0*f);
    return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), f.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), f.x), f.y);
}

/////////////////////////////// shape of the ground ///////////////////////////////

vec3 fromCenter(in vec3 pos) { return pos - uVolMin - vec3(0.5*uL.x, 0.0, 0.5*uL.z); }

// Find where a ray reaches the ground, given its origin relative to the center of the floor
bool traceGround(in vec3 s, in vec3 dir, in float tmax, out float t)
{
    vec2 hills = uHills;
    if (uCrater.x > 0.0) hills = max(hills, vec2(hills.x + 0.25*uCrater.y, 2.5*uCrater.y/uCrater.x));
    t = (dir.y < 0.0) ? -s.y/dir.y : 1.0e9;
    if (hills.x <= 0.0) return t < tmax;

    // The gap above the ground can not close faster than this, which allows for large steps. Overshoot slightly rather than take tiny ones, then go back
    float closing = max(1.0e-4, hills.y*length(dir.xz) - dir.y);
    t = 0.0;
    if (s.y > hills.x)
    {
        if (dir.y >= 0.0) return false;
        t = (hills.x - s.y)/dir.y;
    }
    float before = t;
    for (int n=ZERO; n<110; ++n)
    {
        if (t >= tmax) return false;
        vec3 p = s + t*dir;
        float gap = p.y - groundLevel(p.xz);
        if (gap <= 0.0)
        {
            for (int i=0; i<7; ++i)
            {
                float middle = 0.5*(before + t);
                vec3 q = s + middle*dir;
                if (q.y > groundLevel(q.xz)) before = middle; else t = middle;
            }
            return true;
        }
        if (dir.y >= 0.0 && p.y > hills.x) return false;
        before = t;
        t += max(gap/closing, 3.0 + 0.012*t);
    }
    return dir.y < 0.0;
}

vec3 groundNormal(in vec2 xz, in float size)
{
    vec2 e = vec2(max(6.0, size), 0.0);
    return normalize(vec3(groundLevel(xz - e.xy) - groundLevel(xz + e.xy), 2.0*e.x, groundLevel(xz - e.yx) - groundLevel(xz + e.yx)));
}

// Is the sun hidden behind a hill?
bool behindHill(in vec3 s)
{
    float t;
    return uHills.x > 20.0 && traceGround(s + vec3(0.0, 2.0, 0.0), uSunDir, 1.0e5, t);
}

/////////////////////////////// clouds ///////////////////////////////

const float CLOUD_HEIGHT = 4500.0;

// Thickness of a layer of broken cloud, drawn out into streaks by the wind. Detail smaller than the given size is left out
float cloudThickness(in vec2 xz, in float pixel)
{
    if (uClouds <= 0.0) return 0.0;
    float scale = 9000.0;
    vec2 p = mat2(0.35, 0.94, -2.1, 0.78)*xz/scale;
    p += 0.9*vec2(noise2(0.8*p + 3.1), noise2(0.8*p + 17.9));
    float sum = 0.0;
    float amplitude = 0.5;
    for (int n=ZERO; n<7; ++n)
    {
        sum += amplitude*mix(noise2(p), 0.5, smoothstep(0.3, 1.0, pixel/scale));
        p = mat2(1.62, 1.18, -1.18, 1.62)*p + 5.3;
        scale *= 0.5;
        amplitude *= 0.53;
    }
    return 3.0*max(0.0, sum - 0.95 + 0.62*uClouds);
}

// Fraction of sunlight which gets through the clouds to a point below them
float sunThroughClouds(in vec3 pos)
{
    if (uClouds <= 0.0 || uSunDir.y < 0.02) return 1.0;
    return mix(1.0, exp(-2.5*cloudThickness(pos.xz + uSunDir.xz/uSunDir.y*(CLOUD_HEIGHT - pos.y), 100.0)), 0.85);
}

vec3 addClouds(in vec3 L, in vec3 pos, in vec3 dir)
{
    if (uClouds <= 0.0 || dir.y < 0.005 || pos.y > CLOUD_HEIGHT) return L;
    float t = (CLOUD_HEIGHT - pos.y)/dir.y;
    float thickness = cloudThickness(pos.xz + t*dir.xz, 2.0*t/dir.y*uTanHalfFov/uResolution.y);
    float opacity = 1.0 - exp(-2.2*thickness);
    float mu = dot(dir, uSunDir);
    float forward = 0.36/pow(1.64 - 1.6*mu, 1.5); // (thin cloud is bright close to the sun)
    vec3 sky = skyRadiance(vec3(0.0, 1.0, 0.0));
    vec3 sun = uSunLight*vec3(1.0, 1.12, 1.35); // (up there, it has been through less of the atmosphere)
    vec3 cloud = sun*((0.14 + 0.35*forward)*exp(-1.1*thickness) + 0.03) + 1.2*vec3(dot(sky, vec3(0.2126, 0.7152, 0.0722)));
    vec3 Tr = airTransmittance(pos, dir, t);
    return L + opacity*Tr*(cloud - L);
}

/////////////////////////////// stars ///////////////////////////////

#ifdef HAS_STARS
uniform float uStars;              // their brightness

// There is one somewhere in each cell of a grid, on each face of a cube around the camera. The finer grids hold fainter stars
vec3 starlight(in vec3 dir)
{
    vec3 a = abs(dir);
    float largest = max(a.x, max(a.y, a.z));
    int face = (a.x == largest) ? 0 : (a.y == largest) ? 1 : 2;
    vec3 q = dir/largest;
    vec2 uv = (face == 0) ? q.yz : (face == 1) ? q.zx : q.xy;
    float side = (face == 0) ? q.x : (face == 1) ? q.y : q.z;
    float spread = 1.5*uTanHalfFov/uResolution.y; // (about a pixel, so they are fainter if those are large)
    float brightness = uStars*min(1.0, pow(7.0e-4/spread, 1.5));
    vec3 L = vec3(0.0);
    for (int n=ZERO; n<4; ++n)
    {
        float cells = 12.0*exp2(1.4*float(n));
        vec2 p = uv*cells;
        vec2 cell = floor(p);
        vec2 id = cell + 311.0*float(face) + 1700.0*side + 53.0*float(n);
        vec2 center = cell + 0.15 + 0.7*vec2(hash2(id), hash2(id + 71.3));
        float r = length(p - center)/(cells*spread);
        vec3 color = mix(vec3(1.0, 0.70, 0.46), vec3(0.62, 0.78, 1.0), hash2(id + 5.1));
        L += color*(0.05 + 3.0*pow(hash2(id + 13.7), 9.0))*exp2(-1.3*float(n))*exp(-r*r);
    }
    return brightness*L;
}
#endif

/////////////////////////////// collider ///////////////////////////////

float colliderSDF(in vec3 pos)
{
    return collisionSDF(pos - uVolMin, uTime, uL, uDL);
}

bool traceCollider(in vec3 pos, in vec3 dir, in float t0, in float t1, out float t)
{
    t = t0;
    float eps = 1.0e-4*length(uL);
    for (int n=ZERO; n<200; ++n)
    {
        float d = colliderSDF(pos + t*dir);
        if (d < eps) return true;
        t += d;
        if (t > t1) return false;
    }
    return false;
}

vec3 colliderRadiance(in vec3 pos, in vec3 dir)
{
    vec2 e = vec2(1.0e-3*length(uL), 0.0);
    vec3 N = normalize(vec3(colliderSDF(pos + e.xyy) - colliderSDF(pos - e.xyy),
                            colliderSDF(pos + e.yxy) - colliderSDF(pos - e.yxy),
                            colliderSDF(pos + e.yyx) - colliderSDF(pos - e.yyx)) + 1.0e-12);
    vec3 origin = pos + 1.5*uDL*N;
    vec3 Li = uSunLight*sunTransmittance(origin);
    float t;
    if (traceCollider(origin, uSunDir, 0.0, length(uL), t)) Li = vec3(0.0);
    float cosine = max(0.0, dot(uSunDir, N));
    vec3 R = reflect(-uSunDir, N);
    vec3 specular = uColliderSpec*pow(max(0.0, -dot(R, dir)), 1.0/max(1.0e-3, uColliderRoughness));
    vec3 ambient = textureLod(fluence_sampler, toVolume(origin), 0.0).rgb/4.0;
    vec3 diffuse = uColliderDiffuse;
#ifdef HAS_COLLIDER_COLOR
    diffuse = colliderColor(fromCenter(pos), N);
#endif
    return diffuse*(Li*cosine/PI_ + ambient/PI_) + specular*Li*step(0.0, cosine)/PI_;
}

#ifdef HAS_STRUCTURE
//STRUCTURE
#endif

/////////////////////////////// ground ///////////////////////////////

Surface groundSurface(in vec3 pos, in vec3 dir, in float dist)
{
    vec3 albedo = uGroundColor;
    vec3 s = fromCenter(pos);

    // Patches of soil, over a range of scales above the size of a pixel
    float pixel = dist*dist*uTanHalfFov*2.0/uResolution.y/max(1.0, abs(uCamPos.y - uVolMin.y));
    float scale = 1000.0*uDL;
    float value = 0.0;
    vec2 slope = vec2(0.0);
    float amplitude = 1.0;
    for (int n=ZERO; n<9; ++n)
    {
        float visible = smoothstep(1.0, 4.0, scale/pixel);
        if (visible <= 0.0) break;
#ifdef HAS_SOIL
        if (scale < 90.0 && n > 1) break; // (the rest comes from the pattern below)
#endif
        vec2 q = pos.xz/scale + 17.3*float(n);
        float a = noise2(q);
        value += visible*amplitude*(a - 0.5);
        slope += visible*vec2(noise2(q + vec2(0.1, 0.0)) - a, noise2(q + vec2(0.0, 0.1)) - a)*10.0*0.06;
        amplitude *= 0.8;
        scale *= 0.45;
    }
    float water = uSea ? 1.0 : 0.0;
#if defined(HAS_STRUCTURE) && !defined(HAS_MODEL)
    albedo = cityGround(s.xz, albedo, pixel, water);
    slope *= 0.1;
    value *= 0.3;
#endif
    albedo *= clamp(1.0 + 0.45*value, 0.3, 1.8);
#ifdef HAS_SOIL
    // Finer details, averaged over the area seen by a pixel, which is long and thin when looking at the ground from low down
    vec2 along = dist*uTanHalfFov*2.0/uResolution.y*normalize(dir.xz + vec2(1.0e-6, 0.0));
    vec2 across = vec2(-along.y, along.x);
    along *= min(40.0, 1.0/max(1.0e-3, abs(dir.y)));
    const mat2 turn = mat2(0.80, 0.60, -0.60, 0.80);
    vec4 near = textureGrad(soil_sampler, s.xz/7.3, across/7.3, along/7.3);
    vec4 wide = textureGrad(soil_sampler, turn*s.xz/53.0 + 0.31, turn*across/53.0, turn*along/53.0);
    vec4 broad = textureGrad(soil_sampler, turn*(turn*s.xz)/410.0 + 0.17, turn*(turn*across)/410.0, turn*(turn*along)/410.0);
    albedo *= clamp(1.0 + 1.1*(near.x - 0.5) + 1.3*(wide.x - 0.5) + 1.3*(broad.x - 0.5), 0.35, 1.8);
    slope += 1.6*(near.zw - 0.5) + 0.8*(transpose(turn)*(wide.zw - 0.5));
    if (uBushes > 0.0)
    {
        // Bushes, which hide more of the ground between them when seen from low down, and their shadows
        const float SIZE = 67.0;
        const float HEIGHT = 1.0;
        float common_ = uBushes*smoothstep(0.30, 0.62, broad.x + 0.5*(wide.x - 0.5) + 0.25*value + 0.08);
        vec4 plants = textureGrad(soil_sampler, s.zx/SIZE, across.yx/SIZE, along.yx/SIZE);
        vec2 towards = s.xz + 0.5*HEIGHT*uSunDir.xz/max(0.15, uSunDir.y);
        float shade = textureGrad(soil_sampler, towards.yx/SIZE, across.yx/SIZE, along.yx/SIZE).y;
        float lean = min(20.0, 0.35*length(dir.xz)/max(0.01, abs(dir.y)));
        float cover = common_*(1.0 - pow(1.0 - min(0.999, plants.y), 1.0 + lean));
        albedo *= 1.0 - 0.75*common_*shade*(1.0 - cover);
        albedo = mix(albedo, mix(vec3(0.115, 0.115, 0.065), 0.35*uGroundColor, 0.35), cover);
        slope = mix(slope, 4.0*(plants.wz - 0.5), cover);
    }
#endif
#ifdef HAS_GROUND_REMAP
    groundRemap(s, uTime, albedo);
#endif
    if (uCrater.x > 0.0)
    {
        // Bare earth, thrown out from the crater in rays
        float r = length(s.xz)/uCrater.x;
        float rays = 0.7 + 0.6*noise1(8.0*atan(s.z, s.x) + 30.0);
        float covered = smoothstep(2.6*rays, 0.9, r);
        albedo = mix(albedo, uCraterColor*(0.75 + 0.5*noise2(s.xz/(0.06*uCrater.x)) + 0.3*value), covered);
        water *= 1.0 - covered;
    }
    vec3 N = normalize(groundNormal(s.xz, pixel) + vec3(-slope.x, 0.0, -slope.y));
    vec3 glow = vec3(0.0);
#if defined(HAS_STRUCTURE) && !defined(HAS_MODEL)
    glow = streetLight;
#endif
    return Surface(N, albedo, glow, water, 0.0, 0.5, 0.0, false);
}

// The surface of a lake or the sea, which reflects the sky and the cloud
vec3 waterRadiance(in vec3 pos, in vec3 dir, in vec3 E)
{
    // Waves are too small to see, but spread out the reflections, mostly vertically
    vec2 slope = 0.11*vec2(rand() + rand() - 1.0, rand() + rand() - 1.0) + 0.02*vec2(noise2(pos.xz/90.0) - 0.5, noise2(pos.zx/90.0 + 31.7) - 0.5);
    if (dot(slope, dir.xz) < dir.y) slope = -slope; // (this side of the wave is hidden)
    vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
    vec3 R = reflect(dir, N);
    R.y = max(abs(R.y), 0.01);
    R = normalize(R);
    float fresnel = 0.02 + 0.98*pow(1.0 - clamp(-dot(dir, N), 0.0, 1.0), 5.0);
    vec3 glint = uSunLight*sunTransmittance(pos)*60.0*smoothstep(0.997, 0.9995, dot(R, uSunDir));
    vec3 reflected = coneRadiance(pos, R, 0.03, 0.5) + glint;
#if defined(HAS_STRUCTURE) && !defined(HAS_MODEL)
    // (buildings along the shore)
    float t;
    ivec3 cell;
    vec3 normal;
    if (R.y < 0.3 && traceStructure(fromCenter(pos), R, 400.0, t, cell, normal)) reflected = 0.25*skyRadiance(vec3(0.0, 1.0, 0.0));
#endif
    return fresnel*reflected + (1.0 - fresnel)*vec3(0.010, 0.030, 0.036)*E/PI_;
}

// Find what the camera sees before the given distance, or the ground there. Returns false if there is nothing but sky
#ifdef HAS_STRUCTURE
// This also finds which of the lights reach it. All of the rays are traced from one place in the program, because compilers write out the whole of every
// function again for each place which calls it, and then take far longer
bool findSurface(in vec3 pos, in vec3 dir, in float tg, out float t, out Surface surface, out Light light)
{
    const int CAMERA = 0, SUN = 1, FIREBALL = 2;
    t = tg;
    surface = Surface(vec3(0.0, 1.0, 0.0), vec3(0.0), vec3(0.0), 0.0, 0.0, 0.5, 0.0, false);
    light = Light(vec3(0.0), vec3(0.0), false, vec3(0.0), vec3(0.0), 0.0, false);
    vec3 s = fromCenter(pos);
    vec3 d = dir;
    float range = tg;
    for (int ray=ZERO; ray<3; ++ray)
    {
        if (ray == SUN)
        {
            s = fromCenter(light.origin);
            if (!needsSunRay(light, surface.normal)) continue;
            d = uSunDir;
            range = 1.0e5;
        }
        else if (ray == FIREBALL)
        {
            if (!needsFireballRay(light, surface.normal)) break;
            d = light.ray;
            range = light.distance;
        }
        float hit;
        ivec3 cell;
        vec3 normal;
        bool found = traceStructure(s, d, range, hit, cell, normal);
    #ifndef HAS_MODEL
        bool outskirts = false;
        ivec2 lot;
        if (!found && ((ray == CAMERA) ? uAroundWidth > 0.0 : ray == SUN && !onMap(s.xz)))
        {
            float farthest = (ray == CAMERA) ? min(range, min(0.5*uAroundWidth, 0.45*LOT*uResolution.y/uTanHalfFov)) : 400.0;
            outskirts = found = traceOutskirts(s, d, farthest, (ray == CAMERA) ? 120 : 10, hit, lot, normal);
        }
    #endif
        if (ray == SUN) light.sunlit = !found;
        else if (ray == FIREBALL) light.seen = !found;
        else
        {
            if (found) t = hit;
            vec3 p = pos + t*dir;
            if (!found)
            {
                if (tg >= FAR_AWAY || uTransparent) return false;
                surface = groundSurface(p, dir, t);
            }
        #ifndef HAS_MODEL
            else if (outskirts) surface = outskirtsSurface(p, t, lot, normal);
        #endif
            else surface = structureSurface(p, t, cell, normal);
            light = lightAt(p, surface.normal);
        }
    }
    return true;
}
#else
bool findSurface(in vec3 pos, in vec3 dir, in float tg, out float t, out Surface surface)
{
    t = tg;
    if (tg >= FAR_AWAY || uTransparent) return false;
    surface = groundSurface(pos + t*dir, dir, t);
    return true;
}
#endif

// Light leaving a surface towards the camera, given the light falling on it, and the part of that which comes straight from the fireball
vec3 surfaceRadiance(in vec3 pos, in vec3 dir, in Surface surface, in vec3 E, in vec3 facing)
{
    vec3 L = surface.albedo*E/PI_;
#ifdef HAS_STRUCTURE
    if (surface.window > 0.0) L = mix(L, windowRadiance(pos, dir, E, facing, surface), surface.window);
#endif
    if (surface.water > 0.0) L = mix(L, waterRadiance(pos, dir, E), surface.water);
    return L + surface.emission;
}

// Ranges of distant mountains, as silhouettes which fade into the haze
vec3 addMountains(in vec3 L, in vec3 dir)
{
    float azimuth = atan(dir.z, dir.x);
    vec3 haze = horizonRadiance(dir);
    float edge = 2.0*uTanHalfFov/uResolution.y; // (the height of a pixel)
    for (int range=2; range>=0; --range)
    {
        float r = float(range);
        float x = azimuth*(5.0 + 3.0*r) + 31.7*r + 4.0;
        float ridge = 0.0;
        float a = 0.5;
        for (int n=ZERO; n<7; ++n) { ridge += a*noise1(x); x = 2.17*x + 1.3; a *= 0.48; }
        float height = (0.018 + 0.014*r)*smoothstep(0.25, 0.85, ridge)*(0.6 + 0.4*sin(azimuth*2.0 + 2.1*r));
        float cover = smoothstep(-edge, edge, height - dir.y);
        if (cover <= 0.0) continue;

        // Ridges run down from the top, and face the sun on one side
        vec2 q = vec2(azimuth*(70.0 + 20.0*r) + 7.1*r, dir.y*(420.0 - 90.0*r));
        q.x += 1.3*noise2(0.5*q + 5.0) + 0.5*noise2(1.7*q);
        float facing = 1.6*(noise2(q + vec2(0.25, 0.0)) - noise2(q)) + 0.8*(noise2(2.7*q + vec2(0.3, 0.0)) - noise2(2.7*q));
        vec2 side = normalize(vec2(-dir.z, dir.x));
        float cosine = clamp(0.35*uSunDir.y - 0.45*dot(uSunDir.xz, normalize(dir.xz)) + 2.2*facing*dot(uSunDir.xz, side), 0.0, 1.0);
        vec3 rock = 0.55*uGroundColor*(uSunLight*cosine + PI_*skyRadiance(vec3(0.0, 1.0, 0.0)))/PI_;
        L = mix(L, mix(rock, haze, 0.50 + 0.15*r), cover);
    }
    return L;
}

/////////////////////////////// main ///////////////////////////////

void main()
{
    vec3 dir = cameraRay();
    vec3 pos = uCamPos;
    vec3 L = vec3(0.0);
    float t = FAR_AWAY;
    Surface surface;
    bool solid = false;

    float tg = FAR_AWAY;
    bool ground = uGround && traceGround(fromCenter(pos), dir, 2.0e5, tg);
    if (!ground) tg = (uGround && dir.y < 0.0) ? min(2.0e5, (uVolMin.y - pos.y)/dir.y) : FAR_AWAY;
#ifdef HAS_STRUCTURE
    Light light;
    solid = findSurface(pos, dir, tg, t, surface, light);
#else
    solid = findSurface(pos, dir, tg, t, surface);
#endif
    if (!solid) t = FAR_AWAY;
    float t0, t1, tc;
    if (intersectBox(pos, dir, uVolMin, uVolMax, t0, t1) && traceCollider(pos, dir, max(t0, 0.0), min(t1, t), tc))
    {
        t = tc;
        L = colliderRadiance(pos + t*dir, dir);
    }
    else if (solid)
    {
        vec3 p = pos + t*dir;
        vec3 facing = vec3(0.0);
#ifdef HAS_STRUCTURE
        vec3 E = cityIrradiance(light, surface.normal, facing);
#else
        vec3 E = uSunLight*max(0.0, dot(surface.normal, uSunDir))*sunTransmittance(p)*sunThroughClouds(p)*(behindHill(fromCenter(p)) ? 0.0 : 1.0)
               + textureLod(ground_sampler, groundToMap(p.xz), 0.0).rgb;
#endif
        L = surfaceRadiance(p, dir, surface, E, facing);
    }

    if (t < FAR_AWAY)
    {
        vec3 Tr = airTransmittance(pos, dir, t);
        L = L*Tr + horizonRadiance(dir)*(1.0 - Tr);
    }
    else if (!uTransparent)
    {
        L = skyRadiance(dir);
#ifdef HAS_STARS
        L += starlight(dir);
#endif
        if (uAtmosphere)
        {
            L = addClouds(L, pos, dir);
            L += 400.0*uSunLight*smoothstep(0.999985, 0.999991, dot(dir, uSunDir))*exp(-6.0*cloudThickness(pos.xz + (CLOUD_HEIGHT - pos.y)/max(0.01, dir.y)*dir.xz, 10.0));
        }
        if (uMountains) L = addMountains(L, dir);
    }
    if (any(isnan(L))) L = vec3(0.0);
    scene_out = vec4(clamp(L, vec3(0.0), vec3(6.0e4)), t);
}
