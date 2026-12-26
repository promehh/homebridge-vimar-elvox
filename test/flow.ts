/** The whole path, from the Vimar cloud (fake) to the phone (fake). Run by flow.test.ts, which prepares the CA. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createSocket, type Socket } from 'node:dgram';
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, afterEach, before, test } from 'node:test';
import * as hap from '@homebridge/hap-nodejs';
import { findFfmpeg, type FfmpegInfo } from '../dist/homekit/ffmpeg.js';
import { Snapshots } from '../dist/homekit/snapshot.js';
import { StreamingDelegate } from '../dist/homekit/streaming.js';
import { DigestAuth } from '../dist/vimar/digest.js';
import { Plant, type PlantOptions } from '../dist/vimar/plant.js';
import { credentialsFromQr } from '../dist/vimar/qr.js';
import { Redactor, SafeLog } from '../dist/vimar/redact.js';
import { H264Depacketizer } from '../dist/vimar/rtp.js';
import { SrtpContext } from '../dist/vimar/srtp.js';
import { type CloudOptions, DOMAIN, FakeCloud, PASSWORD, USER, makeQr } from './cloud.ts';

const TLS = { cert: process.env.TEST_CERT!, key: process.env.TEST_KEY! };
const lines: string[] = [];
const push = (l: string) => (m: string) => void lines.push(`${l} ${m}`);
const log = new SafeLog({ info: push('I'), warn: push('W'), error: push('E'), debug: push('D') }, new Redactor(), '', true);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, f: () => boolean, ms = 8000): Promise<void> {
  for (const end = Date.now() + ms; !f();) {
    assert.ok(Date.now() < end, `${what}\n${lines.slice(-25).join('\n')}`);
    await sleep(20);
  }
}

let ffmpeg: FfmpegInfo;
let cloud: FakeCloud | undefined;
let plant: Plant | undefined;
let delegate: StreamingDelegate | undefined;

before(async () => {
  ffmpeg = (await findFfmpeg('', log))!;
  assert.ok(ffmpeg?.audio, 'ffmpeg with libfdk_aac');
});
afterEach(async () => {
  Phone.all.forEach((p) => p.stopTalking());
  Phone.all.clear();
  delegate?.stop();
  await plant?.stop();
  await cloud?.stop();
  cloud = plant = delegate = undefined;
});
after(() => {
  const all = lines.join('\n');
  for (const s of [PASSWORD, USER, DOMAIN, 'inline:A', 'response="']) {
    assert.ok(!all.includes(s), `credential in the logs: ${s}`);
  }
  assert.ok(!/ffmpeg \S+ terminato/.test(all), all);
});

async function setup(c: Partial<CloudOptions> = {}, p: Partial<PlantOptions> = {}, dir = mkdtempSync(join(tmpdir(), 'elvox-s-'))) {
  cloud = new FakeCloud({ tls: TLS, ...c });
  await cloud.start();
  plant = new Plant({
    credentials: credentialsFromQr(makeQr()), deviceName: 'Homebridge', cameraTarget: '', doorTarget: '', doorCommand: '', statusTarget: '',
    openCurrent: false, answerOnView: false, importPhonebook: false, videoKbps: 256, maxViewSeconds: 120, maxCallSeconds: 300, storageDir: dir, ...p,
  }, log);
  const snapshots = new Snapshots(ffmpeg, log);
  plant.on('media', (m) => snapshots.attach(m));
  delegate = new StreamingDelegate({ hap } as never, plant, ffmpeg, snapshots, log);
  const stopped: string[] = [];
  delegate.controller = { forceStopStreamingSession: (id: string) => stopped.push(id) } as never;
  const rings: number[] = [];
  plant.on('ring', () => rings.push(Date.now()));
  plant.start();
  await until('registered', () => plant!.sip.registered);
  return { cloud, plant, delegate, snapshots, stopped, rings, dir };
}

/** An iPhone, as HomeKit makes it behave towards a camera. */
class Phone {
  id = hap.uuid.generate(randomBytes(4).toString('hex'));
  nals: Buffer[] = [];
  audio: Buffer[] = [];
  bad = 0;
  private v!: Socket;
  private a!: Socket;
  private key = randomBytes(30);
  private returnPort = 0;
  private videoPort = 0;
  private rr?: NodeJS.Timeout;
  /** Killed after every test: one left behind would keep the runner waiting. */
  static readonly all = new Set<Phone>();
  private talkers: ReturnType<typeof spawn>[] = [];
  readonly target: StreamingDelegate;

