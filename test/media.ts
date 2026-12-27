/**
 * The video from the panel to the phone when the relay loses, delays and bunches packets,
 * and what happens when the panel hangs up. Run by media.test.ts, which prepares the CA.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testClip } from './clip.ts';
import { EXT, INT, idle, lines, setup, shows, sleep, until } from './harness.ts';
import { Phone } from './phone.ts';

const GOP = 45; // pictures between two keyframes: 3 s
const summary = () => lines.filter((l) => l.includes('fine chiamata')).at(-1) ?? '';

test('m1. a ogni keyframe manca un pacchetto: il video parte lo stesso', async () => {
  const s = await setup({ lose: (n, i, of) => n % GOP === 0 && i === Math.floor(of / 2) });
  const p = new Phone(s.ext);
  await p.open();
  await until('first picture', () => p.firstAt > 0, 3000);
  await sleep(4000);
  assert.ok(p.freeze() < 700, `freeze ${p.freeze()}`);
  p.close();
  await idle(s);
  assert.match(summary(), /keyframe 0 interi, 2 danneggiati/);
  assert.match(summary(), /320x240 profilo 66 .* frame_num 8 bit senza VUI/);
});

for (const [what, lose] of [
  ['un pacchetto a metà', (i: number, of: number) => i === Math.floor(of / 2)],
  ['l’inizio', (i: number) => i === 2],
  ['tutto', () => true],
] as const) {
  test(`m2. al keyframe del 3° secondo manca ${what}: nessun blocco`, async (t) => {
    const s = await setup({ lose: (n, i, of) => n === GOP && lose(i, of) });
    const p = new Phone(s.ext);
    await p.open();
    await until('first picture', () => p.firstAt > 0);
    await sleep(6500);
    t.diagnostic(`blocco più lungo: ${Math.round(p.freeze())} ms`);
    assert.ok(p.freeze() < 900, `freeze ${p.freeze()}\n${lines.slice(-25).join('\n')}`);
    p.close();
    await idle(s);
  });
}

test('m3. trenta secondi con raffiche e ritardi fino a 300 ms: sempre in movimento', async (t) => {
  let late = 0;
  const s = await setup({ swap: true, delay: (n) => (n % 6 ? late : (late = (n * 7919) % 300)) });
  const p = new Phone(s.int);
  await p.open();
  await until('first picture', () => p.firstAt > 0);
  await sleep(30_000);
  t.diagnostic(`fotogrammi: ${p.seenAt.length}, blocco più lungo: ${Math.round(p.freeze())} ms`);
  assert.ok(p.freeze() < 700, `freeze ${p.freeze()}`);
  assert.ok(p.seenAt.length > 28 * 20);
  p.close();
  await idle(s);
  assert.ok(lines.filter((l) => / ffmpeg vista=/.test(l)).length >= 12, 'progress in the log');
});

test('m4. alta qualità con il 3% di pacchetti persi', async (t) => {
  const clip = { size: '720x576', fps: 25, kbps: 1500 };
  const [sps, pps] = testClip(clip)[0]; // takes seconds: not while measuring
  const s = await setup({ loss: 0.03, clip });
  // Known from an earlier call: they get lost too.
  (s.plant as any).store.state.parameterSets = { [`${EXT}:out:2048`]: [sps.toString('base64'), pps.toString('base64')] };
  const p = new Phone(s.ext);
  await p.open();
  await until('first picture', () => p.firstAt > 0, 4500);
  await sleep(9000);
  t.diagnostic(`primo video ${Math.round(p.firstAt - p.startedAt)} ms, blocco più lungo ${Math.round(p.freeze())} ms`);
  assert.ok(p.freeze() < 1200, `freeze ${p.freeze()}\n${lines.slice(-25).join('\n')}`);
  p.close();
  await idle(s);
  t.diagnostic(summary().slice(0, 420));
});

test('m5. RTCP verso la targa: autentico, e un keyframe chiesto arriva subito', async () => {
  const s = await setup({ honoursPli: true, lose: (n) => n === 0 });
  const p = new Phone(s.ext);
  await p.open();
  await until('first picture', () => p.firstAt > 0);
  assert.ok(p.firstAt - p.startedAt < 2500, `${p.firstAt - p.startedAt}`);
  await until('reports', () => s.cloud.rtcp.filter((x) => x === 201).length >= 2);
  assert.ok(s.cloud.rtcp.includes(206));
  assert.equal(s.cloud.badRtcp, 0);
  p.close();
  await idle(s);
});

test('r1. la targa chiude e per un po’ rifiuta: si aspetta, e il telefono non resta senza immagini', async () => {
  const s = await setup({ cooldown: 2500, refusal: 500 }, { cooldownMs: 3000 });
  const p = new Phone(s.ext);
  await p.open();
  await shows(p, EXT, 'video');
  await sleep(1100);
  const [frames, from] = [p.audio.length, performance.now()];
  s.cloud.hangUp();
  await until('called again', () => s.cloud.dialed.length === 2);
  await shows(p, EXT, 'video again');
  assert.deepEqual([s.cloud.refused, s.killed], [0, []]);
  assert.ok(p.freeze(from) < 1500, `freeze ${p.freeze(from)}`);
  const pace = (p.audio.length - frames) / ((performance.now() - from) / 30);
  assert.ok(pace > 0.85 && pace < 1.15, `the sound keeps the pace: ${pace}`);
  p.close();
  await idle(s);
});

test('r2. la targa non accetta più chiamate: la vista finisce subito, senza insistere', async () => {
  const s = await setup({ cooldown: 60_000, refusal: 300 });
  const p = new Phone(s.ext);
  await p.open();
  await shows(p, EXT, 'video');
  await sleep(1100);
  s.cloud.hangUp();
  await until('ended', () => s.killed.includes(p.id));
  p.release();
  await sleep(700);
  assert.deepEqual([s.cloud.refused, s.cloud.dialed.length], [1, 1]);
  await idle(s);
});

test('r3. rifiuto dell’altra targa subito dopo la chiusura: un solo nuovo tentativo', async () => {
  const s = await setup({ cooldown: 0 }, { cooldownMs: 1500 });
  const p = new Phone(s.ext);
  await p.open();
  await shows(p, EXT, 'video');
  s.cloud.hangUp();
  await until('ended or waiting', () => !s.plant.sip.busy);
  s.cloud.o.refuse = { [INT]: 603 };
  const q = new Phone(s.int);
  await q.open();
  await s.cloud.waitFor('refusal', (m) => m.method === 'ACK' && m.first.includes(INT));
  s.cloud.o.refuse = {};
  await shows(q, INT, 'internal');
  p.release();
  q.close();
  await idle(s);
});

test('m6. Parla funziona anche dopo 20 s di silenzio del telefono', async () => {
  const s = await setup();
  const p = new Phone(s.ext);
  await p.open();
  await until('ffmpeg gave up and started again', () => lines.slice(-60).some((l) => l.includes('ffmpeg voce: nessun dato')), 25_000);
  p.talk(0);
  await until('voice at the panel', () => s.cloud.call!.heard.slice(-50).filter((x) => x.some((y) => (y & 0x7f) < 0x50)).length > 40);
  p.close();
  await idle(s);
});
