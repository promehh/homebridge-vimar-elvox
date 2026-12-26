/**
 * Starts the real Homebridge with this plugin against the fake cloud: it must
 * start clean, show the accessories, ring, open the door, stop, and log no credential.
 *   node test/smoke.ts [plugin folder]
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DOMAIN, FakeCloud, PASSWORD, USER, makeCa, makeQr } from './cloud.ts';

const plugin = resolve(process.argv[2] ?? '.');
const tls = makeCa();
const cloud = new FakeCloud({ tls });
await cloud.start();
const dir = mkdtempSync(join(tmpdir(), 'elvox-hb-'));
const PIN = '031-45-154';
const qr = makeQr();
mkdirSync(join(dir, 'plugins'));
writeFileSync(join(dir, 'config.json'), JSON.stringify({
  bridge: { name: 'Prova', username: '0E:21:3C:44:55:66', port: 51999, pin: PIN, advertiser: 'ciao' },
  platforms: [{
    platform: 'VimarElvox', name: 'Vimar', debug: true,
    plants: [{ name: 'Condominio', pairingQr: qr, actuators: [
      { name: 'Cancello', command: 'ACT_2', target: '55003', type: 'lock' }, { name: 'Luce scale', command: 'LIGHT_1', type: 'switch' }] }],
  }],
}));
let out = '';
const hb = spawn(process.execPath, ['node_modules/homebridge/bin/homebridge.js', '-D', '-I', '-Q', '-U', dir, '-P', plugin], {
  env: { ...process.env, NODE_EXTRA_CA_CERTS: tls.ca, NO_COLOR: '1', FORCE_COLOR: '0' },
});
hb.stdout.on('data', (d) => (out += d));
hb.stderr.on('data', (d) => (out += d));
const exited = new Promise<number | null>((ok) => hb.on('exit', ok));

async function until(what: string, f: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  for (const end = Date.now() + ms; !(await f());) {
    assert.ok(Date.now() < end && hb.exitCode === null, `${what}\n${out}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
interface Char { iid: number; type: string; value?: unknown }
interface Acc { aid: number; services: { type: string; characteristics: Char[] }[] }
const call = async (port: number, path: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body ? 'PUT' : 'GET', headers: { Authorization: PIN, 'Content-Type': 'application/hap+json' }, body: body ? JSON.stringify(body) : undefined,
  });
  return r.status === 204 ? undefined : JSON.parse(await r.text());
};
const LOCK = '45';
const find = (list: Acc[], service: string, char: string) => list.flatMap((a) => a.services
  .filter((s) => s.type === service).flatMap((s) => s.characteristics.filter((c) => c.type === char).map((c) => ({ aid: a.aid, iid: c.iid }))));

try {
  await until('registered', () => out.includes('registrato sul cloud Vimar'));
  await until('published', () => /Condominio.*is running on port \d+/.test(out));
  const port = Number(/Condominio.*is running on port (\d+)/.exec(out)![1]);
  const bridge = (await call(51999, '/accessories')).accessories as Acc[];
  assert.equal(find(bridge, LOCK, '1E').length, 1, 'the gate');
  assert.equal(find(bridge, '49', '25').length, 1, 'the light');
  const bell = (await call(port, '/accessories')).accessories as Acc[];
  const types = bell[0].services.map((s) => s.type);
  for (const t of ['121', '110', '112', '113', LOCK]) {
    assert.ok(types.includes(t), `service ${t} in ${types}`);
  }

  await cloud.press();
  await until('ring', () => /squillo con anteprima video/.test(out));
  const image = await fetch(`http://127.0.0.1:${port}/resource`, {
    method: 'POST', headers: { Authorization: PIN }, body: JSON.stringify({ 'resource-type': 'image', 'image-width': 640, 'image-height': 480 }),
  });
  assert.equal(Buffer.from(await image.arrayBuffer()).readUInt16BE(0), 0xffd8);

  await call(port, '/characteristics', { characteristics: [{ ...find(bell, LOCK, '1E')[0], value: 0 }] });
  await cloud.waitFor('door', (m) => m.method === 'MESSAGE' && m.body === 'OPEN_2F' && m.first.includes('55001'));
  await call(51999, '/characteristics', { characteristics: [{ ...find(bridge, LOCK, '1E')[0], value: 0 }] });
  await cloud.waitFor('gate', (m) => m.method === 'MESSAGE' && m.body === 'ACT_2' && m.first.includes('55003'));
  await call(51999, '/characteristics', { characteristics: [{ ...find(bridge, '49', '25')[0], value: 1 }] });
  await cloud.waitFor('light', (m) => m.method === 'MESSAGE' && m.body === 'LIGHT_1' && m.first.includes('55001'));
  await until('status asked', () => cloud.log.some((m) => m.body === 'GET_INIT_STATUS' && m.get('panda') === 'blue'), 6000);

  hb.kill('SIGTERM');
  const code = await exited;
  assert.ok(code === 0 || code === 143, `exit ${code}`);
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
  hb.kill('SIGKILL');
  await cloud.stop();
  rmSync(dir, { recursive: true, force: true });
  rmSync(tls.dir, { recursive: true, force: true });
}
