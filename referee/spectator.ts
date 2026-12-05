/**
 * The spectator side: records every move of every game (all hands face up) and every line on the bots'
 * pipes, serves the viewer, and lets the viewer pause the match and step through it.
 *
 *   GET  /                 the viewer page (viewer/index.html)
 *   GET  /api/events       live updates (server-sent events): hello, game, frame, pipe, control, end, match
 *   GET  /api/games/N      one game's moves and pipe log (finished games come gzipped from logs/<run>/replays/)
 *   POST /api/control      {"cmd": "pause" | "run" | "step" | "stepBot"}
 *
 * Finished games are written to <logDir>/replays/ so the viewer can browse them later:
 *   npx tsx referee/viewer.ts logs/<run>
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import type { PipeDir } from './botproc';

type Json = Record<string, unknown>;

export interface GameMeta {
  game: number;
  seed: string;
  seats: string[];
  status: 'live' | 'done';
  result?: Json;
  frames?: number;
}

export interface MatchInfo {
  bots: string[];
  totalGames: number;
  card: string;
  pace: number;
  live: boolean;
}

/** One line on a bot's pipes (or a note from the referee about that bot). */
export interface PipeEntry {
  k: number; // sequence number in the match
  f: number; // the move on screen when it happened (-1 = before the first move)
  bot: string;
  dir: PipeDir | 'note';
  text: string;
  t: number; // ms since the match started
}

/** What the referee is about to ask, shown while paused. */
export interface NextUp {
  phase: string;
  seats: number[];
  names: string[];
  program: boolean; // true if any of them is a program bot (not a built-in player)
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VIEWER = join(ROOT, 'viewer', 'index.html');
// Rokkitt and Atkinson Hyperlegible (SIL Open Font License), served locally so the viewer works offline.
const FONTS = join(ROOT, 'node_modules', '@fontsource');

export class Spectator {
  private games: GameMeta[] = [];
  private liveFrames: Json[] = [];
  private livePipes: PipeEntry[] = [];
  private pendingPipes: PipeEntry[] = []; // between games: kept for the next game
  private liveGame: number | null = null;
  private seq = 0;
  private t0 = Date.now();
  private clients = new Set<ServerResponse>();
  private server: Server | null = null;
  private finished: Json | null = null;

  // pause / step
  private mode: 'run' | 'paused' = 'run';
  private credit: 'none' | 'one' | 'bot' = 'none';
  private release: (() => void) | null = null;
  private waitingFor: NextUp | null = null;
  /** Called the first time the match waits for the viewer (so the terminal can say so). */
  onFirstWait: (() => void) | null = null;

  constructor(
    private match: MatchInfo,
    private replayDir: string,
    startPaused = false,
  ) {
    mkdirSync(replayDir, { recursive: true });
    if (startPaused) this.mode = 'paused';
  }

  /** Load an earlier run's replays (viewer-only mode, nothing live). */
  static fromReplays(replayDir: string): Spectator {
    const index = JSON.parse(readFileSync(join(replayDir, 'index.json'), 'utf8')) as { match: MatchInfo; games: GameMeta[]; finished?: Json };
    const s = new Spectator({ ...index.match, live: false, pace: 0 }, replayDir);
    s.games = index.games;
    s.finished = index.finished ?? null;
    return s;
  }

  get running(): boolean {
    return this.mode === 'run';
  }

  // --- recording ------------------------------------------------------------------------------

  startGame(game: number, seed: string, seats: string[]): void {
    this.liveFrames = [];
    this.liveGame = game;
    this.livePipes = this.pendingPipes;
    this.pendingPipes = [];
    const meta: GameMeta = { game, seed, seats, status: 'live' };
    this.games.push(meta);
    this.broadcast('game', meta);
  }

  frame(game: number, frame: Json): void {
    const f = { i: this.liveFrames.length, ...frame };
    this.liveFrames.push(f);
    this.broadcast('frame', { game, frame: f });
  }

  /** A line on a bot's pipe, or a referee note about that bot. */
  pipe(bot: string, dir: PipeDir | 'note', text: string): void {
    const entry: PipeEntry = { k: this.seq++, f: this.liveGame === null ? -1 : this.liveFrames.length - 1, bot, dir, text, t: Date.now() - this.t0 };
    if (this.liveGame === null) this.pendingPipes.push(entry);
    else this.livePipes.push(entry);
    this.broadcast('pipe', { game: this.liveGame, entry });
  }

  endGame(game: number, result: Json): void {
    const meta = this.games.find((g) => g.game === game)!;
    meta.status = 'done';
    meta.result = result;
    meta.frames = this.liveFrames.length;
    const file = join(this.replayDir, `game-${String(game).padStart(4, '0')}.json.gz`);
    writeFileSync(file, gzipSync(JSON.stringify({ ...meta, frameList: this.liveFrames, pipes: this.livePipes })));
    this.liveFrames = [];
    this.livePipes = [];
    this.liveGame = null;
    this.writeIndex();
    this.broadcast('end', { game, result });
  }

