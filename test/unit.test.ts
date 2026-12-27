import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readPlants } from '../dist/config.js';
import { DigestAuth, parseChallenge } from '../dist/vimar/digest.js';
import { alawToUlaw, pcmToUlaw, ulawToAlaw } from '../dist/vimar/g711.js';
import { frameNum, readSps } from '../dist/vimar/h264.js';
import { parseInitStatus, parsePhonebook, phonebookPath } from '../dist/vimar/phonebook.js';
import { credentialsFromQr, decodeQr } from '../dist/vimar/qr.js';
import { Redactor } from '../dist/vimar/redact.js';
import { buildRtcp } from '../dist/vimar/rtcp.js';
import { H264Depacketizer, ReorderBuffer } from '../dist/vimar/rtp.js';
import { buildSdp, parseSdp, usable } from '../dist/vimar/sdp.js';
import { SipMessage, splitStream, tagOf, uriOf } from '../dist/vimar/sipMessage.js';
import { SrtpContext } from '../dist/vimar/srtp.js';
import { testClip } from './clip.ts';
import { DOMAIN, PASSWORD, USER, makeQr } from './cloud.ts';

test('QR: the cloud domain wins over 127.0.0.1', () => {
  const c = credentialsFromQr(` ${makeQr().replace(/(.{40})/g, '$1\n')} `);
  assert.deepEqual([c.user, c.password, c.domain, c.proxy, c.gid, c.productCode], [USER, PASSWORD, DOMAIN, 'localhost', '101', '40517']);
});

test('QR: bad input is refused without quoting it', () => {
  for (const bad of ['', 'https://example.com/?x=1', 'QUJD', Buffer.alloc(80, 7).toString('base64'), makeQr().slice(0, 100)]) {
    assert.throws(() => decodeQr(bad), (e: Error) => !bad || !e.message.includes(bad));
  }
  assert.throws(() => credentialsFromQr(makeQr({ CDOMAIN: 'bad host' })));
  assert.throws(() => credentialsFromQr(makeQr({ ID: 'a@b' })));
});

test('digest: quoted commas and nonce count', () => {
  const p = parseChallenge('Digest realm="a, b", nonce="n1", qop="auth,auth-int", opaque=zz');
  assert.deepEqual({ ...p }, { realm: 'a, b', nonce: 'n1', qop: 'auth,auth-int', opaque: 'zz' });
  const a = new DigestAuth('u', 'p', 'r');
  assert.match(a.header('REGISTER', 'sip:x', 'Digest realm="r", nonce="n", qop="auth"'), /nc=00000001/);
  assert.match(a.header('REGISTER', 'sip:x', 'Digest realm="r", nonce="n", qop="auth"'), /nc=00000002/);
  // md5(md5(u:r:p):n:md5(REGISTER:sip:x))
  assert.match(a.header('REGISTER', 'sip:x', 'Digest realm="r", nonce="n"'), /response="[0-9a-f]{32}", algorithm=MD5$/);
});

test('SRTP: byte for byte the packets of libsrtp, across the sequence wrap', () => {
  const key = 'AQIDBAUGBwgJCgsMDQ4PEEBBQkNERUZHSElKS0xN';
  const vectors = [
    ['8060fffd000103e511223344fdfeff000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f2021222324',
      '8060fffd000103e51122334487450f87875344cd4a5968e05bc2ba185d0a1340b40d178f2e6809db9686cb30cd8dbe360235443e5e7c7b07e6f1d6bd637a'],
    ['8060fffe000103e611223344feff000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425',
      '8060fffe000103e611223344c43407840f4922bfcc21729fc55ceecf546af82cd25f837546031f9f434509239765139204e4f3e408d234f55e17463843c1'],
    ['8060ffff000103e711223344ff000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20212223242526',
      '8060ffff000103e71122334419ef3d04bf54a86abe7c6e8c3832ced15841c6cc8d0dafaf7562f742a34cc0b6cb4d95951b0a9be008e8eda2d5b887ddc76c'],
    ['80600000000003e811223344000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f2021222324252627',
      '80600000000003e811223344f86750203f6881d23c0b818dc94fd070f5f47e9c19025fa86250478bc8c02bca69fbafccbe3339d4d3c65971a9001323a169'],
    ['80600001000003e9112233440102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728',
      '80600001000003e91122334434bd08343895890716dfe14d47ecbe31c0e90631f09d779ba04d22d0d68b72f7d829cc984da48e05109e732022c62c1288f5'],
  ].map((v) => v.map((h) => Buffer.from(h, 'hex')));
  const tx = new SrtpContext(key);
  const rx = new SrtpContext(key);
  for (const [plain, sealed] of vectors) {
    assert.deepEqual(tx.protect(plain), sealed);
    assert.deepEqual(rx.unprotect(sealed), plain);
    assert.equal(rx.unprotect(sealed), null, 'replay');
  }
  const bad = Buffer.from(vectors[0][1]);
  bad[20] ^= 1;
  assert.equal(new SrtpContext(key).unprotect(bad), null);
  const key32 = Buffer.from('E1F97A0D3E018BE0D64FA32C06DE41390EC675AD498AFEEBB6960B3AABE6', 'hex').toString('base64');
  const rtp = Buffer.concat([Buffer.from('800000070001518fdeadbeef', 'hex'), Buffer.from('payload-di-prova')]);
  assert.equal(new SrtpContext(key32, 'AES_CM_128_HMAC_SHA1_32').protect(rtp).toString('hex'),
    '800000070001518fdeadbeef506aefdfd94903a15ef1c50ae19c72fd6643f7e5');
});

