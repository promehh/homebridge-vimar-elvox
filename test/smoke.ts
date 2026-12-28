/**
 * Starts the real Homebridge with this plugin against the fake cloud: it must
 * start clean, show the accessories, ring, open the door, stop, and log no credential.
 *   node test/smoke.ts [plugin folder]
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DOMAIN, FakeCloud, PASSWORD, USER, makeCa, makeQr } from './cloud.ts';
import { type Acc, Homebridge, LOCK, PIN, call } from './homebridge.ts';

const plugin = resolve(process.argv[2] ?? '.');
const tls = makeCa();
const cloud = new FakeCloud({ tls });
await cloud.start();
const dir = mkdtempSync(join(tmpdir(), 'elvox-hb-'));
const qr = makeQr();
mkdirSync(join(dir, 'plugins'));
writeFileSync(join(dir, 'config.json'), JSON.stringify({
  bridge: { name: 'Prova', username: '0E:21:3C:44:55:66', port: 51999, pin: PIN, advertiser: 'ciao' },
  platforms: [{
    platform: 'VimarElvox', name: 'Vimar', debug: true,
    plants: [{ name: 'Condominio', pairingQr: qr, videoDoorbellBeta: true, actuators: [
      { name: 'Cancello', command: 'ACT_2', target: '55003', type: 'lock' }, { name: 'Luce scale', command: 'LIGHT_1', type: 'switch' }] }],
  }],
}));
const hb = new Homebridge(dir, plugin, tls.ca);
const find = (list: Acc[], service: string, char: string) => list.flatMap((a) => a.services
  .filter((s) => s.type === service).flatMap((s) => s.characteristics.filter((c) => c.type === char).map((c) => ({ aid: a.aid, iid: c.iid }))));

try {
  await hb.until('registered', () => hb.out.includes('registrato sul cloud Vimar'));
  await hb.until('published', () => /Condominio.*is running on port \d+/.test(hb.out));
  const port = Number(/Condominio.*is running on port (\d+)/.exec(hb.out)![1]);
  const bridge = (await call(51999, '/accessories')).accessories as Acc[];
  assert.equal(find(bridge, LOCK, '1E').length, 1, 'the gate');
  assert.equal(find(bridge, '49', '25').length, 1, 'the light');
  const bell = (await call(port, '/accessories')).accessories as Acc[];
  const types = bell[0].services.map((s) => s.type);
  for (const t of ['121', '110', '112', '113', LOCK]) {
    assert.ok(types.includes(t), `service ${t} in ${types}`);
  }

  await cloud.press();
  await hb.until('ring', () => /squillo con anteprima video/.test(hb.out));
  const image = await fetch(`http://127.0.0.1:${port}/resource`, {
    method: 'POST', headers: { Authorization: PIN }, body: JSON.stringify({ 'resource-type': 'image', 'image-width': 640, 'image-height': 480 }),
  });
  assert.match(hb.out, /squillo segnalato a HomeKit[\s\S]*istantanea chiesta [^\n]*dopo_squillo=\d+[\s\S]*istantanea pronta [^\n]*origine=/);
  assert.equal(Buffer.from(await image.arrayBuffer()).readUInt16BE(0), 0xffd8);

  await call(port, '/characteristics', { characteristics: [{ ...find(bell, LOCK, '1E')[0], value: 0 }] });
  await cloud.waitFor('door', (m) => m.method === 'MESSAGE' && m.body === 'OPEN_2F' && m.first.includes('55001'));
  await call(51999, '/characteristics', { characteristics: [{ ...find(bridge, LOCK, '1E')[0], value: 0 }] });
  await cloud.waitFor('gate', (m) => m.method === 'MESSAGE' && m.body === 'ACT_2' && m.first.includes('55003'));
  await call(51999, '/characteristics', { characteristics: [{ ...find(bridge, '49', '25')[0], value: 1 }] });
  await cloud.waitFor('light', (m) => m.method === 'MESSAGE' && m.body === 'LIGHT_1' && m.first.includes('55001'));
  await hb.until('status asked', () => cloud.log.some((m) => m.body === 'GET_INIT_STATUS' && m.get('panda') === 'blue'), 6000);

  await hb.stop();
  const { out } = hb;
  await cloud.waitFor('480 at shutdown', (m) => m.code === 480);
  for (const s of [qr, PASSWORD, USER, DOMAIN, 'inline:']) {
    assert.ok(!out.includes(s), `credential in the log: ${s.slice(0, 4)}…`);
  }
  assert.ok(!readdirSync(join(dir, 'vimar-elvox')).some((f) => f.includes(USER)));
  const problems = out.split('\n').filter((l) => /error|warn|exception|deprecat/i.test(l) && !/ExperimentalWarning|insecure/i.test(l));
  console.log(out);
  assert.deepEqual(problems, []);
  console.log(`\nSMOKE OK, Node ${process.version}`);
} finally {
  hb.kill();
  await cloud.stop();
  rmSync(dir, { recursive: true, force: true });
  rmSync(tls.dir, { recursive: true, force: true });
}
