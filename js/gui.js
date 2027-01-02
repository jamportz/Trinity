
/**
* The interface around the simulation: the panels of scenes, settings, and things to save, and the caption with the time and a scale bar.
*
* The settings specific to a scene come from its programs, where they are declared like this:
*
*     // Explosion
*     uniform float yield_kt;   // {"name":"yield_kt", "label":"Yield (kilotons)", "min":1.0, "max":1000.0, "default":21.0, "log":true}
*     uniform vec3 smoke_color; // {"name":"smoke_color", "default":[0.5, 0.4, 0.3]}
*
* i.e. with a JSON object in a comment after the declaration. A comment on the line above a group of them gives it a heading.
*
* @constructor
* @param {boolean} visible - show the settings to start with?
*/
var GUI = function(visible)
{
    this.visible = visible;
    this.parameters = {};    // current values of the scene's own settings
    this.controls = [];      // functions which update each control to match the value it shows

    this.scenePanel    = GUI.find('scenes');
    this.adjustPanel   = GUI.find('adjust');
    this.exportPanel   = GUI.find('export');
    this.codePanel     = GUI.find('code');
    this.panels = { scenes: this.scenePanel, adjust: this.adjustPanel, export: this.exportPanel, code: this.codePanel };

    this.buildTransport();
    this.buildScenes();
    this.buildSettings();
    this.buildExport();
    this.buildCode();
    this.buildDropTarget();
    if (visible) this.show('adjust', true);
}

GUI.find = function(id) { return document.getElementById(id); }

/** Make an element, given its properties and children. Properties starting with "on" are event handlers. */
GUI.element = function(tag, properties={}, children=[])
{
    let element = document.createElement(tag);
    for (const name in properties)
    {
        if (name.startsWith('on')) element.addEventListener(name.slice(2), properties[name]);
        else if (name in element && name != 'list') element[name] = properties[name];
        else element.setAttribute(name, properties[name]);
    }
    for (const child of [].concat(children)) element.append(child);
    return element;
}

GUI.icons = {
    play:    '<path d="M6 4l13 8-13 8z"/>',
    pause:   '<path d="M8 5v14M16 5v14"/>',
    restart: '<path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5"/>',
    save:    '<path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14"/>',
    code:    '<path d="M8.5 7L3.5 12l5 5M15.5 7l5 5-5 5"/>',
    adjust:  '<path d="M4 7h9M18 7h2M4 17h2M11 17h9"/><circle cx="15.5" cy="7" r="2.4"/><circle cx="8.5" cy="17" r="2.4"/>',
    close:   '<path d="M6 6l12 12M18 6L6 18"/>',
    stop:    '<path d="M6.5 6.5h11v11h-11z"/>',
    down:    '<path d="M4 8.5l8 8 8-8"/>'
};

GUI.icon = function(name)
{
    let svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = GUI.icons[name];
    return svg;
}

///////////////////////////////////////////////////////////////
// Panels
///////////////////////////////////////////////////////////////

GUI.small = function() { return window.innerWidth < 800; }

/** Show or hide one of the panels. There is only room for one at a time on a phone */
GUI.prototype.show = function(name, shown=true)
{
    for (const other in this.panels)
        if (other == name || (shown && (GUI.small() || (other != 'adjust' && name != 'adjust'))))
            this.panels[other].hidden = !(shown && other == name);
    for (const button of document.querySelectorAll('[data-panel]'))
        button.setAttribute('aria-expanded', String(!this.panels[button.dataset.panel].hidden));
    document.body.classList.toggle('coding', !this.codePanel.hidden);
    this.visible = !this.adjustPanel.hidden;
    if (name == 'code' && shown && window.trinity) { trinity.editor.refresh(); if (!GUI.small()) trinity.editor.focus(); }
    if (name == 'adjust' && shown) this.sync();
    if (name == 'export' && shown) this.updateExport();
}

GUI.prototype.toggle = function(name) { this.show(name, this.panels[name].hidden); }

/** Hide everything except the picture and its caption, or show it again */
GUI.prototype.toggleHide = function()
{
    document.body.classList.toggle('clean');
}