test('SIP: framing in bytes, keepalives, compact headers', () => {
  const body = 'NICK;Cucina è';
  const one = Buffer.from(`MESSAGE sip:a SIP/2.0\r\ni: 1\r\nl: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  const all = Buffer.concat([Buffer.from('\r\n\r\n'), one, Buffer.from('\r\n'), one]);
  for (let cut = 0; cut <= all.length; cut++) {
    const a = splitStream(all.subarray(0, cut));
    const b = splitStream(Buffer.concat([a.rest!, all.subarray(cut)]));
    assert.equal(a.messages.length + b.messages.length, 2);
    assert.equal(new SipMessage([...a.messages, ...b.messages][1]).body, body);
  }
  assert.equal(new SipMessage(one.toString()).callId, '1');
  assert.equal(splitStream(Buffer.from('X y\r\nContent-Length: 99999999\r\n\r\n')).rest, null);
  const h = '"x;tag=no <sip:evil@x>" <sip:55001@d;p=1>;tag=yes';
  assert.deepEqual([tagOf(h), uriOf(h)], ['yes', 'sip:55001@d;p=1']);
  const m = new SipMessage('CANCEL sip:a SIP/2.0\r\nReason: Q.850;cause=16, SIP;cause=200;text="a;b, c"\r\n\r\n');
  assert.equal(m.answeredElsewhere(), true);
  assert.equal(new SipMessage('CANCEL sip:a SIP/2.0\r\nReason: Q.850;cause=200\r\n\r\n').answeredElsewhere(), false);
});

const base = { ip: '10.0.0.2', audioPort: 4000, videoPort: 4002, videoKbps: 256, srtp: true };

test('SDP: the answer mirrors the offer line by line', () => {
  const k = Buffer.alloc(30, 1).toString('base64');
  const offer = parseSdp(['v=0', 'c=IN IP4 1.2.3.4', 'm=video 7002 RTP/SAVP 99', 'a=rtpmap:99 H264/90000', 'a=fmtp:99 packetization-mode=0;x=1',
    `a=crypto:3 AES_CM_128_HMAC_SHA1_32 inline:${k}|2^20`, 'm=text 7004 RTP/AVP 98', 'm=audio 7000 RTP/AVP 0', ''].join('\r\n'));
  const a = buildSdp(base, offer);
  const back = parseSdp(a.text);
  assert.deepEqual(back.lines.map((l) => [l.media, l.port, l.proto]),
    [['video', 4002, 'RTP/SAVP'], ['text', 0, 'RTP/AVP'], ['audio', 4000, 'RTP/AVP']]);
  assert.deepEqual(back.video!.fmts, ['99']);
  assert.equal(back.video!.fmtp.get('99'), 'packetization-mode=0');
  assert.equal(back.video!.crypto!.suite, 'AES_CM_128_HMAC_SHA1_32');
  assert.equal(back.video!.crypto!.tag, '3');
  assert.equal(a.audio.key, undefined);
  assert.equal(buildSdp({ ...base, reuse: a }, offer).video.key, a.video.key);
});

test('SDP: SRTP without a usable key is refused, never answered in the clear', () => {
  const offer = parseSdp('c=IN IP4 1.2.3.4\r\nm=audio 7000 RTP/SAVP 0\r\na=crypto:1 AEAD_AES_256_GCM inline:AAAA\r\n');
  assert.equal(usable(offer.audio), false);
  assert.match(buildSdp(base, offer).text, /m=audio 0 RTP\/SAVP/);
  assert.match(buildSdp(base).text, /m=audio 4000 RTP\/SAVP[\s\S]*inline:[\s\S]*m=video 4002 RTP\/SAVP 96 97/);
});

test('RTP: reordering, losses and FU-A with a hole', async () => {
  const out: string[] = [];
  const buf = new ReorderBuffer(20, (p, gap) => out.push(`${p.readUInt16BE(2)}${gap ? '!' : ''}`));
  const pkt = (seq: number) => {
    const b = Buffer.alloc(13, 0);
    b[0] = 0x80;
    b.writeUInt16BE(seq, 2);
    return b;
  };
  [65534, 0, 65535, 1, 3, 3, 2, 40000, 6, 5].forEach((s) => buf.push(pkt(s)));
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(out, ['65534', '65535', '0', '1', '2', '3', '5!', '6']);

  const nals: Buffer[] = [];
  const d = new H264Depacketizer((n) => nals.push(n));
  const fu = (f: number, x: number) => Buffer.from([0x7c, f | 5, x]);
  d.push(fu(0x80, 1), false);
  d.push(fu(0, 2), false);
  d.push(fu(0x40, 3), false);
  d.push(fu(0x80, 1), false);
  d.push(fu(0x40, 3), true);
  d.push(Buffer.from([24, 0, 2, 0x67, 9, 0, 1, 0x68, 0]), false);
  assert.deepEqual(nals.map((n) => n.toString('hex')), ['65010203', '6501', '6709', '68']);
});

test('G.711', () => {
  assert.equal(pcmToUlaw(Buffer.alloc(2))[0], 0xff);
  const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const twice = alawToUlaw(ulawToAlaw(all));
  // Two lossy conversions: the sign and the segment stay within one step.
  twice.forEach((v, i) => assert.ok(Math.abs((v & 0x7f) - (i & 0x7f)) <= 2 || (i & 0x7f) > 0x7a, `${i} → ${v}`));
});

test('logs: credentials are masked', () => {
  const r = new Redactor();
  r.add(PASSWORD, USER, undefined, '');
  const line = r.clean(`x ${PASSWORD} sip:${USER}@${DOMAIN};a Authorization: Digest username="u", response="abc"\r\n`
    + `a=crypto:1 S inline:AbCd+/== token=qwerty {"PARAM":"token","VALUE":"tkn-1"} ${makeQr()}`);
  for (const s of [PASSWORD, USER, DOMAIN, 'abc"', 'AbCd', 'qwerty', 'tkn-1']) {
    assert.ok(!line.includes(s), `${s} in ${line}`);
  }
  assert.ok(!/[A-Za-z0-9+/]{64}/.test(line));
});

test('phonebook: actuators of the apartment, camera, door', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'elvox-'));
  const file = join(dir, 'r.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE ACTUATOR_LIST(ID INTEGER, NAME TEXT, GID_PE INTEGER, ATT_ID INTEGER, MSG TEXT, ICON INTEGER);
    CREATE TABLE ACTUATOR_RULES(GA_GID INTEGER, ACTUATOR_ID INTEGER); CREATE TABLE ICON_LIST(ID INTEGER, NAME TEXT);
    CREATE TABLE PHONEBOOK(ID INTEGER, GID INTEGER, TYPE TEXT, AUTO INTEGER);
    INSERT INTO ICON_LIST VALUES(1,'DOOR'),(2,'LIGHT');
    INSERT INTO ACTUATOR_LIST VALUES(1,'Portone',55001,0,'OPEN_2F',1),(2,'Luce scale',55001,1,'LIGHT_1',2),(3,'Altrui',55002,1,'OPEN_X',1),(4,'Cancello',55003,1,'ACT_2',1);
    INSERT INTO ACTUATOR_RULES VALUES(101,1),(101,2),(102,3),(101,4);
    INSERT INTO PHONEBOOK VALUES(1,101,'GA',NULL),(2,55100,'PE',NULL);`);
  db.close();
  const book = await parsePhonebook(readFileSync(file), '101');
  rmSync(dir, { recursive: true });
  assert.deepEqual(book.actuators.map((a) => [a.name, a.command, a.target, a.kind]), [
    ['Portone', 'OPEN_2F', '55001', 'lock'], ['Luce scale', 'LIGHT_1', '55001', 'switch'], ['Cancello', 'ACT_2', '55003', 'lock']]);
  assert.deepEqual([book.camera, book.door], ['55100', '55001']);
  assert.equal(phonebookPath('abc.ipvdes.vimar.cloud', 'ipvdes.vimar.cloud', '12'), '/phonebook/domains/abc/12');
  assert.deepEqual(parseInitStatus('GET_INIT_STATUS_REPLY;[{"PARAM":"token","VALUE":"t;1"},{"PARAM":"GID","VALUE":101}]'), { token: 't;1', GID: '101' });
});

