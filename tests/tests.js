// Numerical checks of the solver, against exact solutions, conservation laws, and measurements.
// These drive the real Solver and Multigrid classes, with a stub in place of the application.

var stub_programs = {};
var trinity = {
    getGlsl: name => stub_programs[name],
    getProgramGlsl: names => names.map(name => stub_programs[name] + '\n').join(''),
    getGUI: () => ({ refresh: () => {} }),
    getRenderer: () => null,
    compile_error: (name, type, log) => { throw new Error('compiling ' + name + ': ' + log); },
    link_error: (name, log) => { throw new Error('linking ' + name + ': ' + log); }
};

const DEFAULT_PROGRAMS = {
    common: `void init() {}`,
    initial: `void initial_conditions(in vec3 wsP, in vec3 L, in float dL, inout vec3 v, inout vec4 T, inout vec3 medium, inout vec3 mediumAlbedo) {}`,
    inject: `void inject(in vec3 wsP, in float time, in vec3 L, in float dL, inout vec3 v, inout vec3 vInflow, inout vec4 T, inout vec4 Tinflow, inout vec3 mediumInflow, inout vec3 mediumAlbedo) {}`,
    influence: `vec3 externalForces(in vec3 wsP, in float time, in vec3 L, in float dL, in vec3 v, in float P, in vec4 T, in vec3 medium) { return vec3(0.0); }`,
    collide: `float collisionSDF(in vec3 wsP, in float time, in vec3 L, in float dL) { return 1.0e6; }`
};

const INITIAL = body => `void initial_conditions(in vec3 wsP, in vec3 L, in float dL, inout vec3 v, inout vec4 T, inout vec3 medium, inout vec3 mediumAlbedo) { ${body} }`;
const COLLIDE = body => `float collisionSDF(in vec3 wsP, in float time, in vec3 L, in float dL) { ${body} }`;

// Run one kernel, or a whole job, to completion
const run = (solver, name, outputs, uniforms) => GLU.complete(solver.run(name, outputs, uniforms));
const project = (solver, ...args) => GLU.complete(solver['project'](...args));

function makeSolver(N, settings, programs)
{
    stub_programs = Object.assign({}, DEFAULT_PROGRAMS, programs);
    let solver = new Solver();
    Object.assign(solver.settings, { use_medium: false, vorticity_scale: 0.0, max_timesteps: 1.0e9, blast_scale: 1 }, settings);
    solver.resize(N[0], N[1], N[2]);
    solver.compileShaders();
    solver.finishShaders();
    return solver;
}

function readVolume(texture)
{
    let [w, h, d] = texture.size;
    let data = new Float32Array(4*w*h*d);
    for (let z=0; z<d; ++z)
        texture.readLayer(z, data.subarray(4*w*h*z, 4*w*h*(z+1)));
    return data;
}

function rms(data, stride=4)
{
    let sum = 0;
    for (let i=0; i<data.length; i+=stride) sum += data[i]*data[i];
    return Math.sqrt(sum/(data.length/stride));
}

function kineticEnergy(solver)
{
    let v = readVolume(solver.V[0]);
    let sum = 0;
    for (let i=0; i<v.length; i+=4) sum += v[i]*v[i] + v[i+1]*v[i+1] + v[i+2]*v[i+2];
    return 0.5*sum/(v.length/4);
}

let failures = 0;
function log(text, ok)
{
    let line = document.createElement('div');
    line.textContent = ((ok === undefined) ? '' : ok ? 'PASS  ' : 'FAIL  ') + text;
    if (ok !== undefined) line.className = ok ? 'pass' : 'fail';
    if (ok === false) failures++;
    document.getElementById('log').appendChild(line);
    console.log(line.textContent);
}