  constructor(target: StreamingDelegate) {
    this.target = target;
    Phone.all.add(this);
  }

  async open(): Promise<void> {
    const bind = () => new Promise<Socket>((ok) => {
      const s = createSocket('udp4');
      s.bind(0, '127.0.0.1', () => ok(s));
    });
    [this.v, this.a] = [await bind(), await bind()];
    const rtcp = (d: Buffer) => d[1] >= 192 && d[1] <= 223;
    const rx = [new SrtpContext(this.key.toString('base64')), new SrtpContext(this.key.toString('base64'))];
    const depay = new H264Depacketizer((n) => this.nals.push(Buffer.from(n)));
    this.v.on('message', (d) => {
      if (!rtcp(d)) {
        const p = rx[0].unprotect(d);
        if (p) {
          assert.equal(p[1] & 0x7f, 99);
          depay.push(p.subarray(12), false);
        } else {
          this.bad++;
        }
      }
    });
    this.a.on('message', (d) => {
      if (!rtcp(d)) {
        const p = rx[1].unprotect(d);
        if (p) {
          assert.equal(p[1] & 0x7f, 110);
          this.audio.push(p);
        } else {
          this.bad++;
        }
      }
    });
    const src = (s: Socket) => ({
      port: s.address().port, srtpCryptoSuite: 0, srtp_key: this.key.subarray(0, 16), srtp_salt: this.key.subarray(16),
    });
    const r = await new Promise<any>((ok, no) => this.target.prepareStream({
      sessionID: this.id, sourceAddress: '127.0.0.1', targetAddress: '127.0.0.1', addressVersion: 'ipv4', video: src(this.v), audio: src(this.a),
    } as never, (e, x) => (e ? no(e) : ok(x))));
    this.returnPort = r.audio.port;
    this.videoPort = r.video.port;
    await new Promise<void>((ok, no) => this.target.handleStreamRequest({
      sessionID: this.id, type: 'start',
      video: { codec: 0, profile: 0, level: 0, packetizationMode: 0, width: 1280, height: 720, fps: 25, pt: 99, ssrc: 1, max_bit_rate: 299, rtcp_interval: 0.5, mtu: 1378 },
      audio: { codec: 'AAC-eld', channel: 1, bit_rate: 0, sample_rate: 16, packet_time: 30, pt: 110, ssrc: 1, max_bit_rate: 24, rtcp_interval: 5, comfort_pt: 13, comfortNoiseEnabled: false },
    } as never, (e) => (e ? no(e) : ok())));
    this.rr = setInterval(() => this.v.send(Buffer.from([0x81, 201, 0, 1, 0, 0, 0, 1]), this.videoPort, '127.0.0.1'), 500);
  }

  /** One continuous stream, as the phone sends: background noise, then a voice from `after` seconds on. */
  talk(after: number): void {
    const k = this.key.toString('base64');
    this.talkers.push(spawn(ffmpeg.path, ['-loglevel', 'error', '-re', '-f', 'lavfi', '-i', `sine=f=700:r=16000,volume='if(lt(t,${after}),0.05,4)':eval=frame`, '-ac', '1',
      '-c:a', 'libfdk_aac', '-profile:a', 'aac_eld', '-flags', '+global_header', '-b:a', '24k', '-payload_type', '110', '-ssrc', '77',
      '-f', 'rtp', '-srtp_out_suite', 'AES_CM_128_HMAC_SHA1_80', '-srtp_out_params', k,
      `srtp://127.0.0.1:${this.returnPort}?rtcpport=${this.returnPort}&pkt_size=188`], { stdio: 'ignore' }));
  }

  stopTalking(): void {
    this.talkers.splice(0).forEach((t) => t.kill('SIGKILL'));
  }

