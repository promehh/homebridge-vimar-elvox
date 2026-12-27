/** Finding and running ffmpeg. */
import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import type { SafeLog } from '../vimar/redact.js';

export interface FfmpegInfo {
  path: string;
  /** Has the AAC-ELD codec (libfdk_aac) HomeKit audio needs. */
  audio: boolean;
}

const run = (path: string, args: string[]): Promise<string> => new Promise((resolve, reject) => {
  execFile(path, args, { timeout: 15_000, maxBuffer: 4 << 20 }, (e, out) => (e ? reject(e) : resolve(out)));
});

export async function findFfmpeg(configured: string, log: SafeLog): Promise<FfmpegInfo | undefined> {
  let bundled: string | undefined;
  try {
    bundled = createRequire(import.meta.url)('ffmpeg-for-homebridge') as string | undefined;
  } catch {
    // its binary is not available on this machine
  }
  for (const path of [configured, bundled, 'ffmpeg']) {
    if (!path) {
      continue;
    }
    try {
      const encoders = await run(path, ['-hide_banner', '-encoders']);
      if (!/\blibx264\b/.test(encoders)) {
        log.warn(`${path}: manca libx264, lo salto`);
        continue;
      }
      const audio = /\blibfdk_aac\b/.test(encoders);
      if (!audio) {
        log.warn(`${path}: manca libfdk_aac, in Casa ci sarà il video senza audio`);
      }
      return { path, audio };
    } catch {
      log.debug(`${path}: non utilizzabile`);
    }
  }
  return undefined;
}

export class FfmpegProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private stopped = false;
  private tail = '';

  constructor(path: string, args: string[], private readonly label: string, private readonly log: SafeLog, onExit?: () => void,
    /** Last words that are no trouble. */ expected?: RegExp) {
    // The arguments hold the SRTP keys of the phone: never logged.
    this.child = spawn(path, ['-hide_banner', '-loglevel', 'error', ...args], { env: { PATH: process.env.PATH ?? '' } });
    this.child.stderr.on('data', (d: Buffer) => {
      this.tail = (this.tail + d.toString()).slice(-1000);
    });
    this.child.stdin.on('error', () => undefined);
    this.child.on('error', (e) => log.error(`ffmpeg ${label}: ${e.message}`));
    this.child.on('close', (code) => {
      if (!this.stopped) {
        if (expected?.test(this.tail)) {
          log.debug(`ffmpeg ${label}: nessun dato, riavvio`);
        } else {
          log.warn(`ffmpeg ${label} terminato (${code}): ${this.tail.trim().split('\n').slice(-3).join(' | ')}`);
        }
        onExit?.();
      }
    });
  }

  onData(f: (d: Buffer) => void): void {
    this.child.stdout.on('data', f);
  }

  write(d: Buffer): void {
    // A stuck ffmpeg must not fill the memory.
    if (!this.stopped && this.child.stdin.writable && this.child.stdin.writableLength < 4_000_000) {
      this.child.stdin.write(d);
    }
  }

  end(d: string): void {
    this.child.stdin.end(d);
  }

  stop(): void {
    if (!this.stopped) {
      this.stopped = true;
      this.child.stdin.destroy();
      this.child.kill('SIGTERM');
      const t = setTimeout(() => this.child.kill('SIGKILL'), 2000);
      this.child.once('close', () => clearTimeout(t));
      this.log.debug(`ffmpeg ${this.label} fermato`);
    }
  }
}

/**
 * Input options for the panel's H.264, live and with no probing delay. No
 * `nobuffer` here: with it ffmpeg throws the first keyframe away, 3 s of picture.
 */
export const H264_INPUT = [
  '-fpsprobesize', '0', '-flags', 'low_delay', '-probesize', '32', '-analyzeduration', '0',
  '-use_wallclock_as_timestamps', '1', '-threads', '1', '-f', 'h264', '-i', 'pipe:0',
];
