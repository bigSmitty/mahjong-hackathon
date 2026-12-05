#!/usr/bin/env node
// One-time setup, the same on Windows, macOS and Linux:   node setup.mjs
//
// 1. Fetches the rules engine at a pinned commit (it has no license file, so we fetch it rather than copy it).
// 2. Installs the referee's one dependency (tsx).
// 3. Builds the C++ starter bot with whatever compiler it finds: g++, clang++, or MSVC's cl.
// 4. Checks that Python 3 is available for the Python starter bot.
// Safe to rerun at any time.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENGINE_REPO = 'https://github.com/youngmabel/mahjong-app.git';
const ENGINE_COMMIT = 'cf45839f93507d8c5686bb396e0b5f498a425348';

const win = process.platform === 'win32';
process.chdir(dirname(fileURLToPath(import.meta.url)));

const step = (s) => console.log(`\n==> ${s}`);
const warn = (s) => console.log(`  !! ${s}`);
const die = (s) => {
  console.error(`\nSetup stopped: ${s}`);
  process.exit(1);
};
/** Run a program; returns its output if it exited 0, else null. Never throws. */
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, ...opts });
  return r.status === 0 ? `${r.stdout ?? ''}${r.stderr ?? ''}` : null;
};
const runLoud = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: 'inherit', windowsHide: true, ...opts }).status === 0;

// --- Node -------------------------------------------------------------------------------------
const major = Number(process.versions.node.split('.')[0]);
if (major < 22) die(`Node ${process.versions.node} is too old; the referee needs Node 22 or newer.${win ? '\n  winget install --id OpenJS.NodeJS.LTS -e   (then open a new terminal)' : ''}`);

// --- Engine -----------------------------------------------------------------------------------
step(`Rules engine (${ENGINE_COMMIT.slice(0, 7)})`);
if (!run('git', ['--version'])) die(`git isn't installed or isn't on PATH.${win ? '\n  winget install --id Git.Git -e   (then open a new terminal)' : ''}`);
const engine = join('vendor', 'engine');
if (run('git', ['-C', engine, 'rev-parse', 'HEAD'])?.trim() === ENGINE_COMMIT) {
  console.log('  already there');
} else {
  rmSync(engine, { recursive: true, force: true });
  mkdirSync(engine, { recursive: true });
  const git = (...args) => runLoud('git', ['-C', engine, ...args]) || die(`git ${args[0]} failed (see above).`);
  git('init', '-q');
  git('remote', 'add', 'origin', ENGINE_REPO);
  git('fetch', '-q', '--depth', '1', 'origin', ENGINE_COMMIT);
  git('checkout', '-q', 'FETCH_HEAD');
  console.log('  fetched');
}

// --- npm --------------------------------------------------------------------------------------
step('Referee dependency (npm install)');
// npm is a .cmd script on Windows, which only runs through a shell.
if (spawnSync('npm install --no-fund --no-audit', { stdio: 'inherit', shell: true }).status !== 0) die('npm install failed (see above).');

// --- C++ starter bot --------------------------------------------------------------------------
step('C++ starter bot');
const src = join('bots', 'cpp', 'starter_bot.cpp');
const exe = join('bots', 'cpp', win ? 'starter_bot.exe' : 'starter_bot');
const gnu = [process.env.CXX, 'g++', 'clang++'].filter(Boolean).find((c) => run(c, ['--version']));
let built = false;
if (gnu) {
  // -static on Windows: otherwise the .exe needs MinGW's DLLs on PATH just to start.
  const flags = ['-std=c++17', '-O2', '-Wall', ...(win ? ['-static'] : []), '-o', exe, src];
  console.log(`  ${gnu} ${flags.join(' ')}`);
  built = runLoud(gnu, flags);
} else if (win && run('where', ['cl'])) {
  const flags = ['/nologo', '/std:c++17', '/O2', '/EHsc', `/Fe:${exe}`, `/Fo:${join('bots', 'cpp')}\\`, src];
  console.log(`  cl ${flags.join(' ')}`);
  built = runLoud('cl', flags);
} else {
  warn('No C++ compiler found, so the C++ starter bot was skipped.');
  if (win) warn('Install one with:  winget install --id BrechtSanders.WinLibs.POSIX.UCRT -e   then open a new terminal and rerun:  node setup.mjs');
  else warn('Install g++ or clang++, then rerun:  node setup.mjs');
}
if (gnu || (win && run('where', ['cl']))) {
  if (built) console.log(`  built ${exe}`);
  else warn('The C++ build failed (see above). The Python starter still works.');
}

// --- Python -----------------------------------------------------------------------------------
step('Python 3 (for the Python starter bot)');
const pyCands = win ? [['py', '-3'], ['python'], ['python3']] : [['python3'], ['python']];
const py = pyCands.find(([c, ...a]) => run(c, [...a, '-c', 'import sys; print(sys.version_info[0])'])?.trim() === '3');
if (py) console.log(`  found: ${py.join(' ')}`);
else warn(`Python 3 not found.${win ? ' Install it with:  winget install --id Python.Python.3.13 -e   (then open a new terminal)' : ''}`);

console.log(`\nReady${existsSync(exe) && py ? '' : ' (with the warnings above)'}. Try:  npm run demo\n`);
