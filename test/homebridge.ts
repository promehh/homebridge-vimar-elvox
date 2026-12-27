/** A real Homebridge with this plugin, in its own folder, for the tests that look at what Home gets. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

export const PIN = '031-45-154';
export const LOCK = '45';
export interface Char { iid: number; type: string; value?: unknown }
export interface Service { type: string; iid: number; primary?: boolean; linked?: number[]; characteristics: Char[] }
export interface Acc { aid: number; services: Service[] }

/** The pin is enough to read and write (-I): no pairing. */
export const call = async (port: number, path: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body ? 'PUT' : 'GET', headers: { Authorization: PIN, 'Content-Type': 'application/hap+json' }, body: body ? JSON.stringify(body) : undefined,
  });
  return r.status === 204 ? undefined : JSON.parse(await r.text());
};

export class Homebridge {
  out = '';
  private readonly child;
  private readonly exited: Promise<number | null>;

  constructor(dir: string, plugin: string, ca: string) {
    this.child = spawn(process.execPath, ['node_modules/homebridge/bin/homebridge.js', '-D', '-I', '-Q', '-U', dir, '-P', plugin], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: ca, NO_COLOR: '1', FORCE_COLOR: '0' },
    });
    this.child.stdout.on('data', (d) => (this.out += d));
    this.child.stderr.on('data', (d) => (this.out += d));
    this.exited = new Promise((ok) => this.child.on('exit', ok));
  }

  async until(what: string, f: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
    for (const end = Date.now() + ms; !(await f());) {
      assert.ok(Date.now() < end && this.child.exitCode === null, `${what}\n${this.out}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async stop(): Promise<void> {
    this.child.kill('SIGTERM');
    const code = await this.exited;
    assert.ok(code === 0 || code === 143, `exit ${code}`);
  }

  kill(): void {
    this.child.kill('SIGKILL');
  }
}
