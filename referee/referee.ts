/**
 * The referee: runs a match between up to four bots and prints a results table.
 *
 *   npx tsx referee/referee.ts --bot "Sir=./bots/cpp/starter_bot" --bot "Py=python3 -u bots/python/starter_bot.py"
 *
 * Every bot is launched once and kept running for the whole match. Empty seats are filled with the engine's
 * built-in computer player. Each shuffled wall is played four times with the bots rotated one seat each time,
 * so every bot gets every seat (and East) with the same tiles. Run with --help for all options.
 */

import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { apply, checkInvariants, newGame, pendingSeats, revalidateWin } from '../vendor/engine/src/engine/engine';
import { seatView } from '../vendor/engine/src/engine/view';
import { loadCard, type Card } from '../vendor/engine/src/engine/card';
import { PRACTICE_CARD_TEXT } from '../vendor/engine/src/engine/cards/practice';
import { makeRules, type RuleOptions } from '../vendor/engine/src/engine/rules';
import { createBot, type Bot } from '../vendor/engine/src/bots/bot';
import { botConfig } from '../vendor/engine/src/bots/config';
import type { Action, GameEvent, GameState } from '../vendor/engine/src/engine/state';
import { BotProcess } from './botproc';
import { resolveCommand, type Launch } from './command';
import { Spectator, openBrowser } from './spectator';
import { decideMessage, eventsForSeat, helloMessage, resultJson, spectatorFrame, toAction } from './protocol';

// ---------------------------------------------------------------------------------------------
// Options

const HELP = `Usage: npx tsx referee/referee.ts [options]

  --bot NAME=COMMAND   A bot and the command that starts it (repeat up to 4 times), e.g.
                         --bot "Sir=./bots/cpp/starter_bot"   --bot "Py=python3 -u bots/python/starter_bot.py"
                       Paths are relative to this folder. No shell is used: quotes group words, nothing else is
                       special. On Windows ".exe" is added to paths for you, and python3/python find a working
                       Python 3. COMMAND "builtin" (or builtin:1 / builtin:3) uses the engine's own computer player.
                       Seats you don't fill get builtin players.
  --walls N            Shuffled walls to play (default 5). Each is played 4 times, rotating seats: 4N games.
  --seed TEXT          Seed for the walls (default "hackathon"). Same seed + same bots = same games.
  --time-limit MS      Time allowed per decision (default 5000). The first message gets 4x this.
  --retries N          Second chances after an illegal move (default 1). Then the builtin player moves for you.
  --card FILE          A card in the engine's notation (default: the engine's invented practice card).
  --safety on|off      on: exposures that would make your own hand dead are refused. off (default): allowed,
                       as at a real table, and the hand goes dead.
  --logs DIR           Where logs go (default logs/<date-time>).
  --transcripts        Save every message to and from each bot (<name>.in.jsonl / <name>.out.jsonl).
  --watch              Open the viewer in your browser and watch the games live (all hands face up).
                       Games are also saved for replay: npx tsx referee/viewer.ts logs/<run>
  --pace MS            Pause after every move so people can follow (default 250 with --watch, else 0).
  --port N             Port for the viewer (default 8080).
  --no-open            With --watch: don't open a browser, just print the address.
  --replays            Save every game for the viewer without watching live.
  --step               Watch in step mode: the match pauses before every decision until you press
                       "Next move" (or "Next bot move") in the viewer. Implies --watch.
  --fast               Skip the engine's self-checks after every move.
  --quiet              Only print the final table.
`;

interface Options {
  bots: { name: string; command: string }[];
  walls: number;
  seed: string;
  timeLimit: number;
  retries: number;
  cardFile: string | null;
  safety: boolean;
  logDir: string;
  transcripts: boolean;
  check: boolean;
  quiet: boolean;
  watch: boolean;
  pace: number | null;
  port: number;
  open: boolean;
  replays: boolean;
  step: boolean;
}

