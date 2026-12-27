/**
 * Two entrance panels, two doorbells in Home, one SIP line. Every step waits for an
 * event of the fake cloud or of the fake phone, never for a guessed time.
 * Run by panels.test.ts, which prepares the CA.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import * as hap from '@homebridge/hap-nodejs';
import { findFfmpeg, type FfmpegInfo } from '../dist/homekit/ffmpeg.js';
import { Snapshots } from '../dist/homekit/snapshot.js';
import { StreamingDelegate } from '../dist/homekit/streaming.js';
import { Plant, type PlantOptions } from '../dist/vimar/plant.js';
import { credentialsFromQr } from '../dist/vimar/qr.js';
import { Redactor, SafeLog } from '../dist/vimar/redact.js';
import { type CloudOptions, DOMAIN, FakeCloud, PASSWORD, USER, makeQr } from './cloud.ts';
import { Phone } from './phone.ts';

const EXT = '55001';
const INT = '55002';
const WIDTH: Record<string, number> = { [EXT]: 320, [INT]: 352 };
const TLS = { cert: process.env.TEST_CERT!, key: process.env.TEST_KEY! };
const lines: string[] = [];
const push = (l: string) => (m: string) => void lines.push(`${l} ${m}`);
const log = new SafeLog({ info: push('I'), warn: push('W'), error: push('E'), debug: push('D') }, new Redactor(), '', true);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, f: () => boolean, ms = 6000): Promise<void> {
  for (const end = Date.now() + ms; !f();) {
    assert.ok(Date.now() < end, `${what}\n${lines.slice(-40).join('\n')}`);
    await sleep(10);
  }
}
/** ffmpeg processes started by this one and still running. */
const encoders = () => execFileSync('ps', ['-o', 'args=', '--ppid', String(process.pid)], { encoding: 'utf8' })
  .split('\n').filter((l) => l.includes('ffmpeg-for-homebridge') && !l.includes('defunct')).length;