test('config: defaults and bad values', () => {
  const warned: string[] = [];
  const [p] = readPlants({ platform: 'x', plants: [{ name: 'Condominio', cameraTarget: '55x', maxViewSeconds: 9999,
    actuators: [{ name: 'Cancello', command: 'OPEN_1', target: 55002 }, { name: 'rotto', command: 'a\r\nb' }] }] }, (m) => warned.push(m));
  assert.deepEqual([p.cameraTarget, p.maxViewSeconds, p.lock, p.bridged, p.importPhonebook, p.resumeView, p.videoKbps], ['', 300, true, false, true, true, 256]);
  const kbps = (x: object) => readPlants({ platform: 'x', plants: [x] }, () => undefined)[0].videoKbps;
  assert.deepEqual([{ highQuality: true }, { highQuality: true, videoKbps: 512 }, { videoKbps: 999 }].map(kbps), [2048, 512, 256]);
  assert.deepEqual(p.actuators, [{ name: 'Cancello', command: 'OPEN_1', target: '55002', kind: 'lock', onSeconds: 1 }]);
  assert.equal(warned.length, 2);
  assert.deepEqual(readPlants({ platform: 'x' }, () => undefined), []);
});

test('versions agree', () => {
  const require = createRequire(import.meta.url);
  const pkg = require('../package.json') as { version: string };
  assert.equal((require('../package-lock.json') as { version: string }).version, pkg.version);
  assert.ok(readFileSync('CHANGELOG.md', 'utf8').includes(`## ${pkg.version}`));
  assert.ok(readFileSync('dist/homekit/accessories.js', 'utf8').includes(`'${pkg.version}'`));
  assert.ok(JSON.parse(readFileSync('config.schema.json', 'utf8')));
});

