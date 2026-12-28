/** Two entrance panels, two doorbells in Home, one SIP line: what the test files share. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before } from 'node:test';
import * as hap from '@homebridge/hap-nodejs';
import { findFfmpeg, type FfmpegInfo } from '../dist/homekit/ffmpeg.js';
import { Snapshots } from '../dist/homekit/snapshot.js';
import { StreamingDelegate } from '../dist/homekit/streaming.js';
import { Plant, type PlantOptions } from '../dist/vimar/plant.js';
import { credentialsFromQr } from '../dist/vimar/qr.js';
import { Redactor, SafeLog } from '../dist/vimar/redact.js';
import { type CloudOptions, DOMAIN, FakeCloud, PASSWORD, USER, makeQr } from './cloud.ts';
import { Phone } from './phone.ts';

export const EXT = '55001';
export const INT = '55002';
const WIDTH: Record<string, number> = { [EXT]: 320, [INT]: 352 };
const TLS = { cert: process.env.TEST_CERT!, key: process.env.TEST_KEY! };
export const lines: string[] = [];
const push = (l: string) => (m: string) => void lines.push(`${l} ${m}`);
const log = new SafeLog({ info: push('I'), warn: push('W'), error: push('E'), debug: push('D') }, new Redactor(), '', true);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(what: string, f: () => boolean, ms = 6000): Promise<void> {
  for (const end = Date.now() + ms; !f();) {
    assert.ok(Date.now() < end, `${what}\n${lines.slice(-40).join('\n')}`);
    await sleep(10);
  }
}
/** ffmpeg processes started by this one and still running. */
const encoders = () => execFileSync('ps', ['-o', 'args=', '--ppid', String(process.pid)], { encoding: 'utf8' })
  .split('\n').filter((l) => l.includes('ffmpeg-for-homebridge') && !l.includes('defunct')).length;

let ffmpeg: FfmpegInfo;
export interface S {
  cloud: FakeCloud;
  plant: Plant;
  ext: StreamingDelegate;
  int: StreamingDelegate;
  snapExt: Snapshots;
  snapInt: Snapshots;
  /** Sessions the plugin ended by itself. */
  killed: string[];
  rings: string[];
}
let current: S | undefined;

before(async () => {
  ffmpeg = (await findFfmpeg('', log))!;
  Phone.ffmpeg = ffmpeg.path;
});
afterEach(async () => {
  Phone.all.forEach((p) => p.stopTalking());
  Phone.all.clear();
  current?.ext.stop();
  current?.int.stop();
  await current?.plant.stop();
  await current?.cloud.stop();
  current = undefined;
});
after(() => {
  const all = lines.join('\n');
  for (const s of [PASSWORD, USER, DOMAIN, 'inline:', 'response="']) {
    assert.ok(!all.includes(s), `credential in the logs: ${s}`);
  }
  assert.ok(!/ffmpeg \S+ terminato/.test(all), all);
});

export async function setup(c: Partial<CloudOptions> = {}, p: Partial<PlantOptions> = {}, phoneGoneMs?: number): Promise<S> {
  const cloud = new FakeCloud({ tls: TLS, ...c });
  await cloud.start();
  const plant = new Plant({
    credentials: credentialsFromQr(makeQr()), deviceName: 'Homebridge', cameraTarget: '', doorTarget: '', doorCommand: '', statusTarget: '',
    openCurrent: false, answerOnView: false, importPhonebook: false, videoDoorbellBeta: true, videoKbps: 2048, maxViewSeconds: 120, maxCallSeconds: 300,
    resumeView: true, graceMs: 700, resumeMinMs: 1000, cooldownMs: 300, storageDir: mkdtempSync(join(tmpdir(), 'elvox-s-')), ...p,
  }, log);
  (plant as any).store.state.phonebook = {
    version: '1', actuators: [], camera: '', door: EXT,
    panels: [{ gid: EXT, name: 'Targa Esterna', type: 'PE_EXT' }, { gid: INT, name: 'Targa Interna', type: 'PE' }],
  };
  const killed: string[] = [];
  const make = (panel: string) => {
    const snapshots = new Snapshots(ffmpeg, log);
    plant.on('media', (m, of) => {
      if (of === panel || (!panel && of === EXT)) {
        snapshots.attach(m);
      }
    });
    const d = new StreamingDelegate({ hap } as never, plant, ffmpeg, snapshots, log, panel, phoneGoneMs);
    d.controller = {
      forceStopStreamingSession: (id: string) => {
        killed.push(id);
        d.handleStreamRequest({ sessionID: id, type: 'stop' } as never, () => undefined); // as hap-nodejs does
      },
    } as never;
    return { d, snapshots };
  };
  const [e, i] = [make(''), make(INT)];
  const rings: string[] = [];
  plant.on('ring', (caller) => rings.push(caller));
  plant.start();
  await until('registered', () => plant.sip.registered);
  current = { cloud, plant, ext: e.d, int: i.d, snapExt: e.snapshots, snapInt: i.snapshots, killed, rings };
  return current;
}

export const shows = async (p: Phone, panel: string, what: string) => {
  p.nals.length = 0;
  // from a keyframe on, or nothing can be decoded
  await until(what, () => p.nals.some((n) => (n[0] & 0x1f) === 5) && p.nals.length > 15);
  p.nals.splice(0, p.nals.findIndex((n) => (n[0] & 0x1f) === 7));
  assert.equal(p.pictures().width, WIDTH[panel], `${what}: picture of the right panel`);
};
/** Nothing left: no call at the cloud or here, no ffmpeg, no session. */
export const idle = async (s: S) => {
  await until('line free', () => !s.plant.sip.busy && s.cloud.open.size === 0);
  await until('no ffmpeg left', () => encoders() === 0);
  assert.equal(s.cloud.overlaps, 0, 'never two calls at once');
};
