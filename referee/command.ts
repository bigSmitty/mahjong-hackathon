/**
 * Turning a --bot command line into something to launch, the same way on Windows, macOS and Linux.
 *
 * No shell is involved: the command is split into words (quotes group words, backslashes are kept so Windows
 * paths work), and the program is found directly. That avoids cmd.exe's quirks with "./" and "/" in paths.
 *  - A path ("./bots/cpp/starter_bot", "bots\\me\\bot.exe") is resolved from the project folder; on Windows
 *    ".exe" is added when the file has no extension.
 *  - On Windows, "python3" and "python" mean whichever real Python works: the py launcher first, then
 *    python.exe (skipping the Microsoft Store placeholder).
 *  - On Windows, programs are looked up on PATH with PATHEXT, so "npx", "gradle" and other .cmd/.bat
 *    launchers work too (those, and only those, run through cmd.exe).
 */

import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export interface Launch {
  file: string;
  args: string[];
  shell: boolean;
}

export interface Env {
  platform: NodeJS.Platform;
  cwd: string;
  pathVar: string;
  pathExt: string;
  isFile: (p: string) => boolean;
  findPython: () => string[] | null;
}

function isFile(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
}

let pythonCache: string[] | null | undefined;
/** The first Python 3 that actually runs. The Microsoft Store "python" placeholder fails this test. */
export function findWindowsPython(): string[] | null {
  if (pythonCache !== undefined) return pythonCache;
  for (const cand of [['py', '-3'], ['python'], ['python3']]) {
    const r = spawnSync(cand[0]!, [...cand.slice(1), '-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8', windowsHide: true });
    if (r.status === 0 && r.stdout.trim() === '3') return (pythonCache = cand);
  }
  return (pythonCache = null);
}

export function defaultEnv(): Env {
  return {
    platform: process.platform,
    cwd: process.cwd(),
    pathVar: process.env.PATH ?? process.env.Path ?? '',
    pathExt: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD',
    isFile,
    findPython: findWindowsPython,
  };
}

/** Split a command line into words. Single or double quotes group words; backslashes are ordinary characters. */
export function splitCommand(command: string): string[] {
  const words: string[] = [];
  let cur = '';
  let started = false;
  let quote: string | null = null;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) words.push(cur);
      cur = '';
      started = false;
    } else {
      cur += ch;
      started = true;
    }
  }
  if (quote) throw new Error(`unmatched ${quote} in "${command}"`);
  if (started) words.push(cur);
  return words;
}

const quoteForCmd = (w: string) => (/[\s"&|<>^]/.test(w) ? `"${w.replace(/"/g, '""')}"` : w);

export function resolveCommand(command: string, env: Env = defaultEnv()): Launch | { error: string } {
  let words: string[];
  try {
    words = splitCommand(command);
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (words.length === 0) return { error: 'empty command' };
  const win = env.platform === 'win32';
  const p = win ? path.win32 : path.posix;
  let [file, ...args] = words as [string, ...string[]];
  let verifiedPython = false;

  if (file.includes('/') || (win && file.includes('\\'))) {
    const full = p.resolve(env.cwd, file);
    const candidates = win && !p.extname(full) ? [full + '.exe', full] : [full];
    const found = candidates.find(env.isFile);
    if (!found) {
      const hint = file.includes('cpp') ? ' Did the C++ build succeed? Run: node setup.mjs' : '';
      return { error: `can't find ${candidates.join(' or ')}.${hint}` };
    }
    file = found;
  } else if (win && (file === 'python3' || file === 'python')) {
    const py = env.findPython();
    if (!py) return { error: 'no working Python 3 found. Install it with: winget install --id Python.Python.3.13 -e  (then open a new terminal)' };
    args = [...py.slice(1), ...args];
    file = py[0]!;
    verifiedPython = true;
  }

  if (win && !p.isAbsolute(file)) {
    // Look the program up on PATH the way cmd.exe would, so .cmd/.bat launchers are found too.
    const exts = ['', ...env.pathExt.split(';').filter(Boolean).map((e) => e.toLowerCase())];
    const dirs = env.pathVar.split(';').filter(Boolean);
    let found: string | undefined;
    for (const dir of dirs) {
      for (const ext of p.extname(file) ? [''] : exts) {
        const cand = p.join(dir, file + ext);
        if (env.isFile(cand)) {
          found = cand;
          break;
        }
      }
      if (found) break;
    }
    // A Store-installed Python is an "app execution alias" that a file check can't see, but it ran a moment
    // ago in findPython, so launching it by name works.
    if (!found && !verifiedPython) return { error: `"${file}" isn't on PATH. Install it, or give the full path to the program.` };
    if (found) file = found;
  }

  if (win && /\.(cmd|bat)$/i.test(file)) {
    // Batch files can only run through cmd.exe.
    return { file: [file, ...args].map(quoteForCmd).join(' '), args: [], shell: true };
  }
  return { file, args, shell: false };
}