  /** Decodes what arrived: number of pictures and size. */
  pictures(): { count: number; width: number; height: number } {
    const es = Buffer.concat(this.nals.flatMap((n) => [Buffer.from([0, 0, 0, 1]), n]));
    const out = execFileSync(ffmpeg.path, ['-loglevel', 'error', '-f', 'h264', '-i', 'pipe:0', '-fps_mode', 'passthrough', '-f', 'image2pipe', '-c:v', 'pgm', 'pipe:1'],
      { input: es, maxBuffer: 1 << 28 });
    const m = /^P5\s+(\d+) (\d+)\s+255\s/.exec(out.subarray(0, 30).toString('latin1'))!;
    const [width, height] = [Number(m[1]), Number(m[2])];
    return { count: Math.round(out.length / (width * height + m[0].length)), width, height };
  }

  close(): void {
    this.stopTalking();
    clearInterval(this.rr);
    this.target.handleStreamRequest({ sessionID: this.id, type: 'stop' } as never, () => undefined);
    this.v.close();
    this.a.close();
  }

  release(): void {
    this.stopTalking();
    clearInterval(this.rr);
    this.v.close();
    this.a.close();
  }
}

const peak = (b: Buffer[]) => b.slice(-50).filter((p) => p.some((x) => (x & 0x7f) < 0x50)).length;

test('ring: preview, snapshot, voice answers, door, hang up', async () => {
  const s = await setup({ loss: 0.02, swap: true });
  const ring = await s.cloud.press();
  assert.equal(s.rings.length, 1);
  // the relay's second branch is refused with 482 and the ring goes on
  const two = await s.cloud.waitFor('482', (m) => m.code === 482);
  assert.equal(two.branch, ring.fork);
  const t0 = Date.now();
  const jpeg = await s.snapshots.get();
  assert.ok(Date.now() - t0 < 2500, 'snapshot soon enough for the notification');
  assert.notDeepEqual(jpeg, readFileSync('assets/placeholder.jpg'));
  const jpegJs = createRequire(import.meta.url)('jpeg-js') as typeof import('jpeg-js');
  assert.equal(jpegJs.decode(jpeg).width, 320);

  const phone = new Phone(s.delegate);
  await phone.open();
  await until('preview on the phone', () => phone.nals.filter((n) => (n[0] & 0x1f) === 1).length > 20);
  await until('sound on the phone', () => phone.audio.length > 30);
  assert.ok(!s.cloud.log.some((m) => m.code === 200 && m.cseqMethod === 'INVITE'), 'looking does not answer');
  assert.equal(s.cloud.call!.heard.length, 0, 'and nothing is sent to the panel');
  assert.ok(s.cloud.call!.punched >= 2, 'STUN opened the way');
  phone.talk(3);
  await sleep(2000);
  assert.ok(s.plant.ringing, 'background noise does not answer');
  const ok = await s.cloud.waitFor('200 to the ring', (m) => m.code === 200 && m.cseqMethod === 'INVITE');
  const early = s.cloud.log.find((m) => m.code === 183)!;
  assert.equal(ok.body, early.body, 'same SDP and keys as the preview');
  assert.equal(ok.branch, ring.branch);
  s.cloud.cancel(ring.callId, ring.fork); // ~70 ms later the relay cancels its copy
  await s.cloud.waitFor('481 to the fork', (m) => m.code === 481);
  await until('voice at the panel', () => peak(s.cloud.call!.heard) > 40);
  assert.equal(s.cloud.call!.rejected, 0);
  await s.plant.openDoor();
  const door = await s.cloud.waitFor('door', (m) => m.method === 'MESSAGE' && !!m.get('proxy-authorization'));
  assert.deepEqual([door.first, door.body, door.get('panda')], [`MESSAGE sip:55001@${DOMAIN} SIP/2.0`, 'OPEN_2F', 'command']);
  phone.close();
  const bye = await s.cloud.waitFor('BYE', (m) => m.method === 'BYE' && !!m.get('proxy-authorization'));
  assert.equal(tag(bye.get('to')), tag(early.get('from')));
  assert.equal(phone.bad, 0);
  const pic = phone.pictures();
  assert.deepEqual([pic.width, pic.height], [320, 240]);
  assert.ok(pic.count > 40, `${pic.count} pictures`);
});
const tag = (h: string) => /tag=([^;]+)/.exec(h)?.[1];

