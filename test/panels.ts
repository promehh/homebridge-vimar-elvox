/**
 * Two entrance panels on one line: who gets it, and when. Every step waits for an
 * event of the fake cloud or of the fake phone, never for a guessed time.
 * Run by panels.test.ts, which prepares the CA.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { DOMAIN, USER } from './cloud.ts';
import { EXT, INT, idle, setup, shows, sleep, until } from './harness.ts';
import { Phone } from './phone.ts';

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