function parseArgs(argv: string[]): Options {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
  const o: Options = {
    bots: [],
    walls: 5,
    seed: 'hackathon',
    timeLimit: 5000,
    retries: 1,
    cardFile: null,
    safety: false,
    logDir: join('logs', stamp),
    transcripts: false,
    check: true,
    quiet: false,
    watch: false,
    pace: null,
    port: 8080,
    open: true,
    replays: false,
    step: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => {
      const v = argv[++i];
      if (v === undefined) fail(`${a} needs a value`);
      return v!;
    };
    const num = (v: string) => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0) fail(`${a} needs a whole number, got "${v}"`);
      return n;
    };
    switch (a) {
      case '--bot': {
        const v = next();
        const eq = v.indexOf('=');
        if (eq <= 0) fail(`--bot needs NAME=COMMAND, got "${v}"`);
        o.bots.push({ name: v.slice(0, eq).trim(), command: v.slice(eq + 1).trim() });
        break;
      }
      case '--walls': o.walls = num(next()); break;
      case '--seed': o.seed = next(); break;
      case '--time-limit': o.timeLimit = num(next()); break;
      case '--retries': o.retries = num(next()); break;
      case '--card': o.cardFile = next(); break;
      case '--safety': o.safety = next() === 'on'; break;
      case '--logs': o.logDir = next(); break;
      case '--transcripts': o.transcripts = true; break;
      case '--fast': o.check = false; break;
      case '--quiet': o.quiet = true; break;
      case '--watch': o.watch = true; break;
      case '--pace': o.pace = num(next()); break;
      case '--port': o.port = num(next()); break;
      case '--no-open': o.open = false; break;
      case '--replays': o.replays = true; break;
      case '--step': o.step = true; o.watch = true; break;
      case '--help': case '-h': console.log(HELP); process.exit(0);
      default: fail(`Unknown option "${a}" (see --help)`);
    }
  }
  if (o.bots.length > 4) fail('At most 4 bots.');
  const names = new Set(o.bots.map((b) => b.name));
  if (names.size !== o.bots.length) fail('Bot names must be different.');
  const fillers = ['Steady-A', 'Steady-B', 'Steady-C', 'Steady-D'].filter((n) => !names.has(n));
  while (o.bots.length < 4) o.bots.push({ name: fillers.shift()!, command: 'builtin' });
  return o;
}

function fail(msg: string): never {
  console.error(`referee: ${msg}`);
  process.exit(2);
}

// ---------------------------------------------------------------------------------------------
// Entrants (the four bots) and their statistics

interface Stats {
  games: number;
  wins: number;
  selfPicks: number;
  fedWins: number;
  points: number;
  decisions: number;
  totalMs: number;
  maxMs: number;
  illegal: number;
  timeouts: number;
  crashes: number;
  takeovers: number;
}

interface Entrant {
  name: string;
  command: string;
  builtinLevel: 1 | 2 | 3 | null;
  launch: Launch | null;
  proc: BotProcess | null;
  crashed: string | null;
  nextId: number;
  stats: Stats;
  /** The builtin player used for this seat this game (the entrant itself, or its stand-in). */
  stand: Bot | null;
}

function newStats(): Stats {
  return { games: 0, wins: 0, selfPicks: 0, fedWins: 0, points: 0, decisions: 0, totalMs: 0, maxMs: 0, illegal: 0, timeouts: 0, crashes: 0, takeovers: 0 };
}

function builtinLevel(command: string): 1 | 2 | 3 | null {
  const m = /^builtin(?::([123]))?$/.exec(command);
  return m ? ((Number(m[1] ?? 2) as 1 | 2 | 3)) : null;
}

// ---------------------------------------------------------------------------------------------
// Match

interface Ctx {
  o: Options;
  card: Card;
  rules: RuleOptions;
  log: (line: string) => void;
  spectator?: Spectator;
}