/** Fill a panel with a heading and some content. Returns the element which scrolls */
GUI.prototype.fillPanel = function(panel, title, content)
{
    let name = Object.keys(this.panels).find(n => this.panels[n] == panel);
    let close = GUI.element('button', { type: 'button', 'aria-label': 'Close', onclick: () => this.show(name, false) }, GUI.icon('close'));
    let scroll = GUI.element('div', { className: 'scroll' }, content);
    panel.replaceChildren(GUI.element('header', {}, [GUI.element('h2', { textContent: title }), close]), scroll);
    return scroll;
}

GUI.prototype.buildTransport = function()
{
    let button = (icon, label, action, properties={}) => {
        let text = GUI.element('span', { textContent: label });
        let element = GUI.element('button', Object.assign({ type: 'button', 'aria-label': label, title: label, onclick: action }, properties), [GUI.icon(icon), text]);
        element.update = (icon, label) => {
            if (text.textContent == label) return;
            element.replaceChild(GUI.icon(icon), element.firstChild);
            text.textContent = label;
            element.setAttribute('aria-label', label);
            element.title = label;
        };
        return element;
    };
    let panel = (icon, label, name) => button(icon, label, () => this.toggle(name), { 'data-panel': name, 'aria-expanded': 'false' });
    this.playButton = button('pause', 'Pause', () => {
        if (trinity.recorder.active) trinity.recorder.stop();
        else trinity.pauseSimToggle();
    });
    GUI.find('transport').replaceChildren(this.playButton,
                                          button('restart', 'Restart', () => trinity.restartSim()),
                                          panel('save', 'Save', 'export'),
                                          panel('code', 'Code', 'code'),
                                          panel('adjust', 'Settings', 'adjust'));
}

///////////////////////////////////////////////////////////////
// Scenes
///////////////////////////////////////////////////////////////

GUI.prototype.buildScenes = function()
{
    let button = GUI.find('scene-button');
    button.append(GUI.icon('down'));
    button.addEventListener('click', () => this.toggle('scenes'));
    let groups = new Map();
    for (const name in Presets.table)
    {
        let preset = Presets.table[name];
        if (preset.hidden) continue;
        let group = preset.group || 'Other';
        if (!groups.has(group)) groups.set(group, []);
        let picture = `./thumbs/${GUI.slug(name)}.jpg`;
        groups.get(group).push(GUI.element('button', { type: 'button', className: 'scene', title: preset.description || name, 'data-scene': name,
            onclick: () => { this.show('scenes', false); trinity.choose_preset(name); }
        }, [GUI.element('img', { src: picture, alt: '', loading: 'lazy', onerror: e => { e.target.style.visibility = 'hidden'; } }), GUI.element('span', { textContent: name })]));
    }
    this.fillPanel(this.scenePanel, 'Scenes', [...groups].flatMap(([group, scenes]) => [
        GUI.element('h3', { textContent: group }), GUI.element('div', { className: 'scene-list' }, scenes)]));
}

GUI.slug = function(name) { return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }

///////////////////////////////////////////////////////////////
// Controls
///////////////////////////////////////////////////////////////

GUI.format = function(x)
{
    if (x == 0) return '0';
    let a = Math.abs(x);
    if (a >= 1.0e6 || a < 1.0e-3) return x.toExponential(2).replace(/\.?0+e/, 'e');
    return String(Number(x.toPrecision(4)));
}

/** A slider, next to the value as text which can also be edited (and may then go beyond the ends of the slider) */
GUI.prototype.slider = function(label, options, get, set)
{
    let {min, max, log} = options;
    let step = options.step || (max - min)/1000;
    let toSlider   = x => log ? Math.log(Math.max(x, min)/min)/Math.log(max/min) : (x - min)/(max - min);
    let fromSlider = s => {
        if (log) return Number((min*Math.pow(max/min, s)).toPrecision(3));
        return Number((min + step*Math.round(s*(max - min)/step)).toPrecision(8));
    };
    let id = 'control-' + (this.count = (this.count || 0) + 1);
    let text = GUI.element('input', { type: 'text', id: id, inputMode: 'decimal', autocomplete: 'off' });
    let range = GUI.element('input', { type: 'range', min: 0, max: 1, step: 'any', 'aria-label': label });
    let update = () => {
        let x = get();
        if (document.activeElement != text) text.value = GUI.format(x);
        range.value = toSlider(x);
        range.style.setProperty('--fill', `${100*Math.min(1, Math.max(0, toSlider(x)))}%`);
    };
    range.addEventListener('input', () => { set(fromSlider(Number(range.value))); update(); });
    text.addEventListener('change', () => { let x = parseFloat(text.value); if (isFinite(x)) set(x); text.blur(); update(); });
    update();
    return { row: GUI.element('div', { className: 'row' }, [GUI.element('label', { htmlFor: id, textContent: label, title: options.hint || label }), text, range]), update: update };
}

