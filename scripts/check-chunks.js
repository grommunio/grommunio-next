// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 grommunio GmbH

// Fails when chunks of the production build import each other in a circle.
// The browser then stops with "Cannot access X before initialization" on
// the first load, and neither the type check nor a unit test sees it.
// Only static imports count: an import() runs after both sides are loaded.
const fs = require('fs');
const path = require('path');

const STATIC_IMPORT =
  /\b(?:import|export)(?![\w$])\s*(?:[^"'()`;]*?\bfrom\s*)?["'](\.\.?\/[^"']+)["']/g;

// File name -> names of the chunks in the same directory it imports
function staticImports(dir) {
  const files = fs.readdirSync(dir).filter(name => /\.m?js$/.test(name)).sort();
  const known = new Set(files);
  const graph = new Map();
  for (const name of files) {
    const code = fs.readFileSync(path.join(dir, name), 'utf8');
    const found = new Set();
    for (const match of code.matchAll(STATIC_IMPORT)) {
      const target = path.relative(dir, path.resolve(dir, match[1].split('?')[0]));
      if (known.has(target)) found.add(target);
    }
    graph.set(name, [...found].sort());
  }
  return graph;
}

// One circle per group of chunks that reach each other, as a list of names
function findCycles(graph) {
  const cycles = [];
  const state = new Map();
  const stack = [];
  const visit = name => {
    state.set(name, 'open');
    stack.push(name);
    for (const next of graph.get(name) || []) {
      if (state.get(next) === 'open') {
        const cycle = stack.slice(stack.indexOf(next));
        // The chunks of a reported circle are not reported again
        if (!cycles.some(seen => cycle.every(n => seen.includes(n)))) cycles.push(cycle);
      } else if (!state.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    state.set(name, 'done');
  };
  for (const name of graph.keys()) if (!state.has(name)) visit(name);
  return cycles;
}

module.exports = { staticImports, findCycles };

if (require.main === module) {
  const dir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'build', 'assets'));
  if (!fs.existsSync(dir)) {
    console.error(`check:chunks: ${dir} does not exist, run "yarn build" first`);
    process.exit(2);
  }
  const graph = staticImports(dir);
  const cycles = findCycles(graph);
  for (const cycle of cycles) {
    console.error(`check:chunks: import cycle: ${[...cycle, cycle[0]].join(' -> ')}`);
  }
  if (cycles.length > 0) {
    console.error('check:chunks: see manualChunks in vite.config.ts');
    process.exit(1);
  }
  console.log(`check:chunks: ${graph.size} chunks, no import cycle`);
}
