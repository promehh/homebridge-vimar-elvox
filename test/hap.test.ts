/**
 * A real Homebridge and a plant with two panels and four actuators: what Home reads
 * with the doorbells off (as by default) and on, and what the plant gets.
 *   PLUGIN=folder: tries another build
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Store } from '../dist/vimar/store.js';
import { DOMAIN, FakeCloud, PASSWORD, USER, makeCa, makeQr } from './cloud.ts';
import { type Acc, Homebridge, LOCK, PIN, call } from './homebridge.ts';

const [DOORBELL, CAMERA, SPEAKER, MICROPHONE, INFO, SWITCH] = ['121', '110', '113', '112', '3E', '49'];
const PORT = 51998;
const EXT = '55001';
const INT = '55002';
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

const text = (a: Acc, type: string) => a.services.find((s) => s.type === INFO)!.characteristics.find((c) => c.type === type)?.value;
const name = (a: Acc) => text(a, '23');
const shape = (list: Acc[]) => list.map((a) => [a.aid, name(a), a.services.map((s) => [s.type, s.iid, s.characteristics.map((c) => [c.type, c.iid])])]);

const ACTUATORS = ['Cancello Carraio', 'Cancello Pedonale', 'Luci Scale', 'Porta Scale'];

class Home {
  readonly tls = makeCa();
  readonly cloud = new FakeCloud({ tls: this.tls });
  readonly dir = mkdtempSync(join(tmpdir(), 'elvox-hap-'));
  /** Runs instead of ffmpeg and leaves a line each time. */
  readonly ffmpegLog = join(this.dir, 'ffmpeg-usato');
  hb?: Homebridge;

  constructor() {
    const store = new Store(join(this.dir, 'vimar-elvox'), `${USER}@${DOMAIN}`, quiet as never);
    store.state.phonebook = {
      version: '1', camera: EXT, door: EXT,
      panels: [{ gid: EXT, name: 'Targa Esterna', type: 'PE_EXT' }, { gid: INT, name: 'Targa Interna', type: 'PE' }],
      actuators: [
        { name: 'Cancello Pedonale', command: 'OPEN_2F', target: EXT, kind: 'lock' },
        { name: 'Cancello Carraio', command: 'ACT_2', target: '55003', kind: 'lock' },
        { name: 'Porta Scale', command: 'OPEN_2F', target: INT, kind: 'lock' },
        { name: 'Luci Scale', command: 'LIGHT_1', target: EXT, kind: 'switch' },
      ],
    };
    store.save();
  }

  /** The accessories of the bridge, with these options of the plant. */
  async start(options: Record<string, unknown>, platform: Record<string, unknown> = {}): Promise<Acc[]> {
    writeFileSync(join(this.dir, 'config.json'), JSON.stringify({
      bridge: { name: 'Prova', username: '0E:21:3C:44:55:67', port: PORT, pin: PIN, advertiser: 'ciao' },
      platforms: [{
        platform: 'VimarElvox', name: 'Vimar', debug: true, ...platform,
        plants: [{ name: 'Targa Esterna', doorName: 'Cancello Pedonale', pairingQr: makeQr(), bridged: true, ...options }],
      }],
    }));
    const hb = this.hb = new Homebridge(this.dir, resolve(process.env.PLUGIN ?? '.'), this.tls.ca);
    await hb.until('registered', () => hb.out.includes('registrato sul cloud Vimar'));
    return ((await call(PORT, '/accessories')).accessories as Acc[]).filter((a) => a.aid !== 1);
  }

  spyFfmpeg(): string {
    const file = join(this.dir, 'ffmpeg-spia');
    writeFileSync(file, `#!/bin/sh\necho uso >> '${this.ffmpegLog}'\nexit 1\n`, { mode: 0o755 });
    return file;
  }

  async close(): Promise<void> {
    this.hb?.kill();
    await this.cloud.stop();
    rmSync(this.dir, { recursive: true, force: true });
    rmSync(this.tls.dir, { recursive: true, force: true });
  }
}

/** Turns on an accessory of its own (lock or switch). */
const use = (a: Acc) => {
  const [service, char, value] = a.services.some((s) => s.type === LOCK) ? [LOCK, '1E', 0] : [SWITCH, '25', 1];
  const { iid } = a.services.find((s) => s.type === service)!.characteristics.find((c) => c.type === char)!;
  return call(PORT, '/characteristics', { characteristics: [{ aid: a.aid, iid, value }] });
};