GUI.prototype.toggleSwitch = function(label, get, set, hint)
{
    let id = 'control-' + (this.count = (this.count || 0) + 1);
    let input = GUI.element('input', { type: 'checkbox', id: id, onchange: () => set(input.checked) });
    let update = () => { input.checked = get(); };
    update();
    return { row: GUI.element('div', { className: 'row' }, [GUI.element('label', { htmlFor: id, textContent: label, title: hint || label }), input]), update: update };
}

GUI.prototype.colorPicker = function(label, get, set)
{
    let id = 'control-' + (this.count = (this.count || 0) + 1);
    let hex = c => '#' + c.map(x => Math.round(255*Math.min(1, Math.max(0, x))).toString(16).padStart(2, '0')).join('');
    let input = GUI.element('input', { type: 'color', id: id, oninput: () => set([1, 3, 5].map(i => parseInt(input.value.slice(i, i + 2), 16)/255)) });
    let update = () => { input.value = hex(get()); };
    update();
    return { row: GUI.element('div', { className: 'row' }, [GUI.element('label', { htmlFor: id, textContent: label }), input]), update: update };
}

GUI.prototype.menu = function(label, options, get, set)
{
    let id = 'control-' + (this.count = (this.count || 0) + 1);
    let input = GUI.element('select', { id: id, onchange: () => set(options[input.selectedIndex][1]) }, options.map(([text]) => GUI.element('option', { textContent: text })));
    let update = () => { input.selectedIndex = options.findIndex(([text, value]) => value == get()); };
    update();
    return { row: GUI.element('div', { className: 'row' }, [GUI.element('label', { htmlFor: id, textContent: label }), input]), update: update };
}

///////////////////////////////////////////////////////////////
// Settings
///////////////////////////////////////////////////////////////

GUI.prototype.section = function(title, open=false)
{
    let body = GUI.element('div');
    let element = GUI.element('details', { className: 'section', open: open }, [GUI.element('summary', { textContent: title }), body]);
    return { element: element, body: body };
}

// How finely to simulate:
//   quality:  resolution of the flow, relative to that of the scene
//   detail:   resolution of the smoke, relative to that of the flow (for the scenes which use the sparse grid at 4 times)
//   memory:   budget for textures, in GB
//   pixels:   the most samples to take for each image while it is running, in millions (see Renderer.buildUp)
//   shadows:  the most samples to take towards the sun while it is running (see shadow_steps in js/renderer.js)
//   fastest:  only choose this automatically if the benchmark (see GLU.benchmark) takes less than this, in milliseconds
GUI.resolutions = [
    { name: 'Fastest',   quality: 0.4,  detail: 2, memory: 0.3, pixels: 0.3, shadows: 2 },
    { name: 'Fast',      quality: 0.6,  detail: 4, memory: 0.7, pixels: 0.4, shadows: 3, fastest: 2.5 },
    { name: 'Medium',    quality: 1.0,  detail: 4, memory: 2.4, pixels: 0.8, shadows: 4, fastest: 0.3 },
    { name: 'High',      quality: 1.4,  detail: 4, memory: 5.5, pixels: 1.2, shadows: 5 }, // (other programs may need the memory, so this is left to the user)
    { name: 'Very high', quality: 1.8,  detail: 4, memory: 8.0, pixels: 1.5, shadows: 5 },
    { name: 'Extreme',   quality: 2.4,  detail: 4, memory: 14.0, pixels: 2.0, shadows: 5 },
    { name: 'Insane',    quality: 2.4,  detail: 8, memory: 20.0, pixels: 2.0, shadows: 5 }
];

GUI.SLOWEST = 0.3; // the longest time that each step should take, in seconds, before the resolution is lowered

