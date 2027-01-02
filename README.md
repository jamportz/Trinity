# Trinity

[Trinity](https://jamportz.github.io/Trinity/) simulates explosions, fire, smoke and ink in 3D, in your browser. It solves the equations of gas dynamics on the graphics card through WebGL, draws the result with volumetric lighting, and lets you reprogram all of it while it runs.

<a href='https://jamportz.github.io/Trinity/?preset=Trinity'><img src="./thumbs/trinity.jpg" width="49%"/></a> <a href='https://jamportz.github.io/Trinity/?preset=City'><img src="./thumbs/city.jpg" width="49%"/></a>
<a href='https://jamportz.github.io/Trinity/?preset=Fuel%20explosion'><img src="./thumbs/fuel-explosion.jpg" width="49%"/></a> <a href='https://jamportz.github.io/Trinity/?preset=Bikini%20Atoll'><img src="./thumbs/bikini-atoll.jpg" width="49%"/></a>
<a href='https://jamportz.github.io/Trinity/?preset=City%20at%20night'><img src="./thumbs/city-at-night.jpg" width="49%"/></a> <a href='https://jamportz.github.io/Trinity/?preset=Petrol%20station'><img src="./thumbs/petrol-station.jpg" width="49%"/></a>
<a href='https://jamportz.github.io/Trinity/?preset=Rocket%20launch'><img src="./thumbs/rocket-launch.jpg" width="49%"/></a> <a href='https://jamportz.github.io/Trinity/?preset=Fireworks'><img src="./thumbs/fireworks.jpg" width="49%"/></a>

There is also a [version for the command line](#on-the-cpu), which runs the same simulation on all the cores of a CPU, for sizes which do not fit on a graphics card.

## What it can do

- **Nuclear explosions**, including the shock wave, in real units. The default scene is the Trinity test of July 1945, which the project is named after. Others to choose from are the bombs dropped on Hiroshima and Nagasaki, and tests up to the 50 megatons of the Tsar Bomba.
- **Real cities**, built out of voxels from map data, on their real terrain: New York, London, Hong Kong, Paris, Tokyo, Shanghai, Chicago, San Francisco, Dubai, Sydney and Singapore, or any other by name. The blast knocks them down, covers them in dust and sets them on fire. By day, or at night, when the fireball is the only light.
- **Ordinary explosions**, with burning debris and sparks, as a starting point for making your own.
- **Fireworks** over the East River in New York, at dusk.
- **A rocket launch**, whose exhaust boils the water sprayed on the pad.
- **Weather and volcanoes**: a thunderstorm, a sandstorm rolling over Dubai, a tornado, and an eruption of Vesuvius.
- **Things falling to bits**: a house next to a nuclear test, cooling towers, a petrol station, and a castle with a dragon. These are still being worked on.
- **Two smoke rings** which run into each other, and break up into a wreath of smaller ones.
- **OpenVDB** import and export. Save a moment or a whole sequence to render in Arnold, Houdini, Blender and so on. Or open volumes made elsewhere, and set them in motion.
- **Videos and sprite sheets**, recorded frame by frame, so they play smoothly however long each frame took.

It needs a browser with WebGL2, and a reasonably fast graphics card for the higher resolutions. Choose the resolution under Settings. If the graphics driver gives up, or runs out of memory, the page starts again at a lower one. On an NVIDIA RTX 2080 Ti, Medium (a flow of 160 voxels a side, with smoke at 640) takes 20 to 50 timesteps per second, and draws 30 pictures in the same time. It uses 2.4 GB, and High uses 5.5 GB.

## How it works

### Solver

The gas is stored on a grid of voxels, as 3D textures. WebGL2 can not write to those directly from a shader, but it can attach their layers to a framebuffer, so each draw call updates up to 8 layers at once (see `GLU.Kernel` in [`js/gl.js`](js/gl.js)).

- **The grid** can have its [smallest voxels in the middle](shaders/grid.glsl), where the cloud is, and get up to several times coarser towards the sides.
- **Near the surface of the smoke**, which is where its billows are made, the flow is also solved for [at twice the resolution](js/flow.js), in tiles which follow the cloud. The coarse grid takes care of the pressure at large scales, and a few iterations in the tiles do the rest. This is a small version of the octrees used for films (see [Losasso et al. 2004](https://doi.org/10.1145/1015706.1015745)).
- **Pressure** is found with a [multigrid solver](js/multigrid.js). Two cycles leave a few percent of any large scale compression, where the 32 Jacobi iterations more usual in graphics leave most of it. It allows for the density of the gas, as hot gas can be 10 times lighter than cold, and for solid obstacles which cover part of a voxel ([Batty et al. 2007](https://doi.org/10.1145/1276377.1276502)).
- **The air** gets thinner and colder with height, so gas expands and cools as it rises, and the cloud of a large explosion stops at the stratosphere. This uses the pseudo-incompressible equations ([Durran 1989](https://doi.org/10.1175/1520-0469(1989)046%3C1453:ITAA%3E2.0.CO;2)), which leave out sound but allow any change of density.
- **Advection** uses the MacCormack scheme ([Selle et al. 2008](https://doi.org/10.1007/s10915-007-9166-4)) along third order Runge-Kutta trajectories. Velocity is advected after being reflected by the pressure projection, which is second order accurate in time, so the flow keeps its energy ([Zehnder et al. 2018](https://doi.org/10.1145/3197517.3201324)).
- **Smoke** can be stored at up to 8 times the resolution of the flow, on a [sparse grid of bricks](js/bricks.js). Memory goes first to the parts which can be seen, then the back and the inside of the cloud are stored at half of that. With a flow of 256³ and smoke at 8 times that, the effective resolution is 2048³.
- **Billows** finer than that are added to the surface of dense smoke when it is drawn, or saved. They come from a [pattern](shaders/billows.glsl) which is carried along by the gas, so they are made up, but move as they should.
- **The domain** can expand during the simulation, to follow a rising cloud.

### Explosions

For the first second or so of a nuclear explosion, a [second solver](js/blast.js) handles the full equations of compressible gas dynamics, including the shock wave (MUSCL-Hancock with an HLLC Riemann solver). It starts when the shock has grown to about 120 m (for 21 kilotons), from the similarity solution which G. I. Taylor used to work out the yield of the test from photographs. Once the pressure has evened out, the main solver takes over. At Medium and above, this stage uses voxels twice as large as the main solver, which makes it 16 times quicker, and moves the shock by no more than 3%.

Each explosion on the menu has its historical yield and height. Everything else follows from those, and from the air.

The fireball cools by radiating like a black body. Air hotter than about 7000 K is opaque, but below that it turns almost transparent, until vaporized debris condenses into smoke. So to begin with, all that can be seen is white hot. Then a crust of smoke forms, and turbulence tears it open. The colors come from Planck's law, and the brightness is relative to that of the sun.

### Debris, sparks and fireworks

[Burning fragments](js/fragments.js) are few enough to follow one by one, as they fall, slow down and bounce. During each timestep, every voxel of the smoke which they pass through is filled with burning gas. From then on that is part of the simulation like any other, so their trails drift, curl up and cast shadows.

[Sparks](js/sparks.js) are far smaller than a voxel, so they are drawn on top of the picture at its full resolution. Where each of them is follows from the path of the fragment which shed it and the time, so there is nothing to simulate, and a few thousand of them take almost no time to draw. The stars of fireworks are both: a point of light, and a trail of smoke which the next ones light up.

### Cities

A city is a [grid of voxels](js/structure.js) of its own, 4 m across or smaller, of which only the parts near a surface are stored. Those on the menu cover 6 km, with water, parks, bridges and trees. They come from [Overture Maps](https://overturemaps.org), most of which is OpenStreetMap, and are packed into files of about 1 MB by [`scripts/pack_city.py`](scripts/pack_city.py), along with the height of the ground out to 16 km. The buildings out there are made up, to match what covers the land. Any other city is fetched from the OpenStreetMap servers when you ask for it. At night there is light in some of the windows, and along the streets.

The blast and the buildings [act on each other](shaders/structure-update.glsl):

- The pressure and wind of the simulated shock wave act on each block of a building. Sides which face it feel more, as it is reflected from them, and those behind other buildings feel less.
- Walls and windows break first. That leaves a bare frame in buildings of concrete or steel, which take about 110 kPa or more to bring down. Brick buildings fall at about 45 kPa, and wooden ones at 28 kPa (roughly, from *The Effects of Nuclear Weapons* by Glasstone and Dolan).
- Whatever is left without support falls, and crushes the floors below it. Tall buildings with badly damaged frames also give way after a while.
- Most of what falls turns to dust, which goes into the gas along with its weight. The wind carries it, and the rising fireball draws it up.
- The heat of the flash starts fires, whose heat and black smoke also go into the gas.
- Explosions on the ground dig a crater, as large as the real ones did, and throw the soil into the cloud.

Objects made for a scene, such as the house or the castle, are voxels too, but [come apart in pieces](shaders/structure-pieces.glsl). Each block carries the weight of those above it, and breaks if that is too much, if the wind is too strong, or if something hits it. Pieces have momentum, and break up further as they hit each other and the ground.

This is meant to look and behave plausibly. It is not a tool for predicting damage or casualties. Strengths are typical values for each material, fire is speeded up, heights missing from the maps are guessed, and the shock wave goes around hills but straight through buildings.

### Drawing

The volume is raymarched, lit by the sun, a physically based sky, and its own glow. While the simulation runs, the appearance of every voxel of the smoke is [worked out once per timestep](shaders/render-look.glsl): how much light it sends towards the camera, and how much it absorbs, including the billows and the shadows they cast. Then each picture only needs one lookup per point along a ray, and takes a few milliseconds. In between timesteps, the picture follows the gas on its way from one to the next, while changes in the light and the details fade in. Once paused, it is drawn in full instead, and gets better for as long as you leave it.

Light scattered many times is found by tracing cones through a low resolution copy of the volume, one bounce per frame. That is too coarse to show a fireball through the cracks in its crust, so the light which that casts on its surroundings comes from looking at it from many directions at full resolution. The same model of the atmosphere gives the color of the sky and the haze in front of distant things.

### Keeping up

Graphics drivers stop any page which keeps them busy for too long, and nothing else on the screen can move in the meantime. So each timestep is divided into many small parts, which are [handed out](js/gl.js) as fast as the graphics card gets through them, with the pictures in between. This learns how long each program takes from timers, or from how soon they finish.

Most of a city just stands there at any given moment. So only the blocks where there is wind, fire or something falling are updated in each step.

Drivers also put off part of the work of compiling a program until it is first used. That can take many seconds, which would be a pity in the middle of an explosion. So while you look at the calm before it, the page goes through two timesteps without showing them, and then puts everything back.

To find out what takes the time on your own machine, choose "Test the speed" in the settings.

Looking something up far away in memory takes a graphics card much longer than calculating with it. So the bricks of smoke are stored in an order which keeps neighbors close together, and each has a copy of the layer of voxels all round it.

### Checks

[`tests/index.html`](tests/index.html) compares the solver with exact solutions and conservation laws, on your graphics card. `node cpu/test.js` does the same on the CPU. They cover the pressure solver, including around mountains and tower blocks, advection, a decaying vortex, a buoyant thermal, a layered atmosphere, a shock tube and a point explosion.

Some of the results can also be compared with measurements. The first of these is for Medium, and the rest for a flow of 80 to 96 voxels a side (the shock wave gets sharper, and its peak higher, with more):

| | Simulated | Measured |
| --- | --- | --- |
| Radius of the Trinity shock along the ground after 25, 34 and 62 ms | 137, 157 and 203 m | 130, 145 and 185 m, from photographs ([Taylor 1950](https://doi.org/10.1098/rspa.1950.0050)) |
| Peak pressure 415 m from 1 kiloton in open air | 27 kPa | 29 kPa (Glasstone and Dolan) |
| Peak pressure on the ground, 120 m from a point 150 m below 1 kiloton | 330 kPa | 345 kPa (the same) |
| Rise of the glowing Trinity cloud, from 3 to 15 s | 46 m/s | 35 m/s (Taylor) |

Air is treated as an ideal gas throughout, which is part of why the shock gets ahead: in reality some of the energy goes into tearing molecules apart. The details of the fireball (how opaque it is, and how fast it cools) are only rough, and adjusted to look like the films.

## On the CPU

A graphics card has limited memory. The program in [`cpu/`](cpu) runs the same simulation on the CPU, and saves it as OpenVDB files:

```
cd cpu
npm install
node trinity.js Trinity --resolution 512 --interval 0.1 --until 30 --output ~/trinity
```

or drop a bomb on a city with

```
node trinity.js City --city london --explosion Nagasaki --resolution 384 --until 60 --output ~/london
```

It needs Linux (or WSL on Windows), [Node](https://nodejs.org) 18 or later, a C++ compiler (`clang++` or `g++`), and a CPU with AVX2. `node trinity.js --help` lists the options.

The cities are the names of the files in [`cities/`](cities).

It loads the same JavaScript as the page. Only the lowest layer is different: each GLSL kernel is translated to C++ (which takes little more than [a header](cpu/glsl.h)), then compiled and run on all cores. It works through the grid in layers, so that temporary data only exists for the part being worked on.

As a guide to speed, the first 24 seconds of Trinity at a resolution of 96 take 340 timesteps of about 3 seconds each, on 2 cores at 2.1 GHz. The time per step is in proportion to the number of voxels, so it takes 8 times longer at 192, and above 160 there are also more steps. It should be nearly in inverse proportion to the number of cores, but that has not been tested with more than 2.

With `--resume`, the files can be opened in the browser version, which then carries on from there.

## Saving and opening

Everything is under Save:

- **VDB files** contain `density` (optical depth per meter), `temperature` (in kelvin, for scenes in real units) and `v` (velocity). Those saved one at a time also contain the complete state and scene, so opening one carries on from that moment. Cities are included as `structure`, a vector of (what it is, damage, fire).
- **VDB sequences** go to a folder of your choice in Chrome and Edge, or to a ZIP file in other browsers.
- **Videos** are MP4 files.
- **Sprite sheets** are PNG files with a transparent background, containing 8 × 8 frames.
- **Scenes** are JSON files containing the programs and all the settings.

To open a VDB or scene file, drop it on the page. Volumes from other software should have a grid called `density` or similar, and optionally `temperature` (or `heat`, `flame`) and a velocity. Level sets are turned into smoke of the same shape.

## Writing your own scenes

Click Code to see the programs of the current scene. Changes take effect as you type. There are six, written in GLSL:

- [Common](#common): declares settings, and anything shared by the others
- [Initial](#initial): the state at the start
- [Inject](#inject): sources of velocity, heat and smoke
- [Influence](#influence): forces, such as buoyancy and wind
- [Collide](#collide): solid obstacles, as a signed distance field
- [Render](#render): what it looks like

In all of them, `wsP` is the position, which goes from zero to `L`, the size of the domain. The gas carries four numbers along with it, called `T`. The first is normally the temperature, and the others can be whatever a scene needs, such as smoke, fuel or dust.

There are two kinds of scene:

- The older ones use arbitrary units, with voxels of size 1. Smoke has separate colors (`medium`), which cost more memory.
- The newer ones (with the setting `si_units`) use meters, seconds and kelvin. `T.r` is the temperature relative to the undisturbed air at the same height, and gas expands when it is heated. All the programs can call `airTemperature(height)`, `airPressure(height)` and `airDensity(height)`, and `groundLevel(xz)` for the height of the ground at a position relative to the center.

### Common

Quantities declared here as uniforms can be adjusted from the page while the simulation runs. Each is described by a JSON object in a comment after the declaration. It becomes a slider if the default is a number, and a color picker if it is a list of three. A comment on the line above a group of them becomes its heading:

```glsl
// Explosion
uniform float yield_kt;     // {"name":"yield_kt", "label":"Yield (kilotons)", "min":1.0, "max":1000.0, "default":21.0, "log":true}
uniform float burst_height; // {"name":"burst_height", "label":"Height (meters)", "min":0.0, "max":800.0, "step":1.0, "default":30.0}

// Appearance
uniform vec3 smoke_color;   // {"name":"smoke_color", "label":"Color of smoke", "default":[0.55, 0.38, 0.27]}

float scale;

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void init()
{
    // Any global variables set here are available in all the programs
    scale = pow(yield_kt/21.0, 1.0/3.0);
}
```

(`label`, `min`, `max`, `step` and `log` are optional.)

### Initial

Specify initial conditions for velocity, temperature and medium density and albedo.

```glsl
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the initial conditions for the simulation,
// i.e. populate all the relevant fields (velocity, temperature, debris density/albedo) at time 0.0
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/
void initial_conditions(in vec3 wsP,               // world space center of current voxel
                        in vec3 L, in float dL,    // world-space extents of grid, and voxel-size
                        inout vec3 v,              // initial velocity
                        inout vec4 T,              // initial temperature
                        inout vec3 medium,         // initial per-channel medium density (extinction)
                        inout vec3 mediumAlbedo)   // initial per-channel medium albedo
{
    v = vec3(0.0);
    T = vec4(Tambient);
    medium = vec3(0.0);
    mediumAlbedo = vec3(0.0);
}
```

### Inject

Inject velocity, heat or media into the simulation.

The temperature field `vec4 T` is in general 4 arbitrary scalar fields which are advected with the flow, which can be used to influence the dynamics in whatever fashion. (For example, one of these fields could be used to represent density of fuel, if simulating combustion). The medium density and albedo fields are "special" in the sense that they determine the absorption and scattering of the rendered media.

The velocity and temperature fields may be injected either by specifying the inflow rate (i.e. supplying a "source" term), or by directly setting the value of the field (i.e like a Dirichlet boundary condition). While only the inflow version is available for the medium field (as using Dirichlet boundary conditions for medium density would be odd).

Note that the simulation time starts at `0.0`, incrementing by one timestep each frame
(looping on reaching max_timesteps).

```glsl
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Update the velocity, temperature via either:
//  - specification of volumetric inflow/outflow rate due to sources/sinks (vInflow, Tinflow)
//  - modification in-place, i.e. Dirichlet boundary conditions (v, T)
// Also specify the injected medium density inflow rate, and its scattering albedo.
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

void inject(in vec3 wsP,                 // world space center of current voxel
            in float time,               // time (i.e. frame count times timestep value)
            in vec3 L, in float dL,      // world-space extents of grid, and voxel-size
            inout vec3 v,                // modify velocity in-place (defaults to no change)
            inout vec3 vInflow,          // velocity inflow rate (defaults to zero)
            inout vec4 T,                // modify temperature in-place (defaults to no change)
            inout vec4 Tinflow,          // temperature inflow rate (defaults to zero)
            inout vec3 mediumInflow,     // medium density inflow rate (defaults to zero)
            inout vec3 mediumAlbedo)     // medium albedo
{
    vec3 blast_center = vec3(0.5*L.x, blast_height*L.y, 0.5*L.z);
    vec3 dir = wsP - blast_center;
    float r = length(dir);
    dir /= r;
    float rt = r/(blast_radius*L.y);
    if (rt <= 1.0 && time<400.0)
    {
        // Within blast radius: inject velocity and temperature
        float radial_falloff = max(0.0, 1.0 - rt*rt*(3.0 - 2.0*rt));
        vInflow = dir * blast_velocity * radial_falloff;
        Tinflow.r = blast_heat_flux * radial_falloff;

        // Also inject absorbing/scattering "dust"
        vec3 dust_extinction = dust_absorption + dust_scattering;
        mediumInflow = dust_extinction * dust_inflow_rate * radial_falloff;
        mediumAlbedo = dust_scattering / dust_extinction;
    }
    else
    {
        // Apply thermal relaxation due to "radiation loss"
        T.r *= radiationLoss;
    }
}

```

### Influence

Apply external forces (due to e.g. buoyancy, wind), i.e. return the sum of forces to be applied at the given voxel.

```glsl
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Apply any external forces to the fluid
//////////////////////////////////////////////////////////////////////////////////////////////////////

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

vec3 externalForces(in vec3 wsP,                       // world space center of current voxel
                    in float time,                     // time
                    in vec3 L, in float dL,            // world-space extents of grid, and voxel-size
                    in vec3 v, in float P, in vec4 T,  // velocity, pressure, temperature at current voxel
                    in vec3 medium)                    // medium density at current voxel
{
    // Boussinesq approximation (a la Fedkiw & Stam)
    float densityAvg = (medium.r + medium.g + medium.b)/3.0;
    float buoyancy_force = -densityAvg*gravity + buoyancy*(T.r - Tambient);
    return vec3(0.0, buoyancy_force, 0.0);
}
```

### Collide

Specify collision geometry via an SDF (that is, the volume in which the returned value is negative is taken to be in the interior of a solid obstacle).

```glsl
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify regions which contain impenetrable, static collider material
//////////////////////////////////////////////////////////////////////////////////////////////////////

float sdSphere(vec3 X, in vec3 C, float r) { return length(X-C) - r; }

/******************************************************/
/*                 mandatory function                 */
/******************************************************/

float collisionSDF(in vec3 wsP,            // world space center of current voxel
                   in float time,          // time
                   in vec3 L, in float dL) // world-space extents of grid, and voxel-size
{
    // Return SDF of the collider surface.
    // (where the interior with SDF < 0.0 is a solid obstacle)
    return sdSphere(wsP, vec3(L.x/2.0, L.y/3.0, L.z/2.0), 0.5*L.x*collider_radius);
}
```

### Render

Specify how temperature maps to emission, and phase-function.

```glsl
//////////////////////////////////////////////////////////////////////////////////////////////////////
// Specify the fluid emission field and phase function
//////////////////////////////////////////////////////////////////////////////////////////////////////

// Approximate map from temperature in Kelvin to blackbody emission color.
// Valid from 1000 to 40000 K (and additionally 0 for pure full white)
vec3 colorTemperatureToRGB(const in float temperature)
{
    // (implementation omitted here)
}

/******************************************************/
/*                 mandatory functions                */
/******************************************************/

// Specify how the temperature is mapped to the local emission radiance
vec3 temperatureToEmission(in vec4 T)
{
    vec3 emission = colorTemperatureToRGB(T.r * TtoKelvin) * pow(T.r/100.0, 4.0);
    return emission;
}

// Optionally remap the medium density (extinction) and albedo
void mediumRemap(inout vec3 medium,
                 inout vec3 mediumAlbedo)
{}

// Specify phase function of medium
float phaseFunction(float mu,         // cosine of angle between incident and scattered ray
                    float anisotropy) // anisotropy coefficient
{
    const float pi = 3.141592653589793;
    float g = anisotropy;
    float gSqr = g*g;
    return (1.0/(4.0*pi)) * (1.0 - gSqr) / pow(1.0 - 2.0*g*mu + gSqr, 1.5);
}
```

### Optional functions

These are used if a scene defines them:

| Function | Program | Purpose |
| --- | --- | --- |
| `float fluidDensity(wsP, time, L, dL, T, medium)` | Influence | Density relative to normal air. Light gas is easier to push around |
| `float expansionRate(wsP, time, L, dL, T)` | Influence | Rate at which the gas expands, in addition to that caused by heat in real units |
| `void initial_blast(wsP, L, dL, pressure, density, v, T)` | Initial | Start with a shock wave. See the Trinity scene |
| `void mediumFromFields(wsP, time, L, dL, T, medium, mediumAlbedo)` | Render | Get the thickness and color of the smoke from `T`. This is needed to store smoke at higher resolution than the flow |
| `void groundRemap(X, time, albedo)` | Render | Change the color of the ground |

and these can be called from the Inject program:

| Function | Result |
| --- | --- |
| `openness(wsP)` | Fraction of the heat radiated from here which escapes, rather than being absorbed again nearby |
| `sampleStructure(X)` | In a city: how much of this place is solid, the fraction which just turned to dust, and how fiercely it is burning |

### Settings

The settings of the solver and renderer are described where they are defined, in `Solver.defaults` ([`js/solver.js`](js/solver.js)) and `Renderer.defaultSettings` ([`js/renderer.js`](js/renderer.js)). Built-in scenes are in [`js/presets/`](js/presets).

### Keys

- Space: pause or carry on
- Escape: start again
- F: reset the view
- H: hide everything except the picture
- P: save a picture
- O: print the scene to the console as JSON
- F11: full screen

## Working on the code

There is nothing to build or install for the page: serve the folder with any web server, e.g. `python3 -m http.server`. After editing `shaders/*.glsl`, run `./scripts/build`, which collects them into `js/shaders.js`.

## Credits

By Jamie Portsmouth, under the [MIT license](LICENSE). It uses [three.js](https://threejs.org) for the camera, [CodeMirror](https://codemirror.net) for the editor, the [Routed Gothic](https://webonastick.com/fonts/routed-gothic/) typeface by Darren Embry ([OFL](css/fonts/OFL.txt)), and the AgX tone mapping of Troy Sobotka, in the form fitted by Benjamin Wrensch. Map data is © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) and the [Overture Maps Foundation](https://overturemaps.org), and the height of the ground comes from [Terrain Tiles](https://registry.opendata.aws/terrain-tiles). The files in [`cities/`](cities) have [their own license](cities/README.md).
