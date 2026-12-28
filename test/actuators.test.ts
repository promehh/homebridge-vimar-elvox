/** The choice between actuators only and doorbells, plant by plant, on a platform with a pretend Homebridge. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import * as hap from '@homebridge/hap-nodejs';
import type { PlatformAccessory } from 'homebridge';
import { readPlants } from '../dist/config.js';
import { VimarElvoxPlatform } from '../dist/platform.js';
import { Store } from '../dist/vimar/store.js';
import { DOMAIN, makeQr } from './cloud.ts';

// The real one: Homebridge does not export it.
const { PlatformAccessory: Accessory } = (await import(new URL('../node_modules/homebridge/dist/platformAccessory.js', import.meta.url).href)) as {
  PlatformAccessory: new (name: string, uuid: string, category?: number) => PlatformAccessory;
};
const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const EXT = '55001';
const INT = '55002';
const lock = (name: string, command: string, target: string) => ({ name, command, target, kind: 'lock' as const });
const BOOK = {
  version: '1', camera: EXT, door: EXT,
  panels: [{ gid: EXT, name: 'Esterna', type: 'PE_EXT' }, { gid: INT, name: 'Interna', type: 'PE' }],
  actuators: [
    lock('Cancello Pedonale', 'OPEN_2F', EXT), lock('Cancello Carraio', 'ACT_2', '55003'), lock('Porta Scale', 'OPEN_2F', INT),
    { name: 'Luci Scale', command: 'LIGHT_1', target: EXT, kind: 'switch' as const },
  ],
};
const NAMES = ['Cancello Carraio', 'Cancello Pedonale', 'Luci Scale', 'Porta Scale'];

const running: EventEmitter[] = [];
after(() => {
  running.forEach((api) => api.emit('shutdown'));
  setTimeout(() => process.exit(), 500).unref();
});

/** The platform with these plants. Nothing listens on the cloud's port: here only the accessories matter. */
async function launch(plants: Record<string, unknown>[], cached: PlatformAccessory[] = [], dir = mkdtempSync(join(tmpdir(), 'elvox-act-'))) {
  const bridge = new Map(cached.map((a) => [a.UUID, a]));
  const external: PlatformAccessory[] = [];
  const lines: string[] = [];
  const push = (l: string) => (m: string) => void lines.push(`${l} ${m}`);
  const api = Object.assign(new EventEmitter(), {
    hap, platformAccessory: Accessory, user: { storagePath: () => dir },
    registerPlatformAccessories: (_: string, __: string, list: PlatformAccessory[]) => list.forEach((a) => {
      assert.ok(!bridge.has(a.UUID), `${a.displayName} twice`);
      bridge.set(a.UUID, a);
    }),
    updatePlatformAccessories: () => undefined,
    unregisterPlatformAccessories: (_: string, __: string, list: PlatformAccessory[]) => list.forEach((a) => bridge.delete(a.UUID)),
    publishExternalAccessories: (_: string, list: PlatformAccessory[]) => external.push(...list),
  });
  const spy = join(dir, 'ffmpeg-spia');
  const used = join(dir, 'ffmpeg-usato');
  // It says what a good ffmpeg says, so that no other one is looked for.
  writeFileSync(spy, `#!/bin/sh\necho uso >> '${used}'\necho ' V libx264'\necho ' A libfdk_aac'\n`, { mode: 0o755 });
  plants.forEach((p, i) => {
    const store = new Store(join(dir, 'vimar-elvox'), `utente${i}@${DOMAIN}`, quiet as never);
    store.state.phonebook ??= structuredClone(BOOK);
    store.save();
    p.pairingQr = makeQr({ ID: `utente${i}` });
  });
  const platform = new VimarElvoxPlatform(
    { info: push('I'), warn: push('W'), error: push('E'), debug: push('D') } as never, { platform: 'VimarElvox', ffmpegPath: spy, plants } as never, api as never);
  cached.forEach((a) => platform.configureAccessory(a));
  running.push(api);
  api.emit('didFinishLaunching');
  for (let i = 0; i < 100 && (platform as any).plants.length < plants.length; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const names = () => [...bridge.values()].map((a) => a.displayName).sort();
  return { bridge, external, lines, names, dir, ffmpeg: () => existsSync(used), plants: (platform as any).plants as any[] };
}
const bells = (list: Iterable<PlatformAccessory>) => [...list].filter((a) => a.category === hap.Categories.VIDEO_DOORBELL
  || a.getService(hap.Service.Doorbell) || a.getService(hap.Service.CameraRTPStreamManagement));

test('configuration: only an explicit true turns the doorbells on', () => {
  const on = (videoDoorbellBeta?: unknown) => readPlants({ platform: 'x', plants: [{ videoDoorbellBeta, bridged: true, videoKbps: 2048 }] }, () => assert.fail())[0].videoDoorbellBeta;
  assert.deepEqual([undefined, false, null, 0, 1, 'true', 'false', {}, true].map(on), [false, false, false, false, false, false, false, false, true]);
});

test('nothing chosen: four actuators, no doorbell in the bridge or outside, ffmpeg not looked for', async () => {
  const h = await launch([{ name: 'Condominio' }]);
  assert.deepEqual(h.names(), NAMES);
  assert.deepEqual([bells(h.bridge.values()).length, h.external.length], [0, 0]);
  assert.equal(h.ffmpeg(), false);
  assert.ok(!h.lines.some((l) => /ffmpeg/i.test(l)));
  assert.equal(h.lines.filter((l) => l.includes('modalità solo attuatori')).length, 1);
});

test('doorbells left in the cache go, also without a mark; the actuators and what is not ours stay as they are', async () => {
  const first = await launch([{ name: 'Condominio', bridged: true, videoDoorbellBeta: true }]);
  assert.equal(bells(first.bridge.values()).length, 2);
  const cached = [...first.bridge.values()];
  cached.forEach((a) => delete a.context.doorbell); // as older versions wrote them
  const actuators = cached.filter((a) => a.context.actuator);
  const h = await launch([{ name: 'Condominio', bridged: true }], cached, first.dir);
  assert.deepEqual(h.names(), NAMES);
  assert.ok(actuators.length === 4 && actuators.every((a) => h.bridge.get(a.UUID) === a), 'the very same accessories');
});

test('a phonebook that comes or changes later: actuators follow, doorbells do not come back', async () => {
  const h = await launch([{ name: 'Condominio', hiddenActuators: ['Garage'], actuators: [{ name: 'Luci Scale', type: 'switch', onSeconds: 60 }] }]);
  const before = new Map([...h.bridge.values()].map((a) => [a.displayName, a.UUID]));
  const [plant] = h.plants;
  plant.store.state.phonebook = {
    ...BOOK, version: '2', panels: [...BOOK.panels, { gid: '55004', name: 'Garage', type: 'PE' }],
    actuators: [...BOOK.actuators.filter((a) => a.name !== 'Cancello Carraio'), lock('Cantina', 'ACT_5', '55004'), lock('Garage', 'ACT_6', '55004')],
  };
  plant.emit('phonebook');
  assert.deepEqual(h.names(), ['Cancello Pedonale', 'Cantina', 'Luci Scale', 'Porta Scale']);
  assert.equal(bells(h.bridge.values()).length, 0);
  for (const n of ['Cancello Pedonale', 'Luci Scale', 'Porta Scale']) {
    assert.equal([...h.bridge.values()].find((a) => a.displayName === n)!.UUID, before.get(n));
  }
});

test('two plants: the doorbells only where they are chosen, and ffmpeg for them', async () => {
  const h = await launch([{ name: 'Casa' }, { name: 'Condominio', bridged: true, videoDoorbellBeta: true }]);
  assert.deepEqual(bells(h.bridge.values()).map((a) => a.displayName).sort(), ['Condominio', 'Interna']);
  const account = bells(h.bridge.values())[0].context.account;
  assert.ok(bells(h.bridge.values()).every((a) => a.context.account === account));
  assert.equal([...h.bridge.values()].filter((a) => a.context.actuator).length, 8);
  assert.equal(h.ffmpeg(), true);
  assert.deepEqual(h.plants.map((p) => p.sip.o.calls), [false, true]);
  assert.equal(h.lines.filter((l) => l.includes('modalità solo attuatori')).length, 1);
});

test('settings page: what is only for the doorbell is in the Beta section, closed; the rest is outside', () => {
  const { schema, layout } = JSON.parse(readFileSync('config.schema.json', 'utf8'));
  const options = schema.properties.plants.items.properties;
  assert.deepEqual([options.videoDoorbellBeta.type, options.videoDoorbellBeta.default, options.videoDoorbellBeta.title], ['boolean', false, 'Abilita videocitofono beta in Casa']);
  const all = (items: any[]): string[] => items.flatMap((i) => (typeof i === 'string' ? [i] : [...(i.key ? [i.key] : []), ...all(i.items ?? [])]));
  const keys = (items: any[]) => all(items).filter((k) => /^plants\[\]\.\w+$/.test(k)).map((k) => k.slice(9));
  const { items } = layout.find((x: any) => x.key === 'plants');
  const beta = items.find((x: any) => x.title === 'Beta / Advanced — Videocitofono (solo expert user)');
  assert.deepEqual([beta.expandable, beta.expanded], [true, false]);
  const inside = keys(beta.items);
  const outside = keys(items.filter((x: any) => x !== beta));
  assert.equal(inside[0], 'videoDoorbellBeta');
  assert.deepEqual(inside.slice(1).sort(), ['answerOnView', 'bridged', 'cameraTarget', 'doorCommand', 'doorName', 'highQuality', 'lock', 'maxCallSeconds',
    'maxViewSeconds', 'openCurrent', 'resumeView', 'videoKbps']);
  assert.deepEqual(outside.sort(), ['actuators', 'doorTarget', 'hiddenActuators', 'importPhonebook', 'name', 'pairingQr', 'pairingQrImage', 'relockSeconds', 'statusTarget']);
  assert.deepEqual([...inside, ...outside].sort(), Object.keys(options).sort(), 'every option is on the page, once');
});
