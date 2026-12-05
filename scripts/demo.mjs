// npm run demo: the two starter bots plus two built-in players, 8 games. Extra arguments go to the referee,
// e.g.  npm run demo -- --walls 10 --transcripts
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(join(dirname(fileURLToPath(import.meta.url)), '..'));
const win = process.platform === 'win32';

const bots = ['--bot', 'Py=python3 -u bots/python/starter_bot.py'];
if (existsSync(join('bots', 'cpp', win ? 'starter_bot.exe' : 'starter_bot'))) bots.push('--bot', 'Cpp=./bots/cpp/starter_bot');
else console.log('(The C++ starter bot isn\'t built, so it sits out. Install a compiler and rerun: node setup.mjs)\n');

const tsx = join('node_modules', 'tsx', 'dist', 'cli.mjs');
if (!existsSync(tsx)) {
  console.error('tsx is missing. Run setup first:  node setup.mjs');
  process.exit(1);
}
const r = spawnSync(process.execPath, [tsx, join('referee', 'referee.ts'), ...bots, '--walls', '2', ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