GUI.prototype.buildSettings = function()
{
    let solver = () => trinity.getSolver();
    let renderer = () => trinity.getRenderer();
    let look = (label, name, options) => this.slider(label, options, () => renderer().settings[name], x => { renderer().settings[name] = x; trinity.render_dirty(); });
    let physics = (label, name, options) => this.slider(label, options, () => solver().settings[name], x => { solver().settings[name] = options.integer ? Math.round(x) : x; });

    this.sceneSection = this.section('This scene', true);

    // Resolution
    let detail = this.section('Detail', true);
    this.resolutionMenu = this.menu('Resolution', GUI.resolutions.map((r, n) => [r.name, n]).concat([['Custom', -1]]),
                                    () => trinity.quality_level, n => trinity.set_quality_level(n));
    this.facts = GUI.element('dl', { className: 'facts' });
    detail.body.append(this.resolutionMenu.row, this.facts,
                       GUI.element('div', { className: 'buttons' }, GUI.element('button', { type: 'button', textContent: 'Test the speed', onclick: () => this.testSpeed() })));

    let simulation = this.section('Simulation');
    this.simulationControls = [
        physics('Largest timestep', 'timestep', { min: 1.0e-3, max: 10.0, log: true, hint: 'In seconds, for the scenes in real units' }),
        this.slider('Stop after', { min: 1.0, max: 300.0, log: true, hint: 'Simulated time after which to start again' }, () => solver().settings.max_time || 300.0, x => { solver().settings.max_time = x; }),
        physics('Small-scale turbulence', 'turbulence', { min: 0.0, max: 1.5, hint: 'Strength of the vortices added below the scale of the grid' }),
        physics('Vorticity boost', 'vorticity_scale', { min: 0.0, max: 1.0, hint: 'Vorticity confinement, which sharpens the vortices the grid can resolve' }),
        physics('Pressure accuracy', 'pressure_cycles', { min: 1, max: 8, step: 1, integer: true, hint: 'Number of multigrid cycles per step' }),
        this.toggleSwitch('Finer flow near the smoke', () => solver().settings.refine, x => { trinity.cancel_job(); solver().settings.refine = x; solver().allocate(); trinity.start_compiling(); trinity.restartSim(); },
                          'Double the resolution of the flow there')
    ];
    simulation.body.append(...this.simulationControls.map(c => c.row));

    let appearance = this.section('Look');
    this.lookControls = [
        look('Exposure', 'exposure', { min: -8.0, max: 14.0 }),
        this.toggleSwitch('Automatic exposure', () => renderer().settings.auto_exposure, x => { renderer().settings.auto_exposure = x; trinity.render_dirty(); }),
        look('Height of the sun', 'sunLatitude', { min: -18.0, max: 90.0 }),
        look('Direction of the sun', 'sunLongitude', { min: 0.0, max: 360.0 }),
        look('Haze', 'turbidity', { min: 0.5, max: 100.0, log: true }),
        look('Blue of the air', 'air', { min: 0.0, max: 2.0 }),
        look('Clouds', 'clouds', { min: 0.0, max: 1.0 }),
        look('City lights', 'lights', { min: 0.0, max: 4.0 }),
        look('Bloom', 'bloom', { min: 0.0, max: 0.4 }),
        look('Contrast', 'contrast', { min: 0.5, max: 2.0 }),
        look('Saturation', 'saturation', { min: 0.0, max: 2.0 }),
        this.slider('Billows', { min: 0.0, max: 4.0, hint: 'Detail added to the surface of the smoke, which is finer than the grid' }, () => solver().settings.billows, x => {
            let S = solver().settings;
            let toggled = (x > 0.0) != (S.billows > 0.0);
            S.billows = x;
            if (toggled) trinity.start_compiling();
            trinity.render_dirty();
        }),
        look('Density', 'extinctionScale', { min: -3.0, max: 3.0, hint: 'As a power of ten' }),
        look('Glow', 'emissionScale', { min: -3.0, max: 6.0, hint: 'As a power of ten' }),
        look('Forward scattering', 'anisotropy', { min: -0.9, max: 0.9 }),
        this.toggleSwitch('Outline of the domain', () => renderer().settings.show_bounds, x => { renderer().settings.show_bounds = x; trinity.render_dirty(); })
    ];
    appearance.body.append(...this.lookControls.map(c => c.row));

    let scroll = this.fillPanel(this.adjustPanel, 'Settings', [this.sceneSection.element, detail.element, simulation.element, appearance.element]);
    if (!GUI.small() && !GLU.handheld)
        scroll.append(GUI.element('div', { className: 'section' }, GUI.element('p', { className: 'note',
            textContent: 'Keys: space to pause, escape to restart, F to reset the view, H to hide everything, P to save a picture.' })));
}