test('a view calls the panel, shares the call, and hangs up at the end', async () => {
  const s = await setup();
  const [a, b] = [new Phone(s.delegate), new Phone(s.delegate)];
  await Promise.all([a.open(), b.open()]);
  await until('video on both', () => [a, b].every((p) => p.nals.length > 30));
  await until('silence keeps the panel awake', () => s.cloud.call!.heard.length > 50);
  const invites = s.cloud.log.filter((m) => m.method === 'INVITE');
  assert.equal(invites.length, 2, 'one call: challenge and answer');
  assert.match(invites[1].first, /sip:55100@/);
  assert.ok(s.cloud.log.some((m) => m.method === 'ACK' && m.get('route') === s.cloud.recordRoute));
  a.close();
  await sleep(2600);
  assert.ok(s.cloud.call, 'still watched by the other phone');
  b.close();
  await s.cloud.waitFor('BYE', (m) => m.method === 'BYE');
  // someone rings right after: the line is free
  await until('closed', () => !s.plant.sip.busy);
  await s.cloud.press();
  assert.equal(s.rings.length, 1);
});

test('unknown default panel: the last one that rang with video', async () => {
  const s = await setup({ refuse: { 55100: 404 } });
  const r = await s.cloud.press('55007');
  s.cloud.cancel(r.callId, r.branch);
  await s.cloud.waitFor('487', (m) => m.code === 487);
  s.cloud.endMedia();
  const p = new Phone(s.delegate);
  await p.open();
  await until('video', () => p.nals.length > 20);
  assert.ok(s.cloud.log.some((m) => m.method === 'INVITE' && m.first.includes('sip:55007@')));
  // the panel ends the call: the view closes on the phone too
  s.cloud.request('BYE', s.cloud.call!, 'z9hG4bKbye');
  await until('stream stopped', () => s.stopped.includes(p.id));
  p.release();
  const [state] = readdirSync(s.dir);
  assert.equal(statSync(join(s.dir, state)).mode & 0o777, 0o600);
  const text = readFileSync(join(s.dir, state), 'utf8');
  assert.ok(![PASSWORD, DOMAIN].some((x) => text.includes(x) || state.includes(x)));
});

test('answered on another device: no call on top of it', async () => {
  const s = await setup();
  const r = await s.cloud.press();
  const p = new Phone(s.delegate);
  await p.open();
  s.cloud.cancel(r.callId, r.branch, true);
  await until('preview closed', () => s.stopped.includes(p.id));
  p.release();
  const q = new Phone(s.delegate);
  await q.open();
  await until('refused', () => s.stopped.includes(q.id));
  q.release();
  assert.ok(!s.cloud.log.some((m) => m.method === 'INVITE'));
});

test('a second ring gets 486, a stale re-INVITE 481', async () => {
  const s = await setup();
  await s.cloud.press();
  const other = { callId: 'other', from: `<sip:55002@${DOMAIN}>;tag=o`, to: `<sip:${USER}@${DOMAIN}>` };
  s.cloud.request('INVITE', other, 'z9hG4bKo', 'v=0\r\n');
  await s.cloud.waitFor('486', (m) => m.code === 486);
  s.cloud.request('INVITE', { ...other, callId: 'old', to: `${other.to};tag=gone` }, 'z9hG4bKs');
  await s.cloud.waitFor('481', (m) => m.code === 481);
  assert.equal(s.rings.length, 1);
  assert.ok(s.plant.ringing);
});

test('door behind a gateway, queued command, answer when the view opens', async () => {
  const s = await setup({ messageCode: 202 }, { openCurrent: true, answerOnView: true });
  await assert.rejects(s.plant.openDoor(), /accodato/);
  assert.match(s.cloud.log.at(-1)!.first, /sip:55001@/);
  await s.cloud.press();
  await assert.rejects(s.plant.openDoor());
  const m = s.cloud.log.filter((x) => x.method === 'MESSAGE').at(-1)!;
  assert.deepEqual([/sip:(\d+)@/.exec(m.first)![1], m.body], ['60002', 'OPEN_CURRENT']);
  const p = new Phone(s.delegate);
  await p.open();
  await s.cloud.waitFor('answered', (x) => x.code === 200 && x.cseqMethod === 'INVITE');
  p.close();
});

