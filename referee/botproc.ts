/**
 * One bot program, launched once per match and kept running. Messages go in on its stdin and replies come
 * back on its stdout, one JSON object per line. Its stderr goes to a log file.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createWriteStream, type WriteStream } from 'node:fs';
import { join } from 'node:path';
import type { Launch } from './command';

export type Reply =
  | { ok: true; reply: Record<string, unknown>; ms: number }
  | { ok: false; reason: 'timeout' | 'crash' | 'badId'; detail: string; ms: number };

/** Every line on the bot's pipes, for the viewer: to the bot, from it (JSON), non-JSON stdout, stderr. */
export type PipeDir = 'to' | 'from' | 'noise' | 'stderr';
export type PipeTap = (dir: PipeDir, line: string) => void;

const isJsonObject = (line: string) => {
  try {
    const v = JSON.parse(line);
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  } catch {
    return false;
  }
};

export class BotProcess {
  private child: ChildProcess;
  private lines: string[] = [];
  private wake: (() => void) | null = null;
  private stderrLog: WriteStream;
  private inLog: WriteStream | null = null;
  private outLog: WriteStream | null = null;
  private closed: Promise<void>;
  exited = false;
  exitInfo = '';
  /** Lines on stdout that weren't JSON objects (stray debug prints). */
  noise = 0;
  noiseSamples: string[] = [];

  constructor(readonly name: string, launch: Launch, logDir: string, transcripts: boolean, private tap: PipeTap = () => {}) {
    const safe = name.replace(/[^\w.-]+/g, '_');
    // Append, so a bot restarted after a crash keeps one log.
    this.stderrLog = createWriteStream(join(logDir, `${safe}.stderr.log`), { flags: 'a' });
    if (transcripts) {
      // in.jsonl is exactly what the bot read: replay it with  ./yourbot < logs/<run>/<name>.in.jsonl
      this.inLog = createWriteStream(join(logDir, `${safe}.in.jsonl`), { flags: 'a' });
      this.outLog = createWriteStream(join(logDir, `${safe}.out.jsonl`), { flags: 'a' });
    }
    this.child = launch.shell
      ? spawn(launch.file, { shell: true, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      : spawn(launch.file, launch.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child.stderr!.pipe(this.stderrLog, { end: false });
    createInterface({ input: this.child.stderr! }).on('line', (line) => this.tap('stderr', line));
    this.child.stdin!.on('error', () => {}); // writing to a bot that died: handled through 'close'
    createInterface({ input: this.child.stdout! }).on('line', (line) => {
      this.tap(isJsonObject(line) ? 'from' : 'noise', line);
      this.lines.push(line);
      this.wake?.();
    });
    // 'close' (not 'exit') fires after the bot's output has been fully read, so no last reply is lost.
    this.closed = new Promise((resolve) => {
      this.child.on('close', (code, signal) => {
        this.exited = true;
        this.exitInfo = signal ? `killed by ${signal}` : `exited with code ${code}`;
        this.wake?.();
        resolve();
      });
    });
    this.child.on('error', (err) => {
      this.exited = true;
      this.exitInfo = `could not start: ${err.message}`;
      this.wake?.();
    });
  }

  private waitForLine(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
    });
  }

  /** Send one message and wait for the reply carrying the same id. */
  async request(msg: { id: number } & Record<string, unknown>, timeoutMs: number): Promise<Reply> {
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    if (this.exited) return { ok: false, reason: 'crash', detail: this.exitInfo, ms: 0 };
    const line = JSON.stringify(msg) + '\n';
    this.inLog?.write(line);
    this.tap('to', line.slice(0, -1));
    this.child.stdin!.write(line);
    for (;;) {
      while (this.lines.length > 0) {
        const raw = this.lines.shift()!;
        this.outLog?.write(raw + '\n');
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = undefined;
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          this.noise++;
          if (this.noiseSamples.length < 3) this.noiseSamples.push(raw.slice(0, 120));
          continue;
        }
        const reply = parsed as Record<string, unknown>;
        if (reply.id === msg.id) return { ok: true, reply, ms: elapsed() };
        if (typeof reply.id === 'number' && reply.id < msg.id) continue; // a late answer to an earlier, timed-out message
        return { ok: false, reason: 'badId', detail: `expected "id":${msg.id}, got ${JSON.stringify(reply.id)}`, ms: elapsed() };
      }
      if (this.exited) return { ok: false, reason: 'crash', detail: this.exitInfo, ms: elapsed() };
      const left = timeoutMs - (performance.now() - start);
      if (left <= 0) return { ok: false, reason: 'timeout', detail: `no reply within ${timeoutMs} ms`, ms: elapsed() };
      await this.waitForLine(left);
    }
  }

  /** End of match: close stdin (the bot sees end-of-file), give it a moment to exit, then make sure it's gone. */
  async close(): Promise<void> {
    this.child.stdin!.end();
    const within = (ms: number) => Promise.race([this.closed, new Promise<void>((r) => setTimeout(r, ms))]);
    await within(2000);
    if (!this.exited) {
      this.child.kill('SIGKILL');
      await within(1000);
    }
    await Promise.all(
      [this.stderrLog, this.inLog, this.outLog].map((s) => (s ? new Promise<void>((r) => s.end(() => r())) : Promise.resolve())),
    );
  }
}