const tests = {

    // Project a random velocity field, and measure how fast the remaining divergence falls
    poisson: function(N)
    {
        const random = `
            float hash(vec3 p) { p = fract(p*0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y)*p.z); }
            void init() {}`;
        const noise = INITIAL(`vec3 q = floor(wsP/dL); v = 2.0*vec3(hash(q), hash(q + 71.7), hash(q + 137.3)) - 1.0 + vec3(sin(wsP.y*3.0/L.y), cos(wsP.x*2.0/L.x), 1.0);
                               T.x = 1.0 - smoothstep(0.24, 0.26, length(wsP/L - vec3(0.5, 0.35, 0.5)));`);
        let cases = {
            'open box':                     [{}, {}],
            'solid floor':                  [{ solid_floor: true }, {}],
            'sealed box':                   [{ solid_floor: true, solid_ceiling: true, solid_x: true, solid_z: true }, {}],
            'sphere collider':              [{ solid_floor: true }, { collide: COLLIDE(`return length(wsP - 0.5*L) - 0.21*L.x;`) }],
            'hot bubble, density 1:20':     [{ solid_floor: true }, { influence: DEFAULT_PROGRAMS.influence +
                                              `float fluidDensity(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T, in vec3 medium) { return mix(1.0, 0.05, T.x); }` }],
            'volcano':                      [{ solid_floor: true }, { collide: COLLIDE(`return 0.7*(wsP.y - L.y*(0.35 - abs(length(wsP.xz/L.xz - 0.5) - 0.09)));`) }],
            'tower blocks':                 [{ solid_floor: true }, { collide: COLLIDE(`vec2 q = wsP.xz/(7.3*dL), b = (abs(fract(q) - 0.5) - 0.34)*7.3; ` +
                                              `return dL*max(max(b.x, b.y), wsP.y/dL - 20.0*hash(vec3(floor(q), 5.0)));`) }]
        };
        for (const name in cases)
        {
            let [settings, programs] = cases[name];
            let solver = makeSolver([N, N, N], settings, Object.assign({ common: random, initial: noise }, programs));
            solver.setGridUniforms(solver.domain, 0.0, 0.0);
            run(solver, 'initial-velocity', [solver.V[1]], {});
            run(solver, 'initial-scalars', solver.scalars(0), {});
            let mg = solver.multigrid;
            let remaining = cycles => {
                project(solver, solver.V[1], solver.V[0], 0, cycles, 0.0, 0.0);
                run(solver, 'divergence', [mg.getRightHandSide()], { V_sampler: solver.V[0], aperture_sampler: solver.aperture, T_sampler: solver.T[0], uExpansion: 0.0 });
                return rms(readVolume(mg.getRightHandSide()));
            };
            let start = (() => { run(solver, 'coefficients', [mg.getCoefficients(), solver.aperture], { T_sampler: solver.T[0] });
                                 run(solver, 'divergence', [mg.getRightHandSide()], { V_sampler: solver.V[1], aperture_sampler: solver.aperture, T_sampler: solver.T[0], uExpansion: 0.0 });
                                 return rms(readVolume(mg.getRightHandSide())); })();
            let d = [1, 2, 3, 4].map(remaining);
            let factor = Math.pow(d[3]/d[0], 1/3);
            log(`${name}: divergence ${start.toExponential(1)} -> ` + d.map(x => x.toExponential(1)).join(' -> ') + `  (x${factor.toFixed(2)} per cycle)`, d[1] < 0.06*start && factor < 0.35);
            solver.dispose();
        }
    },

    // How well are large scale motions handled? Compare with the Jacobi iterations of the original version
    largescale: function(N)
    {
        const bump = INITIAL(`vec3 r = wsP/L - vec3(0.5); v = 10.0*r*exp(-30.0*dot(r, r));`);
        let solver = makeSolver([N, N, N], {}, { initial: bump });
        solver.setGridUniforms(solver.domain, 0.0, 0.0);
        run(solver, 'initial-velocity', [solver.V[1]], {});
        run(solver, 'initial-scalars', solver.scalars(0), {});
        let mg = solver.multigrid;
        // this velocity field is a pure gradient, so nothing should be left of it
        let before = rms(readVolume(solver.V[1]), 1);
        let after = [1, 2, 3].map(cycles => {
            project(solver, solver.V[1], solver.V[0], 0, cycles, 0.0, 0.0);
            return rms(readVolume(solver.V[0]), 1)/before;
        });
        run(solver, 'divergence', [mg.getRightHandSide()], { V_sampler: solver.V[1], aperture_sampler: solver.aperture, T_sampler: solver.T[0], uExpansion: 0.0 });
        GLU.complete(mg.smooth(mg.levels[0], new Array(32).fill(1.0), 0.0));
        run(solver, 'project', [solver.V[0], solver.advected], { V_sampler: solver.V[1], P_sampler: mg.getSolution(), coefficient_sampler: mg.getCoefficients(), aperture_sampler: solver.aperture });
        let jacobi = rms(readVolume(solver.V[0]), 1);
        log(`large scale compression left after 1, 2, 3 V-cycles: ${after.map(x => (100*x).toFixed(1) + '%').join(', ')}; after 32 Jacobi iterations: ${(100*jacobi/before).toFixed(1)}%`,
            after[1] < 0.05);
        solver.dispose();
    },

    // Rotate a notched sphere by one full turn
    advection: function(N)
    {
        const setup = INITIAL(`vec3 r = wsP - 0.5*L; float w = 6.2831853/200.0; v = w*vec3(-r.z, 0.0, r.x);
                               vec3 q = wsP - vec3(0.5, 0.5, 0.72)*L;
                               float R = 0.16*L.x; T.x = (length(q) < R && !(abs(q.x) < 0.2*R && q.z < 0.4*R)) ? 1.0 : 0.0; T.y = exp(-dot(q, q)/(R*R));`);
        let solver = makeSolver([N, 16, N], {}, { initial: setup });
        solver.setGridUniforms(solver.domain, 0.0, 1.0);
        run(solver, 'initial-velocity', [solver.V[0]], {});
        run(solver, 'initial-scalars', solver.scalars(0), {});
        let [back, forward] = solver.displacement;
        run(solver, 'trace', [back, forward], { V_sampler: solver.V[0], uDLold: solver.domain.dL });
        let start = readVolume(solver.T[0]);
        let error = scheme => {
            run(solver, 'initial-scalars', solver.scalars(0), {});
            for (let n=0; n<200; ++n)
            {
                run(solver, 'advect-scalars', [solver.T[1]], { back_sampler: back, T_sampler: solver.T[0] });
                if (scheme == 'maccormack')
                    run(solver, 'correct-scalars', [solver.T[2]], { V_sampler: solver.V[0], back_sampler: back, forward_sampler: forward, T_sampler: solver.T[0], T1_sampler: solver.T[1] });
                solver.T.push(...solver.T.splice(0, (scheme == 'maccormack') ? 2 : 1));
            }
            let end = readVolume(solver.T[0]);
            let e = [0, 1].map(c => { let s = 0, n = 0; for (let i=c; i<end.length; i+=4) { s += Math.abs(end[i] - start[i]); n += start[i]; } return s/n; });
            let peak = 0; for (let i=1; i<end.length; i+=4) peak = Math.max(peak, end[i]);
            return [e, peak];
        };
        let [[s1, s2], sp] = error('semilagrangian');
        let [[m1, m2], mp] = error('maccormack');
        log(`full rotation, relative error: MacCormack ${(100*m1).toFixed(0)}% (notched sphere), ${(100*m2).toFixed(0)}% (smooth blob, peak ${mp.toFixed(2)})` +
            `; semi-Lagrangian ${(100*s1).toFixed(0)}%, ${(100*s2).toFixed(0)}% (peak ${sp.toFixed(2)})`, (m1 < 0.8*s1 || N < 64) && m2 < 0.3*s2); // (the notch is too narrow for a very coarse grid)
        solver.dispose();
    },

    // The Taylor-Green vortex: with no viscosity the kinetic energy should stay constant until it cascades to the grid scale
    taylorgreen: function(N)
    {
        const setup = INITIAL(`vec3 k = 3.14159265*wsP/L; v = vec3(sin(k.x)*cos(k.y)*cos(k.z), -cos(k.x)*sin(k.y)*cos(k.z), 0.0);`);
        let h = Math.PI/N; // so the box is [0, pi]^3, on which one octant of the flow repeats
        let solver = makeSolver([N, N, N], { voxel_size: h, timestep: 1.5*h, solid_floor: true, solid_ceiling: true, solid_x: true, solid_z: true }, { initial: setup });
        solver.step();
        let E0 = kineticEnergy(solver);
        let report = [];
        let kept = 0;
        for (const t of [1, 2, 3, 4])
        {
            while (solver.time < t) solver.step();
            kept = kineticEnergy(solver)/E0;
            report.push(`t=${t}: ${(100*kept).toFixed(1)}%`);
            
        }
        log(`Taylor-Green vortex, kinetic energy kept: ` + report.join(', '), kept > 0.98);
        solver.dispose();
    },

    // A buoyant thermal: the impulse of the vortex ring which it rolls up into should grow at a rate equal to the total buoyancy
    thermal: function(N)
    {
        const setup = INITIAL(`vec3 q = wsP - vec3(0.5, 0.35, 0.5)*L; T.x = smoothstep(1.1, 0.9, length(q)/(0.14*L.x));`);
        const buoyancy = `vec3 externalForces(in vec3 wsP, in float time, in vec3 L, in float dL, in vec3 v, in float P, in vec4 T, in vec3 medium) { return vec3(0.0, T.x, 0.0); }`;
        let solver = makeSolver([N, N, N], { voxel_size: 1.0/N, timestep: 0.05 }, { initial: setup, influence: buoyancy });
        let measure = () => {
            let T = readVolume(solver.T[0]);
            run(solver, 'vorticity', [solver.vorticity], { V_sampler: solver.V[0] });
            let W = readVolume(solver.vorticity);
            let heat = 0, impulse = 0, height = 0;
            for (let k=0, i=0; k<N; ++k) for (let j=0; j<N; ++j) for (let l=0; l<N; ++l, i+=4)
            {
                heat += T[i]/N**3;
                height += T[i]*(j + 0.5)/N/N**3;
                impulse += 0.5*(((k + 0.5)/N - 0.5)*W[i] - ((l + 0.5)/N - 0.5)*W[i+2])/N**3;
            }
            return { t: solver.time, heat: heat, impulse: impulse, height: height/heat };
        };
        solver.step();
        let start = measure();
        while (solver.time < 1.499) solver.step();
        let end = measure();
        let rate = (end.impulse - start.impulse)/((end.t - start.t)*start.heat);
        log(`buoyant thermal rose from ${start.height.toFixed(2)} to ${end.height.toFixed(2)}: impulse gained / buoyancy = ${rate.toFixed(3)}, heat ${(100*(end.heat/start.heat - 1)).toFixed(1)}%`,
            Math.abs(rate - 1) < 0.1 && Math.abs(end.heat/start.heat - 1) < 0.1);
        solver.dispose();
    },

    // The atmosphere, 20 km high: it should stay still, and gas should expand in proportion to the fall in pressure as it rises
    atmosphere: function(N)
    {
        const sky = { voxel_size: 2.0e4/N, si_units: true, solid_x: true, solid_z: true, solid_floor: true };
        const still = DEFAULT_PROGRAMS.initial + `void initial_blast(in vec3 wsP, in vec3 L, in float dL, inout float pressure, inout float density, inout vec3 v, inout vec4 T) {}`;
        let solver = makeSolver([16, N, 16], Object.assign({ blast_duration: 1.0e9, timestep: 1.0 }, sky), { initial: still });
        for (let n=0; n<60; ++n) solver.step();
        let [U0, U1] = solver.blast.getState().map(readVolume);
        let fastest = 0;
        for (let i=0; i<U0.length; i+=4) fastest = Math.max(fastest, Math.hypot(U0[i+1], U0[i+2], U0[i+3])/U0[i]);
        let at = j => 4*(16*(N*8 + j) + 8);
        let ratio = U0[at(0)]/U0[at(N/2)];
        // (this depends on how accurately the graphics card works out the pressure of the air)
        log(`still air: reaches ${fastest.toExponential(1)} m/s after a minute, density falls by a factor of ${ratio.toFixed(2)} over 10 km (expected 2.97)`, fastest < 0.5 && Math.abs(ratio - 2.97) < 0.06);
        solver.dispose();

        const rising = INITIAL(`v = vec3(0.0, 1.0/airCompression(wsP.y), 0.0);`);
        solver = makeSolver([16, N, 16], Object.assign({}, sky, { solid_floor: false }), { initial: rising });
        solver.setGridUniforms(solver.domain, 0.0, 0.0);
        run(solver, 'initial-velocity', [solver.V[1]], {});
        run(solver, 'initial-scalars', solver.scalars(0), {});
        let before = readVolume(solver.V[1]);
        project(solver, solver.V[1], solver.V[0], 0, 6, 0.0, 0.0);
        let after = readVolume(solver.V[0]);
        let change = 0, top = 0;
        for (let j=2; j<N-2; ++j) { let i = at(j) + 1; change = Math.max(change, Math.abs(after[i]/before[i] - 1)); top = after[i]; }
        log(`rising air: speeds up by a factor of ${top.toFixed(2)} on the way to 20 km, within ${(100*change).toFixed(2)}% of what is expected`, change < 0.01);
        solver.dispose();
    },

    // Sod's shock tube: a membrane between high and low pressure gas bursts, compared with the exact solution
    shocktube: function(N)
    {
        N = 2*N;
        const unit = Math.sqrt(1.0e5); // speed, for a density of 1 and pressure of 10^5
        const setup = DEFAULT_PROGRAMS.initial + `
            void initial_blast(in vec3 wsP, in vec3 L, in float dL, inout float pressure, inout float density, inout vec3 v, inout vec4 T)
            { bool left = wsP.x < 0.5*L.x; pressure = left ? 1.0e5 : 1.0e4; density = left ? 1.0 : 0.125; T.g = left ? 1.0 : 0.0; }`;
        let solver = makeSolver([N, 4, 4], { voxel_size: 1000.0/N, blast_duration: 1.0e9, timestep: 0.05, si_units: true, gravity: 0.0, lapse_rate: 0.0 }, { initial: setup });
        while (solver.time < 0.599) solver.step();
        let [U0, U1] = solver.blast.getState().map(readVolume);
        let p = [], rho = [];
        for (let i=0; i<N; ++i)
        {
            let n = 4*((1*4 + 1)*N + i);
            rho.push(U0[n]);
            p.push(0.4*(U1[n] - 0.5*(U0[n+1]**2 + U0[n+2]**2 + U0[n+3]**2)/U0[n]));
        }
        let shock = p.lastIndexOf(p.filter(x => x > 2.0e4).pop());
        let position = (shock + 0.5)*1000.0/N;
        let exact = 500.0 + 1.75216*unit*solver.time;
        let plateau = p[Math.round(N*(0.5 + 1.3*unit*solver.time/1000.0))];
        let width = p.filter(x => x > 1.3e4 && x < 2.8e4).length;
        log(`shock tube: front at ${position.toFixed(0)} m (exact ${exact.toFixed(0)}), pressure behind it ${(plateau/1000).toFixed(2)} kPa (exact 30.31), spread over ${width} voxels`,
            Math.abs(position - exact) < 1.5*1000.0/N && Math.abs(plateau - 30313) < 400);
        solver.dispose();
    },

    // A point explosion, compared with the Sedov-Taylor solution
    sedov: function(N)
    {
        const energy = 4.184e12;
        const setup = DEFAULT_PROGRAMS.initial + `
            void initial_blast(in vec3 wsP, in vec3 L, in float dL, inout float pressure, inout float density, inout vec3 v, inout vec4 T)
            { float R = 3.5*dL; float f = smoothstep(R + 0.5*dL, R - 0.5*dL, length(wsP - 0.5*L)); pressure += f*0.4*${energy.toExponential()}/(4.18879*R*R*R); density = 1.2; }`;
        let solver = makeSolver([N, N, N], { voxel_size: 100.0/N, blast_duration: 1.0e9, timestep: 2.0e-4, si_units: true, gravity: 0.0, lapse_rate: 0.0 }, { initial: setup });
        let radii = [];
        for (const t of [1.0e-3, 2.0e-3, 4.0e-3])
        {
            while (solver.time < t - 1.0e-6) solver.step();
            // The front is where the density is highest, measured along the axes and the diagonals
            let U0 = readVolume(solver.blast.getState()[0]);
            let c = N/2, front = [0, 0];
            for (const [d, directions] of [[0, [[1,0,0],[0,1,0],[0,0,1],[-1,0,0]]], [1, [[1,1,1],[-1,1,1],[1,-1,1],[1,1,-1]]]])
                for (const e of directions)
                {
                    let best = 0, where = 0;
                    for (let k=1; k<c; ++k)
                    {
                        let [x, y, z] = e.map(a => Math.floor(c + a*k));
                        let rho = U0[4*((z*N + y)*N + x)];
                        if (rho > best) { best = rho; where = k*Math.hypot(...e); }
                    }
                    front[d] += where*100.0/N/4;
                }
            let exact = 1.0328*Math.pow(energy/1.2*t*t, 0.2);
            radii.push({ t: t, axis: front[0], diagonal: front[1], exact: exact });
        }
        let last = radii[radii.length - 1];
        log('point explosion of 1 kt: ' + radii.map(r => `${(1000*r.t).toFixed(0)} ms: ${r.axis.toFixed(1)} m along axes, ${r.diagonal.toFixed(1)} along diagonals (theory ${r.exact.toFixed(1)})`).join('; '),
            Math.abs(last.axis/last.exact - 1) < 0.06 && Math.abs(last.diagonal/last.exact - 1) < 0.06);
        solver.dispose();
    },

    // Much of the above again, with voxels which get larger towards the sides (see shaders/grid.glsl)
    stretched: function(N)
    {
        // The position of the center of each voxel along an axis, and its size
        let centers = (solver, axis) => Array.from({length: solver.N[axis]}, (_, i) => solver.domain.position(i + 0.5, axis));
        let sizes = (solver, axis) => Array.from({length: solver.N[axis]}, (_, i) => solver.domain.position(i + 1, axis) - solver.domain.position(i, axis));

        // Pressure
        const random = `
            float hash(vec3 p) { p = fract(p*0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y)*p.z); }
            void init() {}`;
        const noise = INITIAL(`vec3 q = floor(wsP/dL); v = 2.0*vec3(hash(q), hash(q + 71.7), hash(q + 137.3)) - 1.0 + vec3(sin(wsP.y*3.0/L.y), cos(wsP.x*2.0/L.x), 1.0);
                               T.x = 1.0 - smoothstep(0.9, 1.1, length(wsP - vec3(0.5, 0.2, 0.5)*L)/(${0.2*N}*dL));`);
        const light = DEFAULT_PROGRAMS.influence + `float fluidDensity(in vec3 wsP, in float time, in vec3 L, in float dL, in vec4 T, in vec3 medium) { return mix(1.0, 0.1, T.x); }`;
        let solver = makeSolver([N, N, N], { solid_floor: true, stretch: [2.5, 1.6, 2.5], core: [0.5, 0.7, 0.5] }, { common: random, initial: noise, influence: light });
        solver.setGridUniforms(solver.domain, 0.0, 0.0);
        run(solver, 'initial-velocity', [solver.V[1]], {});
        run(solver, 'initial-scalars', solver.scalars(0), {});
        let mg = solver.multigrid;
        let remaining = V => {
            run(solver, 'divergence', [mg.getRightHandSide()], { V_sampler: V, aperture_sampler: solver.aperture, T_sampler: solver.T[0], uExpansion: 0.0 });
            return rms(readVolume(mg.getRightHandSide()));
        };
        run(solver, 'coefficients', [mg.getCoefficients(), solver.aperture], { T_sampler: solver.T[0] });
        let divergences = [remaining(solver.V[1])];
        for (const cycles of [1, 2, 3, 4]) { project(solver, solver.V[1], solver.V[0], 0, cycles, 0.0, 0.0); divergences.push(remaining(solver.V[0])); }
        log(`stretched, hot bubble: divergence ` + divergences.map(x => x.toExponential(1)).join(' -> '), divergences[2] < 0.1*divergences[0]);
        solver.dispose();

        // Carry a ball out from where the voxels are smallest to where they are larger, and back again. It should come back unchanged
        const wind = INITIAL(`v = vec3(1.0, 0.0, 0.0); vec3 q = wsP - 0.5*L; T.x = exp(-dot(q, q)/(${0.04*N*N}*dL*dL));`);
        solver = makeSolver([2*N, 32, 32], { stretch: [3.0, 1.0, 1.0], core: [0.3, 0.5, 0.5] }, { initial: wind });
        let measure = () => {
            let T = readVolume(solver.T[0]), x = centers(solver, 0), w = sizes(solver, 0), sum = 0, mean = 0, spread = 0, peak = 0;
            for (let i=0; i<T.length; i+=4) { let n = (i/4) % solver.N[0], m = w[n]*T[i]; sum += m; mean += m*x[n]; spread += m*x[n]*x[n]; peak = Math.max(peak, T[i]); }
            mean /= sum;
            return { sum: sum, mean: mean, width: Math.sqrt(spread/sum - mean*mean), peak: peak };
        };
        solver.setGridUniforms(solver.domain, 0.0, 1.0);
        run(solver, 'initial-scalars', solver.scalars(0), {});
        let [back, forward] = solver.displacement;
        let before = measure(), outside = null, steps = Math.round(0.9*N);
        for (let n=0; n<2*steps; ++n)
        {
            if (n == 0 || n == steps)
            {
                stub_programs.initial = wind;
                run(solver, 'initial-velocity', [solver.V[0]], {});
                if (n) { outside = measure(); let v = readVolume(solver.V[0]).map(x => -x); solver.V[0].upload(v); }
                run(solver, 'trace', [back, forward], { V_sampler: solver.V[0], uDLold: solver.domain.dL });
            }
            run(solver, 'advect-scalars', [solver.T[1]], { back_sampler: back, T_sampler: solver.T[0] });
            run(solver, 'correct-scalars', [solver.T[2]], { V_sampler: solver.V[0], back_sampler: back, forward_sampler: forward, T_sampler: solver.T[0], T1_sampler: solver.T[1] });
            solver.T.push(...solver.T.splice(0, 2));
        }
        let after = measure();
        log(`stretched, carried by the wind: moved by ${(outside.mean - before.mean).toFixed(1)} (expected ${steps}), volume ${(100*outside.sum/before.sum).toFixed(1)}%, width ${(outside.width/before.width).toFixed(2)} there; ` +
            `and ${(after.mean - before.mean).toFixed(2)}, ${(100*after.sum/before.sum).toFixed(1)}%, ${(after.width/before.width).toFixed(2)}, peak ${after.peak.toFixed(2)} when back`,
            Math.abs(outside.mean - before.mean - steps) < 1.0 && Math.abs(after.mean - before.mean) < 0.5 && Math.abs(after.sum/before.sum - 1) < 0.03 && Math.abs(after.width/before.width - 1) < 0.1);
        solver.dispose();

        // The atmosphere
        const sky = { voxel_size: 1.0e4/N, stretch: [1.0, 2.0, 1.0], core: [0.5, 0.4, 0.5], si_units: true, solid_x: true, solid_z: true, solid_floor: true };
        const still = DEFAULT_PROGRAMS.initial + `void initial_blast(in vec3 wsP, in vec3 L, in float dL, inout float pressure, inout float density, inout vec3 v, inout vec4 T) {}`;
        solver = makeSolver([16, N, 16], Object.assign({ blast_duration: 1.0e9, timestep: 1.0 }, sky), { initial: still });
        for (let n=0; n<60; ++n) solver.step();
        let [U0] = solver.blast.getState().map(readVolume);
        let fastest = 0;
        for (let i=0; i<U0.length; i+=4) fastest = Math.max(fastest, Math.hypot(U0[i+1], U0[i+2], U0[i+3])/U0[i]);
        log(`stretched, still air: reaches ${fastest.toExponential(1)} m/s after a minute`, fastest < 0.5);
        solver.dispose();
        const rising = INITIAL(`v = vec3(0.0, 1.0/airCompression(wsP.y), 0.0);`);
        solver = makeSolver([16, N, 16], Object.assign({}, sky, { solid_floor: false }), { initial: rising });
        solver.setGridUniforms(solver.domain, 0.0, 0.0);
        run(solver, 'initial-velocity', [solver.V[1]], {});
        run(solver, 'initial-scalars', solver.scalars(0), {});
        let [v0, v1] = [solver.V[1], solver.V[0]];
        project(solver, v0, v1, 0, 6, 0.0, 0.0);
        let change = 0;
        v0 = readVolume(v0);
        v1 = readVolume(v1);
        for (let j=2; j<N-2; ++j) { let i = 4*(16*(N*8 + j) + 8) + 1; change = Math.max(change, Math.abs(v1[i]/v0[i] - 1)); }
        log(`stretched, rising air: within ${(100*change).toFixed(2)}% of what is expected`, change < 0.01);
        solver.dispose();

        // As the domain grows, what it finds outside is the same undisturbed air, whose water content depends on the height
        const damp = INITIAL(`T.a = exp(-wsP.y/2300.0);`);
        solver = makeSolver([32, N, 32], { voxel_size: 5.0e3/N, stretch: [1.0, 1.5, 1.0], core: [0.5, 0.5, 0.5], si_units: true, solid_floor: true, ambient_inflow: true,
                                           growth_time: 20.0, growth_power: 1.0, timestep: 0.05 }, { initial: damp });
        for (let n=0; n<80; ++n) solver.step();
        let water = readVolume(solver.T[0]), worst = 0;
        for (let j=0; j<N; ++j) worst = Math.max(worst, Math.abs(water[4*(32*(N*16 + j) + 16) + 3]/Math.exp(-solver.domain.position(j + 0.5, 1)/2300.0) - 1));
        log(`stretched, growing by ${(100*(solver.domain.scale - 1)).toFixed(0)}%: undisturbed air within ${(100*worst).toFixed(1)}% of what is expected`, worst < 0.02);
        solver.dispose();

        // Shock tube
        const unit = Math.sqrt(1.0e5);
        const tube = DEFAULT_PROGRAMS.initial + `
            void initial_blast(in vec3 wsP, in vec3 L, in float dL, inout float pressure, inout float density, inout vec3 v, inout vec4 T)
            { bool left = wsP.x < 0.5*L.x; pressure = left ? 1.0e5 : 1.0e4; density = left ? 1.0 : 0.125; }`;
        solver = makeSolver([2*N, 4, 4], { voxel_size: 250.0/N, stretch: [2.0, 1.0, 1.0], core: [0.3, 0.5, 0.5], blast_duration: 1.0e9, timestep: 0.05, si_units: true, gravity: 0.0, lapse_rate: 0.0 }, { initial: tube });
        while (solver.time < 0.599) solver.step();
        let [W0, W1] = solver.blast.getState().map(readVolume);
        let x = centers(solver, 0), w = sizes(solver, 0), mass = 0;
        let pressure = i => { let n = 4*(5*2*N + i); return 0.4*(W1[n] - 0.5*(W0[n+1]**2 + W0[n+2]**2 + W0[n+3]**2)/W0[n]); };
        for (let i=0; i<2*N; ++i) mass += W0[4*(5*2*N + i)]*w[i];
        let shock = x.findLastIndex((_, i) => pressure(i) > 2.0e4);
        let exact = 500.0 + 1.75216*unit*solver.time;
        let plateau = pressure(x.findIndex(a => a > 500.0 + 1.3*unit*solver.time));
        log(`stretched, shock tube: front at ${x[shock].toFixed(0)} m (exact ${exact.toFixed(0)}), pressure behind it ${(plateau/1000).toFixed(2)} kPa (exact 30.31), mass ${(100*mass/562.5).toFixed(2)}%`,
            Math.abs(x[shock] - exact) < 1.5*w[shock] && Math.abs(plateau - 30313) < 600 && Math.abs(mass/562.5 - 1) < 0.001);
        solver.dispose();

        // A buoyant thermal
        const warm = INITIAL(`vec3 q = wsP - vec3(0.5, 0.22, 0.5)*L; T.x = smoothstep(1.1, 0.9, length(q)/0.14);`);
        const buoyancy = `vec3 externalForces(in vec3 wsP, in float time, in vec3 L, in float dL, in vec3 v, in float P, in vec4 T, in vec3 medium) { return vec3(0.0, T.x, 0.0); }`;
        solver = makeSolver([N, N, N], { voxel_size: 1.0/N, stretch: [2.5, 1.6, 2.5], core: [0.5, 0.5, 0.5], timestep: 0.05 }, { initial: warm, influence: buoyancy });
        let [cx, cy, cz] = [0, 1, 2].map(a => centers(solver, a)), [sx, sy, sz] = [0, 1, 2].map(a => sizes(solver, a));
        let weigh = () => {
            let T = readVolume(solver.T[0]);
            run(solver, 'vorticity', [solver.vorticity], { V_sampler: solver.V[0] });
            let W = readVolume(solver.vorticity);
            let heat = 0, impulse = 0, height = 0;
            for (let k=0, i=0; k<N; ++k) for (let j=0; j<N; ++j) for (let l=0; l<N; ++l, i+=4)
            {
                let volume = sx[l]*sy[j]*sz[k];
                heat += T[i]*volume;
                height += T[i]*cy[j]*volume;
                impulse += 0.5*((cz[k] - 1.25)*W[i] - (cx[l] - 1.25)*W[i+2])*volume;
            }
            return { t: solver.time, heat: heat, impulse: impulse, height: height/heat };
        };
        solver.step();
        let first = weigh();
        while (solver.time < 1.499) solver.step();
        let last = weigh();
        let rate = (last.impulse - first.impulse)/((last.t - first.t)*first.heat);
        log(`stretched, buoyant thermal rose from ${first.height.toFixed(2)} to ${last.height.toFixed(2)}: impulse gained / buoyancy = ${rate.toFixed(3)}, heat ${(100*(last.heat/first.heat - 1)).toFixed(1)}%`,
            Math.abs(rate - 1) < 0.1 && Math.abs(last.heat/first.heat - 1) < 0.1);
        solver.dispose();
    }
};

function runTests()
{
    GLU.setupGL(document.getElementById('canvas'));
    let params = new URLSearchParams(window.location.search);
    let N = parseInt(params.get('N') || '64');
    let only = params.get('test');
    for (const name in tests)
    {
        if (only && !only.split(',').includes(name)) continue;
        try { tests[name](N); }
        catch (e) { log(name + ': ' + e.message, false); }
    }
    if (GLU.gl)
    {
        let error = gl.getError();
        log(`WebGL error state: ${error}`, error == 0);
    }
    log(failures ? `${failures} failed` : 'All passed');
    window.finished = true;
}

setTimeout(runTests, 50);