test('RTP: losses in a row cost one wait, and the first packet need not come first', async () => {
  const out: string[] = [];
  const b = new ReorderBuffer(100, (p, gap) => out.push(`${p.readUInt16BE(2)}${gap ? '!' : ''}`));
  const push = (...seqs: number[]) => seqs.forEach((s) => {
    const p = Buffer.alloc(13);
    p.writeUInt16BE(s, 2);
    b.push(p);
  });
  push(3, 1, 2);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(out, ['1', '2', '3']);
  const asked: number[] = [];
  b.missing = (s) => asked.push(...s);
  push(5, 7, 9, 11, 13);
  await new Promise((r) => setTimeout(r, 160));
  assert.deepEqual(out.slice(3), ['5!', '7!', '9!', '11!', '13!']);
  assert.deepEqual([b.lost, asked.sort((x, y) => x - y)], [5, [4, 6, 8, 10, 12]]);
  b.reset();
});

test('H.264: a cut NAL is given up to the hole, once; one without its start is reported', () => {
  const got: string[] = [];
  const d = new H264Depacketizer((n, bad) => got.push(`${n.toString('hex')}${bad ? '!' : ''}`), (t) => got.push(`?${t}`));
  const fu = (type: number, start: number, end: number, x: number) => Buffer.from([0x7c, type | (start << 7) | (end << 6), x]);
  d.push(fu(5, 1, 0, 1), false);
  d.push(fu(5, 0, 0, 2), false);
  d.push(fu(5, 0, 0, 4), true);
  d.push(fu(5, 0, 1, 6), true);
  d.push(Buffer.from([0x61, 9]), false);
  d.push(fu(5, 0, 0, 2), true);
  d.push(fu(5, 0, 1, 3), false);
  assert.deepEqual(got, ['650102!', '6109', '?5']);
});

test('H.264: SPS and frame_num as the panels write them', () => {
  const pics = testClip();
  const info = readSps(pics[0][0]);
  assert.deepEqual(info, { text: '320x240 profilo 66 livello 1.3 poc 2 frame_num 8 bit senza VUI', frameNumBits: 8 });
  assert.deepEqual([1, 2, 44, 46].map((i) => frameNum(pics[i].at(-1)!, 8)), [1, 2, 44, 1]);
});

test('RTCP: report, keyframe request and lost packets, in SRTCP', () => {
  const plain = buildRtcp(1, 2, { top: 0x10005, lost: 3, fraction: 25 }, { pli: true, nack: [7, 5, 40] });
  assert.equal(plain.toString('hex'), '81c90007' + '00000001' + '00000002' + '19000003' + '00010005' + '000000000000000000000000'
    + '81ca0002' + '00000001' + '01016800' + '81ce0002' + '00000001' + '00000002' + '81cd0004' + '00000001' + '00000002' + '00050002' + '00280000');
  const key = Buffer.alloc(30, 7).toString('base64');
  const [tx, rx] = [new SrtpContext(key), new SrtpContext(key)];
  const secure = tx.protectRtcp(plain);
  assert.deepEqual(rx.unprotectRtcp(secure), plain);
  secure[20] ^= 1;
  assert.equal(rx.unprotectRtcp(secure), null);
});
