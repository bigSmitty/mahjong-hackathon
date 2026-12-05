/**
 * Browse the games of an earlier match:   npx tsx referee/viewer.ts logs/<run>   (or: npm run viewer -- logs/<run>)
 * The run must have been played with --watch or --replays, which save every game to logs/<run>/replays/.
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Spectator, openBrowser } from './spectator';

const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const port = portArg >= 0 ? Number(args[portArg + 1]) : 8080;
let dir = args.find((a, i) => !a.startsWith('--') && (portArg < 0 || i !== portArg + 1));

if (!dir) {
  // No folder given: use the newest run that has replays.
  const runs = existsSync('logs')
    ? readdirSync('logs')
        .map((d) => join('logs', d))
        .filter((d) => existsSync(join(d, 'replays', 'index.json')))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    : [];
  dir = runs[0];
  if (!dir) {
    console.error('No saved games found. Play a match with --watch (or --replays) first, then run this again.');
    process.exit(2);
  }
}
const replays = existsSync(join(dir, 'replays')) ? join(dir, 'replays') : dir;
if (!existsSync(join(replays, 'index.json'))) {
  console.error(`No saved games in ${dir}. Only matches played with --watch or --replays save them.`);
  process.exit(2);
}

const spectator = Spectator.fromReplays(replays);
const url = await spectator.listen(port);
console.log(`Viewer for ${dir} at ${url}   (Ctrl+C to stop)`);
if (!args.includes('--no-open')) openBrowser(url);
