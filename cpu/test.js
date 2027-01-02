#!/usr/bin/env node
/**
* Runs the numerical checks of the solver (tests/tests.js) on the CPU.   node test.js [resolution] [names of tests, separated by commas]
* To run them on the GPU instead, open tests/index.html.
*/

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const [resolution, names] = process.argv.slice(2);
global.window = global;
global.location = { search: `?N=${resolution || 64}${names ? '&test=' + names : ''}` };
global.document = { createElement: () => ({}), getElementById: () => ({ appendChild: () => {} }) };
global.GLU = require('./glu.js')();
GLU.release = null; // (some of the tests look at intermediate results)
GLU.setupGL = () => {};
for (const file of ['js/shaders.js', 'js/multigrid.js', 'js/bricks.js', 'js/flow.js', 'js/fragments.js', 'js/blast.js', 'js/solver.js', 'tests/tests.js'])
    vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), { filename: file });
if (typeof window.onload == 'function') window.onload();