/** Find out how long each part of the simulation takes on this machine (see js/speed.js), and show the results in front of everything else */
GUI.prototype.testSpeed = async function()
{
    if (GUI.find('speed') || !trinity.is_ready()) return;
    let results = GUI.element('pre');
    let note = GUI.element('p', { className: 'note', textContent: 'This takes about 15 seconds.' });
    let close = GUI.element('button', { type: 'button', textContent: 'Close', hidden: true, onclick: () => box.remove() });
    let copy = GUI.element('button', { type: 'button', textContent: 'Copy', hidden: true, onclick: () => {
        navigator.clipboard.writeText(results.textContent).then(() => { copy.textContent = 'Copied'; }, () => { getSelection().selectAllChildren(results); });
    } });
    let box = GUI.element('section', { id: 'speed', className: 'glass', 'aria-label': 'Speed test' }, [GUI.element('h2', { textContent: 'Speed test' }), note, results, GUI.element('div', { className: 'buttons' }, [copy, close])]);
    GUI.find('container').append(box);
    try
    {
        results.textContent = await SpeedTest.run(text => { results.textContent = text; });
        note.textContent = 'A screenshot of this shows what to work on.';
        copy.hidden = false;
    }
    catch (e)
    {
        console.error(e);
        results.textContent = String(e.stack || e);
        note.textContent = 'The test failed.';
    }
    close.hidden = false;
}