let ffmpeg: FfmpegInfo;
interface S {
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

async function setup(c: Partial<CloudOptions> = {}, p: Partial<PlantOptions> = {}, phoneGoneMs?: number): Promise<S> {
  const cloud = new FakeCloud({ tls: TLS, ...c });
  await cloud.start();
  const plant = new Plant({
    credentials: credentialsFromQr(makeQr()), deviceName: 'Homebridge', cameraTarget: '', doorTarget: '', doorCommand: '', statusTarget: '',
    openCurrent: false, answerOnView: false, importPhonebook: false, videoKbps: 2048, maxViewSeconds: 120, maxCallSeconds: 300,
    resumeView: true, graceMs: 700, resumeMinMs: 1000, storageDir: mkdtempSync(join(tmpdir(), 'elvox-s-')), ...p,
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

const shows = async (p: Phone, panel: string, what: string) => {
  p.nals.length = 0;
  // from a keyframe on, or nothing can be decoded
  await until(what, () => p.nals.some((n) => (n[0] & 0x1f) === 5) && p.nals.length > 15);
  p.nals.splice(0, p.nals.findIndex((n) => (n[0] & 0x1f) === 7));
  assert.equal(p.pictures().width, WIDTH[panel], `${what}: picture of the right panel`);
};
/** Nothing left: no call at the cloud or here, no ffmpeg, no session. */
const idle = async (s: S) => {
  await until('line free', () => !s.plant.sip.busy && s.cloud.open.size === 0);
  await until('no ffmpeg left', () => encoders() === 0);
  assert.equal(s.cloud.overlaps, 0, 'never two calls at once');
};

for (const [name, panel] of [['esterna', EXT], ['interna', INT]] as const) {
  test(`1-2. apertura della targa ${name} da linea libera`, async (t) => {
    const s = await setup();
    const p = new Phone(panel === EXT ? s.ext : s.int);
    await p.open();
    await until('first picture', () => p.firstAt > 0);
    t.diagnostic(`START -> primo RTP al telefono: ${Math.round(p.firstAt - p.startedAt)} ms`);
    assert.ok(p.firstAt - p.startedAt < 2000);
    await shows(p, panel, 'video');
    assert.deepEqual([s.cloud.dialed, s.killed], [[panel], []]);
    p.close();
    await idle(s);
  });
}

for (const [name, from, to] of [['esterna -> interna', EXT, INT], ['interna -> esterna', INT, EXT]] as const) {
  for (const late of [false, true]) {
    test(`3-4. cambio ${name} in chiamata, STOP ${late ? 'dopo' : 'prima'} del nuovo START`, async () => {
      const s = await setup({ byeDelay: 150 });
      const of = (x: string) => (x === EXT ? s.ext : s.int);
      const a = new Phone(of(from));
      await a.open();
      await shows(a, from, 'first panel');
      const b = new Phone(of(to));
      if (late) {
        await b.open();
        a.close();
      } else {
        a.close();
        await b.open();
      }
      await shows(b, to, 'second panel');
      assert.ok(!s.killed.includes(b.id), 'the new session is not killed by the end of the old call');
      assert.deepEqual(s.cloud.dialed, [from, to]);
      await sleep(900); // longer than the grace: nobody may hang up a watched call
      const live = b.live();
      await until('still live', live);
      b.close();
      await idle(s);
    });
  }
}

test('5. cambio durante la chiamata in uscita, prima del 200', async () => {
  const s = await setup({ hold: true });
  const a = new Phone(s.ext);
  await a.open();
  await until('external rings', () => s.cloud.ringingBack);
  const b = new Phone(s.int);
  await b.open();
  a.close();
  await until('internal called', () => s.cloud.dialed.length === 2 && s.cloud.ringingBack);
  assert.deepEqual(s.cloud.dialed, [EXT, INT]);
  assert.equal(s.cloud.log.filter((m) => m.method === 'CANCEL').length, 1);
  s.cloud.accept();
  await shows(b, INT, 'internal');
  assert.ok(!s.killed.includes(b.id));
  b.close();
  await idle(s);
});

test('5b. il 200 incrocia il CANCEL: la chiamata superata viene chiusa, non riusata', async () => {
  const s = await setup({ hold: true });
  const a = new Phone(s.ext);
  await a.open();
  await until('external rings', () => s.cloud.ringingBack);
  s.cloud.accept(); // on its way while the phone changes panel
  const b = new Phone(s.int);
  await b.open();
  a.close();
  await until('internal called', () => s.cloud.ringingBack && s.cloud.dialed.length === 2);
  s.cloud.accept();
  await shows(b, INT, 'internal');
  b.close();
  await idle(s);
});

test('6. cambio durante l’attesa dopo lo STOP, e ritorno alla stessa targa', async () => {
  const s = await setup();
  const a = new Phone(s.ext);
  await a.open();
  await shows(a, EXT, 'external');
  a.close();
  const again = new Phone(s.ext);
  await again.open(); // Home going full screen: same call
  await shows(again, EXT, 'external again');
  assert.deepEqual(s.cloud.dialed, [EXT]);
  again.close();
  const b = new Phone(s.int);
  await b.open();
  await shows(b, INT, 'internal');
  assert.deepEqual([s.cloud.dialed, s.killed], [[EXT, INT], []]);
  b.close();
  await idle(s);
});

test('7. la targa chiude mentre Casa guarda: stessa sessione, nuova chiamata', async () => {
  const s = await setup();
  const p = new Phone(s.int);
  await p.open();
  await shows(p, INT, 'video');
  await sleep(1100); // the shortest call that is worth calling again
  for (let n = 2; n <= 3; n++) {
    s.cloud.hangUp();
    await until('called again', () => s.cloud.dialed.length === n);
    await shows(p, INT, 'video again');
    await sleep(1100);
  }
  assert.deepEqual([s.killed, new Set(s.cloud.dialed)], [[], new Set([INT])]);
  p.close();
  await idle(s);
});

test('7b. ripresa spenta: la vista finisce e nessuno richiama', async () => {
  const s = await setup({}, { resumeView: false });
  const [p, q] = [new Phone(s.int), new Phone(s.int)];
  await p.open();
  await q.open();
  await shows(p, INT, 'video');
  s.cloud.hangUp();
  await until('both ended', () => [p, q].every((x) => s.killed.includes(x.id)));
  await sleep(900);
  assert.deepEqual(s.cloud.dialed, [INT]);
  p.release();
  q.release();
  await idle(s);
});

test('7c. la durata massima della vista vale anche con le riprese', async () => {
  const s = await setup({}, { maxViewSeconds: 4 });
  const p = new Phone(s.ext);
  await p.open();
  await shows(p, EXT, 'video');
  await sleep(Math.max(0, 1500 - (performance.now() - p.startedAt)));
  s.cloud.hangUp();
  await until('called again', () => s.cloud.dialed.length === 2);
  await until('ended', () => s.killed.includes(p.id));
  assert.ok(performance.now() - p.startedAt < 5000);
  p.release();
  await idle(s);
  assert.equal(s.cloud.dialed.length, 2);
});

test('7d. una targa che chiude subito non viene richiamata in continuazione', async () => {
  const s = await setup();
  const p = new Phone(s.ext);
  await p.open();
  await until('connected', () => !!s.plant.sip.currentCall);
  s.cloud.hangUp();
  await until('ended', () => s.killed.includes(p.id));
  p.release();
  await sleep(300);
  assert.deepEqual(s.cloud.dialed, [EXT]);
  await idle(s);
});

test('8. riapertura della stessa targa subito dopo la chiusura remota', async () => {
  const s = await setup({}, { resumeView: false });
  const p = new Phone(s.ext);
  await p.open();
  await shows(p, EXT, 'video');
  s.cloud.hangUp();
  await until('ended', () => s.killed.includes(p.id));
  p.release();
  const q = new Phone(s.ext);
  await q.open();
  await shows(q, EXT, 'video again');
  assert.ok(!s.killed.includes(q.id));
  q.close();
  await idle(s);
});

test('9. dieci cicli esterna -> interna -> esterna senza residui', async (t) => {
  const s = await setup({ byeDelay: 40 });
  let old: Phone | undefined;
  const wait: number[] = [];
  for (let i = 0; i < 20; i++) {
    const panel = i % 2 ? INT : EXT;
    const p = new Phone(panel === EXT ? s.ext : s.int);
    await p.open();
    if (i % 3) {
      old?.close();
      old = undefined;
    }
    await until(`picture ${i}`, () => p.firstAt > 0);
    wait.push(p.firstAt - p.startedAt);
    old?.close();
    assert.ok(!s.killed.includes(p.id), `session ${i} alive`);
    old = p;
  }
  t.diagnostic(`cambio targa -> primo RTP al telefono: max ${Math.round(Math.max(...wait))} ms`);
  old!.close();
  await idle(s);
  assert.equal(s.cloud.dialed.length, 20);
  assert.ok(s.plant.listenerCount('media') <= 4, 'no listener added by the sessions');
  assert.ok(Math.max(...wait) < 2500);
});

test('10. squillo durante una vista sull’altra targa: ha la precedenza', async () => {
  const s = await setup();
  const a = new Phone(s.ext);
  await a.open();
  await shows(a, EXT, 'external');
  const r = await s.cloud.press(INT);
  assert.deepEqual(s.rings, [INT]);
  await until('manual view ended', () => s.killed.includes(a.id));
  a.release();
  const b = new Phone(s.int);
  await b.open();
  await shows(b, INT, 'ring preview');
  // the other panel cannot take the line from a ring
  const c = new Phone(s.ext);
  await c.open();
  await until('refused', () => s.killed.includes(c.id));
  c.release();
  assert.ok(s.plant.ringing);
  assert.ok(!s.killed.includes(b.id));
  s.cloud.cancel(r.callId, r.branch);
  await s.cloud.waitFor('487', (m) => m.code === 487);
  s.cloud.endMedia(r.callId);
  b.release();
  await idle(s);
  assert.deepEqual(s.cloud.dialed, [EXT]);
});

test('10b. squillo dalla targa che si sta guardando: la vista resta e mostra l’anteprima', async () => {
  const s = await setup();
  const a = new Phone(s.int);
  await a.open();
  await shows(a, INT, 'view');
  const r = await s.cloud.press(INT);
  assert.deepEqual(s.rings, [INT]);
  await shows(a, INT, 'preview');
  assert.ok(!s.killed.includes(a.id));
  assert.ok(s.plant.ringing, 'looking does not answer');
  a.close();
  s.cloud.cancel(r.callId, r.branch);
  await s.cloud.waitFor('487', (m) => m.code === 487);
  s.cloud.endMedia(r.callId);
  await idle(s);
});

test('10c. squillo dall’altra targa mentre la chiamata è ancora in uscita', async () => {
  const s = await setup({ hold: true });
  const a = new Phone(s.ext);
  await a.open();
  await until('external rings', () => s.cloud.ringingBack);
  const r = await s.cloud.press(INT);
  assert.deepEqual(s.rings, [INT]);
  await until('manual view ended', () => s.killed.includes(a.id));
  a.release();
  await s.cloud.waitFor('CANCEL', (m) => m.method === 'CANCEL');
  await sleep(300);
  assert.ok(s.plant.ringing);
  s.cloud.cancel(r.callId, r.branch);
  await s.cloud.waitFor('487', (m) => m.code === 487);
  s.cloud.endMedia(r.callId);
  await idle(s);
});

test('11. STOP durante la chiamata in uscita e durante il riaggancio', async () => {
  const s = await setup({ hold: true, byeDelay: 400 });
  const a = new Phone(s.ext);
  await a.open();
  await until('rings', () => s.cloud.ringingBack);
  a.close();
  await s.cloud.waitFor('CANCEL after the grace', (m) => m.method === 'CANCEL');
  await idle(s);
  const b = new Phone(s.ext);
  await b.open();
  await until('rings', () => s.cloud.ringingBack);
  s.cloud.accept();
  await shows(b, EXT, 'video');
  const c = new Phone(s.int);
  await c.open(); // hangs up the external panel...
  b.close();
  await s.cloud.waitFor('BYE', (m) => m.method === 'BYE');
  c.close(); // ...and is gone before the BYE is answered
  await sleep(1200);
  assert.deepEqual(s.cloud.dialed.filter((x) => x === INT), [], 'nobody to call for');
  await idle(s);
});

test('12. il telefono sparisce senza STOP: watchdog RTCP', async () => {
  const s = await setup({}, {}, 1500);
  const a = new Phone(s.int);
  await a.open();
  await shows(a, INT, 'video');
  await sleep(1600);
  assert.ok(!s.killed.includes(a.id), 'RTCP keeps it alive');
  a.vanish();
  await until('given up', () => s.killed.includes(a.id), 8000);
  a.release();
  await idle(s);
});

test('13. istantanee separate per targa, mai una chiamata', async () => {
  const s = await setup();
  const jpeg = createRequire(import.meta.url)('jpeg-js') as typeof import('jpeg-js');
  const placeholder = readFileSync('assets/placeholder.jpg');
  assert.deepEqual([await s.snapExt.get(), await s.snapInt.get()], [placeholder, placeholder]);
  const a = new Phone(s.int);
  await a.open();
  await until('call', () => !!s.plant.sip.currentCall);
  assert.equal(jpeg.decode(await s.snapInt.get()).width, 352);
  assert.deepEqual(await s.snapExt.get(), placeholder);
  a.close();
  await idle(s);
  assert.equal(jpeg.decode(await s.snapInt.get()).width, 352, 'the last picture stays');
  assert.deepEqual([await s.snapExt.get(), s.cloud.dialed], [placeholder, [INT]]);
});

test('14. Parla trasforma la vista in conversazione, poi il cambio funziona', async () => {
  const s = await setup();
  const a = new Phone(s.ext);
  await a.open();
  await shows(a, EXT, 'video');
  await until('sound on the phone', () => a.audio.length > 20);
  a.talk(0);
  await until('voice at the panel', () => s.cloud.call!.heard.slice(-50).filter((p) => p.some((x) => (x & 0x7f) < 0x50)).length > 40);
  // a conversation is not dropped for a ring: busy, as before
  s.cloud.request('INVITE', { callId: 'altro', from: `<sip:${INT}@${DOMAIN}>;tag=o`, to: `<sip:${USER}@${DOMAIN}>` }, 'z9hG4bKo', 'v=0\r\n');
  await s.cloud.waitFor('486', (m) => m.code === 486);
  const b = new Phone(s.int);
  await b.open();
  a.close();
  await shows(b, INT, 'internal');
  assert.ok(!s.killed.includes(b.id));
  b.close();
  await idle(s);
});
