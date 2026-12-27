/**
 * What Home reads of a plant with two panels, both doorbells in the bridge: each
 * has its own lock, linked to its Doorbell, and nothing else changed.
 *   PLUGIN=folder: tries another build
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Store } from '../dist/vimar/store.js';
import { DOMAIN, FakeCloud, USER, makeCa, makeQr } from './cloud.ts';
import { type Acc, Homebridge, LOCK, PIN, call } from './homebridge.ts';

const [DOORBELL, CAMERA, SPEAKER, MICROPHONE, INFO] = ['121', '110', '113', '112', '3E'];
const PORT = 51998;
const EXT = '55001';
const INT = '55002';
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

const text = (a: Acc, type: string) => a.services.find((s) => s.type === INFO)!.characteristics.find((c) => c.type === type)?.value;
const name = (a: Acc) => text(a, '23');
const shape = (list: Acc[]) => list.map((a) => [a.aid, name(a), a.services.map((s) => [s.type, s.iid, s.characteristics.map((c) => [c.type, c.iid])])]);

test('each doorbell declares its own lock, also when it comes from the cache of an older version', async () => {
  const tls = makeCa();
  const cloud = new FakeCloud({ tls });
  await cloud.start();
  const dir = mkdtempSync(join(tmpdir(), 'elvox-hap-'));
  let hb: Homebridge | undefined;
  try {
    const store = new Store(join(dir, 'vimar-elvox'), `${USER}@${DOMAIN}`, quiet as never);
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
    writeFileSync(join(dir, 'config.json'), JSON.stringify({
      bridge: { name: 'Prova', username: '0E:21:3C:44:55:67', port: PORT, pin: PIN, advertiser: 'ciao' },
      platforms: [{
        platform: 'VimarElvox', name: 'Vimar', debug: true,
        plants: [{ name: 'Targa Esterna', doorName: 'Cancello Pedonale', pairingQr: makeQr(), bridged: true }],
      }],
    }));
    const start = async () => {
      hb = new Homebridge(dir, resolve(process.env.PLUGIN ?? '.'), tls.ca);
      await hb.until('registered', () => hb!.out.includes('registrato sul cloud Vimar'));
      return ((await call(PORT, '/accessories')).accessories as Acc[]).filter((a) => a.aid !== 1);
    };
    const check = (list: Acc[]) => {
      assert.deepEqual(list.map(name).sort(), ['Cancello Carraio', 'Cancello Pedonale', 'Luci Scale', 'Porta Scale', 'Targa Esterna', 'Targa Interna']);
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
    await hb!.stop();

    // As 1.0.20 left it: no linked services in the cache.
    const cache = join(dir, 'accessories');
    for (const f of readdirSync(cache).filter((x) => x.startsWith('cachedAccessories'))) {
      const list = JSON.parse(readFileSync(join(cache, f), 'utf8')) as { linkedServices?: unknown }[];
      list.forEach((a) => delete a.linkedServices);
      writeFileSync(join(cache, f), JSON.stringify(list));
    }
    for (const _ of ['older cache', 'own cache']) {
      const again = await start();
      check(again);
      assert.deepEqual(shape(again), shape(first), 'same accessories, services and numbers: rooms and automations stay');
      await hb!.stop();
    }
  } finally {
    hb?.kill();
    await cloud.stop();
    rmSync(dir, { recursive: true, force: true });
    rmSync(tls.dir, { recursive: true, force: true });
  }
});