test('by default only the actuators: doorbells of the cache go, a ring is left to the Tab, commands work during it', async () => {
  const home = new Home();
  const { cloud } = home;
  await cloud.start();
  try {
    const before = await home.start({ videoDoorbellBeta: true });
    assert.deepEqual(before.map(name).sort(), [...ACTUATORS, 'Targa Esterna', 'Targa Interna']);
    await home.hb!.stop();

    // The options of the video stay in the configuration: they do nothing.
    const list = await home.start({ answerOnView: true, resumeView: true, videoKbps: 2048, lock: true, openCurrent: true }, { ffmpegPath: home.spyFfmpeg() });
    const hb = home.hb!;
    assert.deepEqual(list.map(name).sort(), ACTUATORS);
    assert.deepEqual(list.flatMap((a) => a.services).filter((s) => [DOORBELL, CAMERA, SPEAKER, MICROPHONE].includes(s.type)), []);
    const kept = before.filter((a) => ACTUATORS.includes(name(a) as string));
    assert.deepEqual(shape(list), shape(kept), 'the same actuators: rooms, names and automations stay');
    const by = (n: string) => list.find((a) => name(a) === n)!;
    const sent = (body: string, target: string) => cloud.log.filter((m) => m.method === 'MESSAGE' && m.body === body && m.first.includes(target)
      && !!m.get('proxy-authorization')).length;

    for (const panel of [EXT, INT]) {
      const from = cloud.log.length;
      const ring = await cloud.ring(panel);
      for (const branch of [ring.branch, ring.fork]) {
        await cloud.waitFor('the refusal of our branch', (m) => m.code === 486 && m.branch === branch, 6000, from);
      }
      const gate = sent('ACT_2', '55003');
      await use(by('Cancello Carraio'));
      assert.equal(sent('ACT_2', '55003'), gate + 1, 'during the ring, once');
      assert.ok(cloud.tabRings.has(ring.callId), 'the Tab and the View app still ring');
      cloud.cancel(ring.callId, ring.branch);
      const door = sent('OPEN_2F', panel);
      await use(by(panel === EXT ? 'Cancello Pedonale' : 'Porta Scale'));
      assert.equal(sent('OPEN_2F', panel), door + 1, 'right after the ring, once');
      const ours = cloud.log.slice(from).filter((m) => m.cseqMethod === 'INVITE' || m.method === 'INVITE');
      assert.deepEqual(ours.map((m) => [m.code, m.body]), [[486, ''], [486, '']], 'nothing else about the call, no media');
      cloud.endMedia();
    }
    await use(by('Luci Scale'));
    assert.equal(sent('LIGHT_1', EXT), 1);
    await new Promise((r) => setTimeout(r, 500));
    await hb.stop();
    assert.equal(hb.out.match(/modalità solo attuatori/g)?.length, 1);
    assert.match(hb.out, /tolti da Casa 2 campanelli/);
    assert.ok(!/ffmpeg|anteprima|squillo segnalato|istantanea|media collegato|risposto/i.test(hb.out), hb.out);
    assert.ok(!existsSync(home.ffmpegLog), 'ffmpeg never looked for');
    for (const secret of [PASSWORD, USER, DOMAIN, 'inline:']) {
      assert.ok(!hb.out.includes(secret), 'credential in the log');
    }

    const back = await home.start({ videoDoorbellBeta: true });
    assert.deepEqual(back.map(name).sort(), [...ACTUATORS, 'Targa Esterna', 'Targa Interna'], 'turned on again: the doorbells are back');
    assert.deepEqual(shape(back.filter((a) => ACTUATORS.includes(name(a) as string))), shape(kept));
    await home.hb!.stop();
  } finally {
    await home.close();
  }
});

test('doorbells on: each declares its own lock, also when it comes from a cache without the link', async () => {
  const home = new Home();
  const { cloud } = home;
  await cloud.start();
  const start = () => home.start({ videoDoorbellBeta: true });
  try {
    const check = (list: Acc[]) => {
      assert.deepEqual(list.map(name).sort(), [...ACTUATORS, 'Targa Esterna', 'Targa Interna']);
      for (const [bell, door] of [['Targa Esterna', 'Cancello Pedonale'], ['Targa Interna', 'Porta Scale']]) {
        const a = list.find((x) => name(x) === bell)!;
        const of = (type: string) => a.services.filter((s) => s.type === type);
        assert.deepEqual([DOORBELL, CAMERA, SPEAKER, MICROPHONE, LOCK].map((t) => of(t).length), [1, 2, 1, 1, 1], bell);
        assert.equal(of(LOCK)[0].characteristics.find((c) => c.type === '23')!.value, door);
        assert.deepEqual(a.services.filter((s) => s.primary).map((s) => s.type), [DOORBELL], `${bell}: primary service`);
        assert.deepEqual(a.services.filter((s) => s.linked).map((s) => [s.type, s.linked]), [[DOORBELL, [of(LOCK)[0].iid]]], `${bell}: linked services`);
      }
      // The buttons outside are accessories of their own, with nothing of the doorbells.
      for (const n of ['Cancello Pedonale', 'Cancello Carraio', 'Porta Scale']) {
        const a = list.find((x) => name(x) === n)!;
        assert.deepEqual(a.services.filter((s) => s.linked || s.type === DOORBELL), [], n);
      }
    };

    const first = await start();
    check(first);
    for (const [bell, panel] of [['Targa Interna', INT], ['Targa Esterna', EXT]]) {
      const a = first.find((x) => name(x) === bell)!;
      const target = a.services.find((s) => s.type === LOCK)!.characteristics.find((c) => c.type === '1E')!;
      await call(PORT, '/characteristics', { characteristics: [{ aid: a.aid, iid: target.iid, value: 0 }] });
      await cloud.waitFor(`door of ${bell}`, (m) => m.method === 'MESSAGE' && m.body === 'OPEN_2F' && m.first.includes(panel));
    }
    await home.hb!.stop();

    // A cache without the linked services.
    const cache = join(home.dir, 'accessories');
    for (const f of readdirSync(cache).filter((x) => x.startsWith('cachedAccessories'))) {
      const list = JSON.parse(readFileSync(join(cache, f), 'utf8')) as { linkedServices?: unknown }[];
      list.forEach((a) => delete a.linkedServices);
      writeFileSync(join(cache, f), JSON.stringify(list));
    }
    for (const _ of ['older cache', 'own cache']) {
      const again = await start();
      check(again);
      assert.deepEqual(shape(again), shape(first), 'same accessories, services and numbers: rooms and automations stay');
      await home.hb!.stop();
    }
  } finally {
    await home.close();
  }
});