test('the connection falls: the ring ends, it registers again with the same identity', async () => {
  const s = await setup();
  await s.cloud.press();
  const states: boolean[] = [];
  s.plant.on('registered', (up) => states.push(up));
  s.cloud.drop();
  await until('down and back', () => states.length === 2);
  assert.deepEqual([states, s.plant.ringing], [[false, true], false]);
  s.cloud.endMedia();
  const regs = s.cloud.log.filter((m) => m.method === 'REGISTER' && !!m.get('authorization'));
  assert.equal(regs.length, 2);
  assert.equal(regs[0].get('mobile-imei'), regs[1].get('mobile-imei'));
  await s.cloud.press();
  assert.equal(s.rings.length, 2);
});

test('phonebook: token from the plant, file from the cloud, actuators', async (t) => {
  const db = join(mkdtempSync(join(tmpdir(), 'elvox-s-')), 'r.db');
  const d = new DatabaseSync(db);
  d.exec(`CREATE TABLE ACTUATOR_LIST(ID INTEGER, NAME TEXT, GID_PE INTEGER, ATT_ID INTEGER, MSG TEXT, ICON INTEGER);
    CREATE TABLE ACTUATOR_RULES(GA_GID INTEGER, ACTUATOR_ID INTEGER); CREATE TABLE ICON_LIST(ID INTEGER, NAME TEXT);
    CREATE TABLE PHONEBOOK(ID INTEGER, GID INTEGER, TYPE TEXT, AUTO INTEGER);
    INSERT INTO ICON_LIST VALUES(1,'DOOR'); INSERT INTO ACTUATOR_RULES VALUES(101,1),(101,2);
    INSERT INTO ACTUATOR_LIST VALUES(1,'Portone',55009,0,'OPEN_9',1),(2,'Cancello',55003,1,'ACT_2',1);
    INSERT INTO PHONEBOOK VALUES(1,101,'GA',55108);`);
  d.close();
  const asked: string[] = [];
  const web = createServer({ cert: readFileSync(TLS.cert), key: readFileSync(TLS.key) }, (req, res) => {
    asked.push(`${req.url} ${/username="([^"]*)"/.exec(req.headers.authorization ?? '')?.[1] ?? '-'}`);
    if (req.headers.authorization) {
      const want = new DigestAuth(DOMAIN, 'token-segreto', '').header('GET', req.url!, 'Digest realm="r", nonce="n"');
      assert.equal(req.headers.authorization, want);
      res.end(readFileSync(db));
    } else {
      res.writeHead(401, { 'WWW-Authenticate': 'Digest realm="r", nonce="n"' }).end();
    }
  });
  // the cloud serves it on 443, which needs root
  const listening = await new Promise<boolean>((ok) => web.once('error', () => ok(false)).listen(443, '127.0.0.1', () => ok(true)));
  if (!listening) {
    t.skip('port 443 not available');
    return;
  }
  try {
    const s = await setup({}, { importPhonebook: true });
    await s.cloud.waitFor('status asked', (m) => m.body === 'GET_INIT_STATUS' && !!m.get('proxy-authorization'));
    s.cloud.plantMessage('DND;OFF\r\nGET_INIT_STATUS_REPLY;[{"PARAM":"token","VALUE":"token-segreto"},{"PARAM":"rubrica_ver","VALUE":"17"},{"PARAM":"GID","VALUE":"101"}]');
    await until('actuators', () => s.plant.actuators.length === 2);
    assert.deepEqual(asked, ['/phonebook/domains/plant7f3a/17 -', `/phonebook/domains/plant7f3a/17 ${DOMAIN}`]);
    assert.deepEqual(s.plant.door, { target: '55009', command: 'OPEN_9' });
    const p = new Phone(s.delegate);
    await p.open();
    await until('video', () => p.nals.length > 10);
    assert.ok(s.cloud.log.some((m) => m.method === 'INVITE' && m.first.includes('sip:55108@')));
    p.close();
    assert.ok(![...lines, readFileSync(join(s.dir, readdirSync(s.dir)[0]), 'utf8')].some((l) => l.includes('token-segreto')));
  } finally {
    web.close();
  }
});
