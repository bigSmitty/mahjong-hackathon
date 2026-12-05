/**
 * Check a card file you typed in, and compare it line by line with the printed card.
 *
 *   npm run card -- cards/nmjl-2026.txt              every line: what you typed, its example hand, counts
 *   npm run card -- cards/nmjl-2026.txt --line 2468-3  every concrete hand that one line allows
 *
 * All mistakes are listed at once, each with its line number in your file.
 */

import { readFileSync } from 'node:fs';
import { describeTarget, loadCard, naturalSignature, targetWords, type Card } from '../vendor/engine/src/engine/card';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--line');
const lineArg = args.includes('--line') ? args[args.indexOf('--line') + 1] : undefined;
if (!file) {
  console.error('Usage: npm run card -- cards/nmjl-2026.txt [--line ID]');
  process.exit(2);
}

let text: string;
try {
  text = readFileSync(file, 'utf8').replace(/^﻿/, ''); // Windows editors sometimes add a byte-order mark
} catch {
  console.error(`Can't read ${file}.`);
  process.exit(2);
}

// 1. Check every line on its own, so all mistakes show up in one run.
const lines = text.split(/\r?\n/);
const header = lines.filter((l) => /^\s*(card|name|year|source)\s*:/i.test(l));
const missing = ['card', 'name', 'year', 'source'].filter((k) => !header.some((h) => h.trim().toLowerCase().startsWith(k + ':')));
if (missing.length) {
  console.error(`The file needs these header lines at the top: ${missing.map((k) => `${k}: ...`).join(', ')}. See cards/TEMPLATE.txt.`);
  process.exit(1);
}
const errors: string[] = [];
lines.forEach((line, i) => {
  if (!line.includes('|') || line.trim().startsWith('#')) return;
  const solo = `${header.join('\n')}\n${line}\n`;
  try {
    loadCard(solo);
  } catch (e) {
    const msg = (e as Error).message.replace(/^Line \d+:\s*/, '');
    errors.push(`  line ${i + 1}: ${line.trim()}\n           ${msg}`);
  }
});
if (errors.length) {
  console.log(`${errors.length} line${errors.length === 1 ? '' : 's'} to fix in ${file}:\n`);
  console.log(errors.join('\n\n'));
  console.log('\nThe notation is explained in CARD-GUIDE.md.');
  process.exit(1);
}

// 2. Every line compiles: load the whole card (this also catches duplicate ids).
let card: Card;
try {
  card = loadCard(text);
} catch (e) {
  console.log(`Almost: ${(e as Error).message}`);
  process.exit(1);
}

if (lineArg) {
  const i = card.hands.findIndex((h) => h.id.toLowerCase() === lineArg.toLowerCase());
  if (i < 0) {
    console.error(`No line with id "${lineArg}". Ids: ${card.hands.map((h) => h.id).join(', ')}`);
    process.exit(2);
  }
  const ts = card.targetsByHand[i] ?? [];
  console.log(`${card.hands[i]!.id}: ${ts.length} concrete hands\n`);
  ts.forEach((t, k) => console.log(`${String(k + 1).padStart(4)}. ${targetWords(t).join(' | ')}`));
  process.exit(0);
}

// 3. The report: compare each "Example" with the printed card.
console.log(`${card.name}: ${card.hands.length} lines, ${card.targets.length} concrete hands\n`);
const sections = new Map<string, { lines: number; targets: number }>();
card.hands.forEach((h, i) => {
  const ts = card.targetsByHand[i] ?? [];
  const sec = sections.get(h.section) ?? { lines: 0, targets: 0 };
  sec.lines++;
  sec.targets += ts.length;
  sections.set(h.section, sec);
  const distinct = new Set(ts.map(naturalSignature)).size;
  console.log(`${h.id}   ${h.concealed ? 'C (concealed)' : 'X'}   ${h.value} points${h.jokerlessBonus ? '' : ', no jokerless bonus'}`);
  console.log(`  You typed:  ${h.alternatives.map((a) => a.display).join('   -or-   ')}`);
  if (h.note) console.log(`  Note:       ${h.note}`);
  console.log(`  Versions:   ${ts.length}${distinct !== ts.length ? ` (${distinct} different sets of tiles)` : ''}`);
  if (ts[0]) console.log(`  Example:    ${targetWords(ts[0]).join(' | ')}\n              ${describeTarget(ts[0])}`);
  console.log('');
});
console.log('By section:');
for (const [name, s] of sections) console.log(`  ${name.padEnd(22)} ${String(s.lines).padStart(2)} line${s.lines === 1 ? ' ' : 's'}  ${String(s.targets).padStart(5)} concrete hands`);
console.log(`
Check: does every line's example match the printed card? Is the number of lines per section right?
For a line with many versions, list them all with:  npm run card -- ${file} --line <id>
When it all matches, play with it:  npx tsx referee/referee.ts --card ${file} ...`);