/** Read the declarations of the scene's own settings from its programs */
GUI.prototype.parse = function()
{
    let bindings = [];
    for (const name of Trinity.program_names)
    {
        let heading = null;
        for (const line of trinity.getGlsl(name).split('\n'))
        {
            let comment = /^\s*\/\/\s*([^\/{].*?)\s*$/.exec(line);
            let uniform = /^\s*uniform\s+\w+\s+\w+\s*;.*?\/\/\s*(\{.*\})\s*$/.exec(line);
            if (uniform)
            {
                try
                {
                    let binding = JSON.parse(uniform[1]);
                    if (binding.name !== undefined && binding.default !== undefined) bindings.push(Object.assign({ heading: heading }, binding));
                }
                catch (e) { trinity.errors.push(`${name}: could not read the settings of "${line.trim()}"`); }
            }
            else heading = comment ? comment[1].replace(/^"|"$/g, '') : line.trim() ? null : heading;
        }
    }
    return bindings;
}

/** Recreate the controls of the scene's own settings (keeping their values), and pass these on to the solver. Called before compiling. */
GUI.prototype.refresh = function()
{
    let solver = trinity.getSolver();
    let previous = this.parameters;
    this.parameters = {};
    this.sceneControls = [];
    let elements = [];
    let heading = null;
    let preset = Presets.table[trinity.preset_selection] || {};
    if (preset.description) elements.push(GUI.element('p', { className: 'note', textContent: preset.description }));
    if (preset.explosions && preset.explosions[solver.settings.explosion]) elements.push(...this.explosionPicker(preset));
    let city = solver.settings.structure;
    if (city && !city.model) elements.push(...this.cityPicker(city));
    GUI.find('attribution').hidden = !(city && City.isReal(city));
    for (const b of this.parse())
    {
        let name = b.name;
        let isColor = Array.isArray(b.default);
        if (b.hidden)
        {
            this.parameters[name] = (name in previous) ? previous[name] : b.default;
            solver.syncFloatToShader(name, this.parameters[name]);
            continue;
        }
        this.parameters[name] = (name in previous) ? previous[name] : b.default;
        let set = value => {
            this.parameters[name] = value;
            if (isColor) solver.syncColorToShader(name, value);
            else         solver.syncFloatToShader(name, value);
            trinity.render_dirty();
        };
        set(this.parameters[name]);
        let label = b.label || (name.charAt(0).toUpperCase() + name.slice(1)).replace(/_/g, ' ');
        let control = isColor ? this.colorPicker(label, () => this.parameters[name], set)
                              : this.slider(label, { min: (typeof b.min == 'number') ? b.min : 0.0, max: (typeof b.max == 'number') ? b.max : 5.0*b.default,
                                                     step: b.step, log: b.log, hint: b.hint }, () => this.parameters[name], set);
        if (b.heading && b.heading != heading) elements.push(GUI.element('h3', { textContent: b.heading }));
        heading = b.heading;
        elements.push(control.row);
        this.sceneControls.push(control);
    }
    if (!elements.length) elements.push(GUI.element('p', { className: 'note', textContent: 'This scene has no settings of its own.' }));
    this.sceneSection.body.replaceChildren(...elements);
}

/** Yield and height of an explosion, in words */
GUI.describeExplosion = function(bomb)
{
    let size = (bomb.yield_kt >= 1000.0) ? `${bomb.yield_kt/1000.0} megatons` : `${bomb.yield_kt} kilotons`;
    let height = (bomb.burst_height >= 10.0) ? `${bomb.burst_height} m above the ground` : 'on the ground';
    return `${size}, ${height}: ${bomb.about}`;
}

/** Controls to choose between the historical explosions */
GUI.prototype.explosionPicker = function(preset)
{
    let current = trinity.getSolver().settings.explosion;
    let select = GUI.element('select', { 'aria-label': 'Explosion', onchange: () => trinity.choose_explosion(select.value) },
        Object.keys(preset.explosions).map(name => GUI.element('option', { value: name, textContent: name, selected: name == current })));
    return [GUI.element('h3', { textContent: 'Explosion' }), GUI.element('div', { className: 'picker' }, select),
            GUI.element('p', { className: 'note', textContent: GUI.describeExplosion(preset.explosions[current]) })];
}

/** Controls to choose which city to build */
GUI.prototype.cityPicker = function(city)
{
    let load = async description => {
        controls.forEach(c => { c.disabled = true; });
        try { await trinity.load_city(description); }
        catch (e) { trinity.notify(e.message, true); }
        controls.forEach(c => { c.disabled = false; });
    };
    let other = city.place ? city.place.name : '';
    let options = Object.keys(City.packed).map(name => [name, City.packed[name]]);
    if (other) options.push(['', other]);
    options.push(['invented', 'Invented city']);
    let select = GUI.element('select', { 'aria-label': 'City', onchange: () => {
        if (select.value) load((select.value == 'invented') ? { seed: 1 + Math.floor(10000*Math.random()) } : { city: select.value });
    } }, options.map(([value, text]) => GUI.element('option', { value: value, textContent: text, selected: value == (city.city || (other ? '' : 'invented')) })));

    let input = GUI.element('input', { type: 'text', className: 'wide', placeholder: 'Any other city', 'aria-label': 'Name of any other city', autocomplete: 'off', enterKeyHint: 'go' });
    let search = async () => {
        let name = input.value.trim();
        if (!name) return;
        let place = await City.search(name).catch(e => { trinity.notify(e.message, true); });
        if (place === null) trinity.notify(`There is no city called ${name} on OpenStreetMap`, true);
        if (place) await load({ place: place });
    };
    let go = GUI.element('button', { type: 'submit', textContent: 'Build it' });
    let form = GUI.element('form', { className: 'picker', onsubmit: e => { e.preventDefault(); search(); } }, [input, go]);
    let controls = [select, input, go];
    return [GUI.element('h3', { textContent: 'City' }), GUI.element('div', { className: 'picker' }, select), form];
}

GUI.prototype.getParameters = function() { return this.parameters; }

/** Set the values of the scene's own settings. This takes effect when the scene is next compiled */
GUI.prototype.setParameters = function(parameters) { this.parameters = parameters; }

/** Update all the controls to match the current settings */
GUI.prototype.sync = function()
{
    if (!window.trinity || !trinity.solver) return;
    for (const control of [].concat(this.sceneControls || [], this.simulationControls, this.lookControls, [this.resolutionMenu])) control.update();

    GUI.find('scene-name').textContent = trinity.preset_selection;
    for (const button of this.scenePanel.querySelectorAll('.scene'))
        button.setAttribute('aria-current', String(button.dataset.scene == trinity.preset_selection));
}

///////////////////////////////////////////////////////////////
// Saving and recording
///////////////////////////////////////////////////////////////

GUI.prototype.buildExport = function()
{
    let settings = () => trinity.recorder.settings;
    let button = (label, action, main=false) => GUI.element('button', { type: 'button', textContent: label, className: main ? 'main' : '', onclick: action });
    let choice = (title, note, ...content) => GUI.element('div', { className: 'choice' }, [GUI.element('h3', { textContent: title }), GUI.element('p', { className: 'note', textContent: note }), ...content]);
    let record = kind => { this.show('export', false); trinity.recorder.start(kind); };

    this.videoSize = this.menu('Size', Recorder.sizes, () => settings().size, x => { settings().size = x; });
    this.pace = this.slider('Seconds simulated per frame', { min: 0.002, max: 2.0, log: true }, () => settings().interval, x => { settings().interval = x; });
    this.pace.row.title = 'At 30 frames per second, 0.033 plays in real time';
    this.recordingControls = [this.videoSize, this.pace];

    this.choices = GUI.element('div', {}, [
        choice('Record from the start', 'Every frame is finished properly before the next, however long that takes.',
            this.pace.row, this.videoSize.row,
            GUI.element('div', { className: 'buttons' }, [button('Video', () => record('video'), true), button('VDB sequence', () => record('vdb')), button('Sprite sheet', () => record('sprites'))])),
        choice('Save this moment', 'A VDB file holds the smoke, heat and motion in 3D, for a renderer or to carry on from later. A scene is only the settings and programs.',
            GUI.element('div', { className: 'buttons' }, [button('Picture', () => trinity.save_screenshot()), button('VDB file', () => trinity.io.exportVDB()), button('Scene', () => trinity.save_scene())])),
        choice('Open', 'Volumes from Houdini, Blender, EmberGen and others can be opened here, then set in motion.',
            GUI.element('div', { className: 'buttons' }, [button('VDB or scene file', () => trinity.open_file())]))
    ]);
    this.progressBar = GUI.element('div');
    this.progressText = GUI.element('p', { className: 'note' });
    this.progress = GUI.element('div', { className: 'choice', hidden: true }, [
        GUI.element('h3', { textContent: 'Recording' }), GUI.element('div', { className: 'progress' }, this.progressBar), this.progressText,
        GUI.element('div', { className: 'buttons' }, button('Stop and save', () => trinity.recorder.stop(), true))]);
    this.fillPanel(this.exportPanel, 'Save', [this.progress, this.choices]);
}

GUI.prototype.updateExport = function()
{
    if (!window.trinity || !trinity.recorder) return;
    let recorder = trinity.recorder;
    this.progress.hidden = !recorder.active;
    this.choices.hidden = recorder.active;
    if (recorder.active)
    {
        this.progressBar.style.width = `${100*recorder.progress()}%`;
        this.progressText.textContent = recorder.describe();
    }
    else this.recordingControls.forEach(control => control.update());
}

///////////////////////////////////////////////////////////////
// Code
///////////////////////////////////////////////////////////////

GUI.programs = {
    common:    'Settings and functions used by the others',
    initial:   'The state at the start',
    inject:    'Sources of gas, heat and motion',
    influence: 'Forces',
    collide:   'Solid obstacles',
    render:    'What it looks like'
};

GUI.prototype.buildCode = function()
{
    let tabs = Trinity.program_names.map(name => GUI.element('button', { type: 'button', role: 'tab', title: GUI.programs[name], textContent: name,
        'aria-selected': String(name == 'common'), onclick: e => {
            tabs.forEach(tab => tab.setAttribute('aria-selected', String(tab == e.target)));
            trinity.editor.swapDoc(trinity.getDoc(name));
        } }));
    this.errors = GUI.element('pre', { id: 'errors', hidden: true });
    let close = GUI.element('button', { type: 'button', 'aria-label': 'Close', onclick: () => this.show('code', false) }, GUI.icon('close'));
    this.codePanel.replaceChildren(
        GUI.element('header', {}, [GUI.element('h2', { textContent: 'Programs' }), close]),
        GUI.element('div', { id: 'tabs', role: 'tablist' }, tabs), GUI.find('editor'), this.errors);
    this.errorButton = GUI.find('error-button');
    this.errorButton.addEventListener('click', () => this.show('code', true));
}

GUI.prototype.showErrors = function(errors)
{
    this.errors.hidden = !errors.length;
    this.errors.textContent = [...new Set(errors)].join('\n');
    this.errorButton.hidden = !errors.length;
}

/** Let files be dropped anywhere on the page */
GUI.prototype.buildDropTarget = function()
{
    let target = GUI.find('drop');
    let hasFiles = e => [...(e.dataTransfer ? e.dataTransfer.types : [])].includes('Files');
    window.addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); target.hidden = false; } });
    window.addEventListener('dragleave', e => { if (!e.relatedTarget) target.hidden = true; });
    window.addEventListener('drop', e => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        target.hidden = true;
        if (e.dataTransfer.files[0]) trinity.load_file(e.dataTransfer.files[0]);
    });
}

