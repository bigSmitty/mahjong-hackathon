/**
 * The spectator side: records every move of every game (all hands face up) and serves the viewer.
 *
 *   GET /                  the viewer page (viewer/index.html)
 *   GET /api/events        live updates (server-sent events): hello, game, frame, end, match
 *   GET /api/games/N       one game's frames (finished games come gzipped from logs/<run>/replays/)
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

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VIEWER = join(ROOT, 'viewer', 'index.html');
// Rokkitt and Atkinson Hyperlegible (SIL Open Font License), served locally so the viewer works offline.
const FONTS = join(ROOT, 'node_modules', '@fontsource');

export class Spectator {
  private games: GameMeta[] = [];
  private liveFrames: Json[] = [];
  private clients = new Set<ServerResponse>();
  private server: Server | null = null;
  private finished: Json | null = null;

  constructor(
    private match: MatchInfo,
    private replayDir: string,
  ) {
    mkdirSync(replayDir, { recursive: true });
  }

  /** Load an earlier run's replays (viewer-only mode, nothing live). */
  static fromReplays(replayDir: string): Spectator {
    const index = JSON.parse(readFileSync(join(replayDir, 'index.json'), 'utf8')) as { match: MatchInfo; games: GameMeta[]; finished?: Json };
    const s = new Spectator({ ...index.match, live: false, pace: 0 }, replayDir);
    s.games = index.games;
    s.finished = index.finished ?? null;
    return s;
  }

  // --- recording ------------------------------------------------------------------------------

  startGame(game: number, seed: string, seats: string[]): void {
    this.liveFrames = [];
    const meta: GameMeta = { game, seed, seats, status: 'live' };
    this.games.push(meta);
    this.broadcast('game', meta);
  }

  frame(game: number, frame: Json): void {
    const f = { i: this.liveFrames.length, ...frame };
    this.liveFrames.push(f);
    this.broadcast('frame', { game, frame: f });
  }

  endGame(game: number, result: Json): void {
    const meta = this.games.find((g) => g.game === game)!;
    meta.status = 'done';
    meta.result = result;
    meta.frames = this.liveFrames.length;
    const file = join(this.replayDir, `game-${String(game).padStart(4, '0')}.json.gz`);
    writeFileSync(file, gzipSync(JSON.stringify({ ...meta, frameList: this.liveFrames })));
    this.liveFrames = [];
    this.writeIndex();
    this.broadcast('end', { game, result });
  }

  endMatch(standings: Json): void {
    this.finished = standings;
    this.writeIndex();
    this.broadcast('match', standings);
  }

  private writeIndex(): void {
    writeFileSync(join(this.replayDir, 'index.json'), JSON.stringify({ match: this.match, games: this.games, finished: this.finished }));
  }

  // --- serving --------------------------------------------------------------------------------

  private broadcast(event: string, data: unknown): void {
    if (this.clients.size === 0) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.clients) res.write(msg);
  }

  private hello(): Json {
    const live = this.games.find((g) => g.status === 'live');
    return { match: this.match, games: this.games, live: live ? { game: live.game, frames: this.liveFrames } : null, finished: this.finished };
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
    const m = /^\/api\/games\/(\d+)$/.exec(url.pathname);
    if (m) {
      const n = Number(m[1]);
      const meta = this.games.find((g) => g.game === n);
      if (meta?.status === 'live') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ...meta, frameList: this.liveFrames }));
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
