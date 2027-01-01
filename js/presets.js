
/**
* The built-in scenes. Each is registered (by the files in js/presets/) by calling
*
*     Presets.add(name, { group, description, solver, renderer, camera, parameters, programs, hidden })
*
* where solver and renderer override the defaults of those settings, parameters are the initial values of the sliders
* defined by the GLSL programs, and programs contains the GLSL of each program. Those which are hidden do not appear in the menu.
*
* @constructor
*/
var Presets = function() {}

Presets.table = {};

Presets.add = function(name, preset)
{
    Presets.table[name] = preset;
}

Presets.prototype.get_preset_names = function()
{
    return Object.keys(Presets.table).filter(name => !Presets.table[name].hidden);
}

Presets.prototype.get_preset = function(name)
{
    return Presets.table[name];
}

Presets.prototype.get_default = function()
{
    return Object.keys(Presets.table)[0];
}

/** Load one of the built-in scenes, given its name. Returns whether it exists. */
Presets.prototype.load_preset = function(name)
{
    let preset = Presets.table[name];
    if (!preset) return false;
    trinity.preset_selection = name;
    return this.load(preset);
}

/** Load a scene given in the form described above */
Presets.prototype.load = function(preset)
{
    let programs = {};
    for (const program in preset.programs)
        programs[program + '_glsl'] = preset.programs[program].replace(/^\n+/, '').replace(/\s+$/, '\n');

    // (copied, so that changes made to the settings do not affect the preset)
    return trinity.load_state(JSON.parse(JSON.stringify({
        SOLVER_STATE: preset.solver,
        RENDERER_STATE: preset.renderer,
        SIMULATION_STATE: preset.parameters || {},
        CAMERA_STATE: preset.camera,
        EDITOR_STATE: programs
    })));
}