///////////////////////////////////////////////////////////////
// Caption
///////////////////////////////////////////////////////////////

/** The text of the caption: the time, and the length and name of the scale bar */
GUI.caption = function()
{
    let solver = trinity.getSolver();
    let S = solver.settings;
    if (!S.si_units || S.scale_bar === false) return { time: S.si_units ? GUI.captionTime(solver.shown_time) : `Step ${solver.frame}`, pixels: 0, scale: '' };

    // At the distance of the point which the camera looks at
    let camera = trinity.getCamera();
    let distance = camera.position.distanceTo(trinity.getCameraControls().target);
    let height = trinity.recorder && trinity.recorder.active && trinity.fixed_size ? trinity.fixed_size[1] : window.innerHeight;
    let metersPerPixel = 2.0*distance*Math.tan(0.5*camera.fov*Math.PI/180.0)/height;
    let most = 0.16*height*camera.aspect*metersPerPixel;
    let power = Math.pow(10.0, Math.floor(Math.log10(most)));
    let meters = [5, 2, 1].map(x => x*power).find(x => x <= most);
    let scale = (meters >= 1000.0) ? `${meters/1000} ${(meters == 1000.0) ? 'kilometer' : 'kilometers'}` :
                (meters < 1.0)     ? `${Math.round(100*meters)} centimeters` : `${meters} ${(meters == 1.0) ? 'meter' : 'meters'}`;
    return { time: GUI.captionTime(solver.shown_time), pixels: meters/metersPerPixel, scale: scale.toUpperCase() };
}