  endMatch(standings: Json): void {
    this.finished = standings;
    this.mode = 'run';
    this.writeIndex();
    this.broadcast('match', standings);
    this.broadcastControl();
  }

  private writeIndex(): void {
    writeFileSync(join(this.replayDir, 'index.json'), JSON.stringify({ match: this.match, games: this.games, finished: this.finished }));
  }

  // --- pause / step ---------------------------------------------------------------------------

  /** The referee calls this before every decision round. Returns at once while running. */
  async gate(next: NextUp): Promise<void> {
    for (;;) {
      if (this.mode === 'run') return;
      if (this.credit === 'one') {
        this.credit = 'none';
        return;
      }
      if (this.credit === 'bot') {
        if (next.program) this.credit = 'none';
        return;
      }
      this.waitingFor = next;
      this.broadcastControl();
      if (this.onFirstWait) {
        this.onFirstWait();
        this.onFirstWait = null;
      }
      await new Promise<void>((r) => (this.release = r));
      this.release = null;
      this.waitingFor = null;
    }
  }

  control(cmd: string): boolean {
    if (!this.match.live || this.finished) return false;
    if (cmd === 'pause') {
      this.mode = 'paused';
      this.credit = 'none';
    } else if (cmd === 'run') {
      this.mode = 'run';
    } else if (cmd === 'step') {
      this.mode = 'paused';
      this.credit = 'one';
    } else if (cmd === 'stepBot') {
      this.mode = 'paused';
      this.credit = 'bot';
    } else return false;
    if (this.release) {
      this.waitingFor = null; // the referee is moving again
      this.release();
    }
    this.broadcastControl();
    return true;
  }

  private controlState(): Json {
    return { mode: this.mode, waiting: this.waitingFor };
  }

  private broadcastControl(): void {
    this.broadcast('control', this.controlState());
  }

  // --- serving --------------------------------------------------------------------------------

  private broadcast(event: string, data: unknown): void {
    if (this.clients.size === 0) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.clients) res.write(msg);
  }

  private hello(): Json {
    const live = this.games.find((g) => g.status === 'live');
    return {
      match: this.match,
      games: this.games,
      live: live ? { game: live.game, frames: this.liveFrames, pipes: this.livePipes } : null,
      pendingPipes: this.pendingPipes,
      finished: this.finished,
      control: this.controlState(),
    };
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(readFileSync(VIEWER));
      return;
    }
    const font = /^\/fonts\/((rokkitt|atkinson-hyperlegible)-latin-\d00-normal\.woff2)$/.exec(url.pathname);
    if (font) {
      const file = join(FONTS, font[2]!, 'files', font[1]!);
      if (existsSync(file)) {
        res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'max-age=86400' });
        res.end(readFileSync(file));
        return;
      }
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify(this.hello())}\n\n`);
      this.clients.add(res);
      req.on('close', () => this.clients.delete(res));
      return;
    }
    if (url.pathname === '/api/control' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        let cmd = '';
        try {
          cmd = String((JSON.parse(body) as Json).cmd ?? '');
        } catch {
          // fall through
        }
        const ok = this.control(cmd);
        res.writeHead(ok ? 204 : 409, { 'Content-Type': 'text/plain' });
        res.end(ok ? '' : 'The match is not running, or the command is unknown.');
      });
      return;
    }
    const m = /^\/api\/games\/(\d+)$/.exec(url.pathname);
    if (m) {
      const n = Number(m[1]);
      const meta = this.games.find((g) => g.game === n);
      if (meta?.status === 'live') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ...meta, frameList: this.liveFrames, pipes: this.livePipes }));
        return;
      }
      const file = join(this.replayDir, `game-${String(n).padStart(4, '0')}.json.gz`);
      if (meta && existsSync(file)) {
        // Stored gzipped; the browser unpacks it.
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' });
        res.end(readFileSync(file));
        return;
      }
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }

  /** Start the web server; resolves with its address. Tries the next ports if one is taken. */
  listen(port: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const tryPort = (p: number, triesLeft: number) => {
        const server = createServer((req, res) => this.handle(req, res));
        server.once('error', (err: NodeJS.ErrnoException) => {
          if (err.code === 'EADDRINUSE' && triesLeft > 0) tryPort(p + 1, triesLeft - 1);
          else reject(err);
        });
        server.listen(p, () => {
          this.server = server;
          resolve(`http://localhost:${p}/`);
        });
      };
      tryPort(port, 10);
    });
  }

  close(): void {
    for (const res of this.clients) res.end();
    this.server?.close();
  }
}

/** Open a URL in the default browser (best effort, never throws). */
export function openBrowser(url: string): void {
  try {
    const [cmd, args] =
      process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    // windowsVerbatimArguments: cmd.exe gets exactly `cmd /c start "" <url>` (the "" is start's window title).
    const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true, windowsHide: true, windowsVerbatimArguments: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // no browser available: the URL is printed anyway
  }
}