async function main(): Promise<void> {
  const o = parseArgs(process.argv.slice(2));
  mkdirSync(o.logDir, { recursive: true });
  // (A byte-order mark from some Windows editors is stripped.)
  const card = loadCard(o.cardFile ? readFileSync(o.cardFile, 'utf8').replace(/^﻿/, '') : PRACTICE_CARD_TEXT);
  const rules = makeRules({ safety: o.safety });
  const faultLog = join(o.logDir, 'faults.log');
  const ctx: Ctx = { o, card, rules, log: (line) => appendFileSync(faultLog, line + '\n') };
  const say = (s: string) => {
    if (!o.quiet) console.log(s);
  };

  say(`Card: ${card.name} (${card.targets.length} concrete hands)   Safety: ${o.safety ? 'on' : 'off'}   Logs: ${o.logDir}`);

  const entrants: Entrant[] = o.bots.map((b) => {
    const level = builtinLevel(b.command);
    let found: Launch | null = null;
    if (level === null) {
      const r = resolveCommand(b.command);
      if ('error' in r) fail(`bot "${b.name}": ${r.error}`);
      found = r;
    }
    return { name: b.name, command: b.command, builtinLevel: level, launch: found, proc: null, crashed: null, nextId: 0, stats: newStats(), stand: null };
  });

  // The viewer starts before the bots, so even their hello exchange shows up in its pipe log.
  const totalGames = o.walls * 4;
  let viewerUrl: string | null = null;
  if (o.watch || o.replays) {
    const pace = o.pace ?? (o.watch ? 250 : 0);
    o.pace = pace;
    ctx.spectator = new Spectator({ bots: entrants.map((e) => e.name), totalGames, card: card.name, pace, live: o.watch }, join(o.logDir, 'replays'), o.step);
    if (o.watch) {
      viewerUrl = await ctx.spectator.listen(o.port);
      console.log(
        o.step
          ? `Watch at ${viewerUrl}  (step mode: the match waits for "Next move" in the viewer)`
          : `Watch at ${viewerUrl}  (${pace} ms between moves; change with --pace)`,
      );
      if (o.step) ctx.spectator.onFirstWait = () => console.log('Paused before the first move. Press "Next move" in the viewer.');
      if (o.open) openBrowser(viewerUrl);
      if (!o.step) await sleep(2000); // give the browser a moment to connect before game 1 starts
    }
  }

  await Promise.all(entrants.map((e) => (e.builtinLevel === null ? launch(ctx, e, say) : undefined)));
  const broken = entrants.filter((e) => e.crashed);
  if (broken.length > 0) {
    // A bot that can't even say hello is a setup problem: stop now rather than play a match without it.
    await Promise.all(entrants.map((e) => e.proc?.close()));
    fail(
      broken.map((e) => `bot "${e.name}" didn't start (${e.crashed}). See ${join(o.logDir, `${e.name}.stderr.log`)}`).join('\n') +
        '\nTry running the command yourself to see what happens.',
    );
  }

  let gameNo = 0;
  const gamesFile = join(o.logDir, 'games.jsonl');
  for (let w = 0; w < o.walls; w++) {
    const seed = `${o.seed}-w${w}`;
    for (let rot = 0; rot < 4; rot++) {
      gameNo++;
      // entrant i sits in seat (i + rot) % 4; seat 0 is always East (the dealer)
      const bySeat = [0, 1, 2, 3].map((s) => entrants[(s - rot + 4) % 4]!);
      const result = await playGame(ctx, bySeat, seed, gameNo);
      writeFileSync(gamesFile, JSON.stringify({ game: gameNo, seed, seats: bySeat.map((e) => e.name), result }) + '\n', { flag: 'a' });
      say(`[${String(gameNo).padStart(String(totalGames).length)}/${totalGames}] wall ${w + 1} seats ${bySeat.map((e) => e.name).join(',')}  ->  ${describe(result, bySeat)}`);
    }
  }

  await Promise.all(entrants.map((e) => e.proc?.close()));
  const table = summary(entrants, totalGames);
  console.log('\n' + table);
  for (const e of entrants) {
    if (e.proc && e.proc.noise > 0)
      console.log(`Note: ${e.name} printed ${e.proc.noise} non-JSON line(s) on stdout (debug output belongs on stderr), e.g. ${JSON.stringify(e.proc.noiseSamples[0])}`);
    if (e.stats.crashes > 0) console.log(`Note: ${e.name} crashed ${e.stats.crashes} time(s); see ${e.name}.stderr.log and faults.log in ${o.logDir}.`);
  }
  if (entrants.some((e) => e.stats.takeovers > 0))
    console.log('Takeovers are moves the builtin player made for a bot (after an illegal move, timeout or crash); they count toward that bot\'s results.');
  writeFileSync(join(o.logDir, 'results.json'), JSON.stringify({ options: o, card: card.id, bots: entrants.map((e) => ({ name: e.name, command: e.command, ...e.stats })) }, null, 2));
  writeFileSync(join(o.logDir, 'summary.txt'), table + '\n');
  ctx.spectator?.endMatch({ bots: entrants.map((e) => ({ name: e.name, ...e.stats })) });
  if (viewerUrl) console.log(`\nThe viewer is still up at ${viewerUrl} for replays. Press Ctrl+C to stop.`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function describe(result: ReturnType<typeof resultJson>, bySeat: Entrant[]): string {
  if (result.type !== 'mahjong') return result.type === 'wall' ? 'wall game' : 'three dead hands';
  const who = bySeat[result.winner as number]!.name;
  const how = result.selfPick ? 'self-pick' : `on ${bySeat[result.from as number]!.name}'s discard`;
  return `${who} wins ${result.hand} (${how}, ${result.value} pts${result.jokerless ? ', jokerless' : ''})`;
}

const MAX_RESTARTS = 3;

/** Start (or restart) a bot program and say hello. On failure, e.crashed says why. */
async function launch(ctx: Ctx, e: Entrant, say: (s: string) => void, restart = false): Promise<void> {
  const { o, card, rules } = ctx;
  e.proc = new BotProcess(e.name, e.launch!, o.logDir, o.transcripts, (dir, line) => ctx.spectator?.pipe(e.name, dir, line));
  e.crashed = null;
  const r = await e.proc.request(helloMessage(e.nextId++, e.name, card, rules, o.timeLimit) as { id: number }, o.timeLimit * 4);
  if (!r.ok) {
    e.crashed = r.reason === 'timeout' ? `no answer to hello within ${o.timeLimit * 4} ms` : r.detail;
    if (restart) {
      e.stats.crashes++;
      ctx.log(`${e.name}: restart failed: ${e.crashed}`);
    }
    return;
  }
  const own = r.reply.name;
  say(`  ${e.name}: ready${typeof own === 'string' && own !== e.name ? ` (calls itself "${own}")` : ''}`);
}

function noteFailure(ctx: Ctx, e: Entrant, reason: string, detail: string, where: string): void {
  if (reason === 'timeout') e.stats.timeouts++;
  if (reason === 'crash' && !e.crashed) {
    e.crashed = detail;
    e.stats.crashes++;
    const next = e.stats.crashes <= MAX_RESTARTS ? 'the builtin player finishes this game and the bot restarts next game' : 'the builtin player takes its seat for the rest of the match';
    console.error(`!! ${e.name} crashed (${detail}) at ${where}: ${next}.`);
    ctx.spectator?.pipe(e.name, 'note', `Crashed (${detail}): ${next}.`);
  } else if (reason === 'timeout') {
    ctx.spectator?.pipe(e.name, 'note', `No reply ${detail.replace(/^no reply /, '')}. The built-in player moves instead.`);
  } else if (reason !== 'crash') {
    ctx.spectator?.pipe(e.name, 'note', detail);
  }
  ctx.log(`${e.name}: ${reason} at ${where}: ${detail}`);
}

// ---------------------------------------------------------------------------------------------
// One game

async function playGame(ctx: Ctx, bySeat: Entrant[], seed: string, gameNo: number) {
  const { o, card, rules } = ctx;
  // Bots that crashed last game get a fresh start (up to MAX_RESTARTS times per match).
  await Promise.all(
    bySeat.map(async (e) => {
      if (!e.crashed || e.builtinLevel !== null || e.stats.crashes > MAX_RESTARTS) return;
      await e.proc?.close();
      await launch(ctx, e, (s) => ctx.log(`restart: ${s.trim()}`), true);
    }),
  );
  let { state, events } = newGame({ seed, cardId: card.id, rules, dealer: 0 });
  const names = bySeat.map((e) => e.name);
  const pending: Record<string, unknown>[][] = [[], [], [], []];
  const deliver = (evs: GameEvent[]) => {
    for (let s = 0; s < 4; s++) pending[s]!.push(...eventsForSeat(evs, s));
  };
  deliver(events);
  bySeat.forEach((e, s) => {
    e.stand = createBot(botConfig(e.builtinLevel ?? 2), `${seed}:${s}:${e.name}`);
  });
  // Spectators see every move with all hands face up (and, with --pace, at a followable speed).
  const spec = ctx.spectator;
  const show = async (evs: GameEvent[]) => {
    if (!spec) return;
    spec.frame(gameNo, spectatorFrame(state, state.phase.name === 'ended' ? [] : pendingSeats(state), evs));
    if (o.pace && spec.running) await sleep(o.pace); // in step mode the viewer sets the pace
  };
  spec?.startGame(gameNo, seed, names);
  await show(events);

  let actions = 0;
  while (state.phase.name !== 'ended') {
    if (++actions > 5000) throw new Error(`game ${gameNo} did not finish within 5000 actions`);
    const seats = pendingSeats(state);
    // Paused or stepping in the viewer? Wait here, before anything is sent, so no bot's clock is running.
    if (spec)
      await spec.gate({
        phase: state.phase.name,
        seats,
        names: seats.map((s) => names[s]!),
        program: seats.some((s) => bySeat[s]!.proc !== null && !bySeat[s]!.crashed),
      });
    // Everyone who has to answer now decides from the same position (so simultaneous Charleston passes and
    // call-window answers can't leak through each other); then the answers are applied in seat order.
    const before = state;
    const choices = await Promise.all(
      seats.map(async (seat) => {
        const evs = pending[seat]!.splice(0);
        return { seat, action: await decide(ctx, bySeat[seat]!, before, seat, gameNo, names, evs) };
      }),
    );
    for (const { seat, action } of choices) {
      let r = apply(state, seat, action);
      if (!r.ok) {
        // Can't happen for independent answers, but never let a game stall.
        ctx.log(`${bySeat[seat]!.name}: action refused after acceptance (${r.violation.message}); builtin moves instead`);
        r = apply(state, seat, bySeat[seat]!.stand!.decide(seatView(state, seat)));
        if (!r.ok) throw new Error(`builtin move refused: ${r.violation.message}`);
      }
      state = r.state;
      deliver(r.events);
      if (o.check) {
        const problems = checkInvariants(state);
        if (problems.length > 0) throw new Error(`engine self-check failed in game ${gameNo}: ${problems.join('; ')}`);
      }
      await show(r.events);
      if (state.phase.name === 'ended') break;
    }
  }
  if (o.check) {
    const bad = revalidateWin(state);
    if (bad) throw new Error(`engine self-check failed in game ${gameNo}: ${bad}`);
  }

  const result = resultJson(state.phase.result, card);
  tally(bySeat, state);
  // gameOver to every program bot (answers are just acknowledgements)
  await Promise.all(
    bySeat.map(async (e, seat) => {
      if (!e.proc || e.crashed) return;
      const msg = { type: 'gameOver', id: e.nextId++, game: gameNo, seat, names, result, events: pending[seat]!.splice(0) };
      const r = await e.proc.request(msg, o.timeLimit);
      if (!r.ok) noteFailure(ctx, e, r.reason, r.detail, `gameOver ${gameNo}`);
    }),
  );
  spec?.endGame(gameNo, result); // after gameOver, so those messages are in this game's pipe log
  if (spec && o.watch && o.pace && spec.running) await sleep(4000); // let people take in the result before the next deal
  return result;
}

function tally(bySeat: Entrant[], state: GameState): void {
  if (state.phase.name !== 'ended') return;
  const r = state.phase.result;
  bySeat.forEach((e, seat) => {
    e.stats.games++;
    e.stats.points += r.payments[seat] ?? 0;
  });
  if (r.type === 'mahjong') {
    const w = bySeat[r.winner]!.stats;
    w.wins++;
    if (r.selfPick) w.selfPicks++;
    if (r.from !== null) bySeat[r.from]!.stats.fedWins++;
  }
}

// ---------------------------------------------------------------------------------------------
// One decision

async function decide(ctx: Ctx, e: Entrant, state: GameState, seat: number, gameNo: number, names: string[], events: Record<string, unknown>[]): Promise<Action> {
  const { o } = ctx;
  const builtinMove = () => e.stand!.decide(seatView(state, seat));
  if (!e.proc) return builtinMove();
  if (e.crashed) {
    e.stats.takeovers++;
    return builtinMove();
  }
  const msg = decideMessage(state, seat, e.nextId++, gameNo, names, events) as { id: number } & Record<string, unknown>;
  let r = await e.proc.request(msg, o.timeLimit);
  for (let attempt = 0; ; attempt++) {
    if (!r.ok) {
      noteFailure(ctx, e, r.reason, r.detail, `game ${gameNo} id ${msg.id} (${msg.phase})`);
      if (r.reason !== 'badId') {
        e.stats.takeovers++;
        return builtinMove();
      }
    } else {
      e.stats.decisions++;
      e.stats.totalMs += r.ms;
      e.stats.maxMs = Math.max(e.stats.maxMs, r.ms);
    }
    let reason: string;
    let codeName = 'illegal';
    if (r.ok) {
      const conv = toAction(state, seat, r.reply);
      if ('action' in conv) {
        const check = apply(state, seat, conv.action);
        if (check.ok) return conv.action;
        reason = check.violation.message;
        codeName = check.violation.code;
      } else reason = conv.error;
    } else reason = `Your reply had the wrong id: ${r.detail}.`;
    e.stats.illegal++;
    ctx.log(`${e.name}: illegal move in game ${gameNo} id ${msg.id} (${msg.phase}): ${reason}  reply=${r.ok ? JSON.stringify(r.reply) : '-'}`);
    if (attempt >= o.retries) {
      e.stats.takeovers++;
      ctx.spectator?.pipe(e.name, 'note', `Still not legal after ${o.retries} retr${o.retries === 1 ? 'y' : 'ies'}: the built-in player moves instead.`);
      return builtinMove();
    }
    r = await e.proc.request({ type: 'retry', id: msg.id, code: codeName, reason }, o.timeLimit);
  }
}

// ---------------------------------------------------------------------------------------------
// Results table

function summary(entrants: Entrant[], games: number): string {
  const rows = entrants.map((e) => {
    const s = e.stats;
    const avg = s.decisions ? (s.totalMs / s.decisions).toFixed(1) : '-';
    return [
      e.name,
      String(s.games),
      String(s.wins),
      s.games ? `${((100 * s.wins) / s.games).toFixed(1)}%` : '-',
      String(s.selfPicks),
      String(s.fedWins),
      (s.points >= 0 ? '+' : '') + s.points,
      s.games ? (s.points / s.games).toFixed(1) : '-',
      e.builtinLevel === null ? `${s.illegal}/${s.timeouts}/${s.crashes}` : 'builtin',
      e.builtinLevel === null ? String(s.takeovers) : '-',
      e.builtinLevel === null ? `${avg} / ${s.maxMs}` : '-',
    ];
  });
  rows.sort((a, b) => Number(b[6]) - Number(a[6]));
  const head = ['Bot', 'Games', 'Wins', 'Win %', 'Self-picks', 'Fed a win', 'Points', 'Pts/game', 'Illegal/Timeout/Crash', 'Takeovers', 'ms avg / max'];
  const all = [head, ...rows];
  const widths = head.map((_, i) => Math.max(...all.map((r) => r[i]!.length)));
  const line = (r: string[]) => r.map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join('  ');
  const won = entrants.reduce((n, e) => n + e.stats.wins, 0);
  return [
    `${games} games: ${won} won, ${games - won} with no winner (wall games or three dead hands)`,
    line(head),
    widths.map((w) => '-'.repeat(w)).join('  '),
    ...rows.map(line),
  ].join('\n');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : err);
  process.exit(1);
});