GUI.captionTime = function(t) { return `${t.toFixed(t < 0.9995 ? 3 : t < 9.995 ? 2 : 1)} SEC.`; }

/** Called after each frame */
GUI.prototype.update = function()
{
    let solver = trinity.getSolver();
    if (!solver.N) return;
    let waiting = (solver.frame == 0 || trinity.rehearsing); // (see Trinity.pictureJobs)
    let caption = GUI.caption();
    if (trinity.rehearsing) caption.time = GUI.captionTime(0.0);
    let set = (element, text) => { if (element.textContent != text) element.textContent = text; };
    set(GUI.find('caption-time'), caption.time);
    set(GUI.find('caption-label'), caption.scale);
    GUI.find('caption-scale').hidden = !caption.pixels;
    GUI.find('caption-bar').style.width = `${caption.pixels.toFixed(0)}px`;

    let recording = trinity.recorder.active;
    this.playButton.classList.toggle('recording', recording);
    if (recording)              this.playButton.update('stop', 'Stop recording');
    else if (solver.paused)     this.playButton.update('play', trinity.start_when_ready ? 'Getting ready…' : (waiting && solver.settings.start_paused) ? (solver.settings.start_label || 'Start') : 'Play');
    else                        this.playButton.update('pause', 'Pause');

    let now = performance.now();
    if (now - (this.factsTime || 0) < 500.0) return;
    this.factsTime = now;
    if (!this.exportPanel.hidden) this.updateExport();
    if (this.adjustPanel.hidden) return;
    let size = n => n.join(' × ');
    let facts = { 'Air flow': size(solver.N) };
    if (solver.flow) facts['Near the smoke'] = size(solver.N.map(n => 2*n));
    if (solver.getBricks())
    {
        let bricks = solver.getBricks();
        facts['Smoke'] = size(solver.getFineResolution());
        facts['Voxels stored'] = `${(bricks.stored*4096/1.0e6).toFixed(1)} million` + (bricks.stored < bricks.wanted ? ` of ${(bricks.wanted*4096/1.0e6).toFixed(1)}` : '');
    }
    facts['Graphics memory'] = `${((solver.bytes() + trinity.getRenderer().bytes())/1.0e9).toFixed(1)} GB`;
    if (trinity.step_time) facts['Time for each step'] = `${trinity.step_time.toFixed(2)} s`;
    if (solver.settings.si_units && trinity.film_speed) facts['Playing at'] = `${GUI.format(Number(trinity.film_speed.toPrecision(2)))} × real speed`;
    this.facts.replaceChildren(...Object.entries(facts).flatMap(([name, value]) => [GUI.element('dt', { textContent: name }), GUI.element('dd', { textContent: value })]));
}
