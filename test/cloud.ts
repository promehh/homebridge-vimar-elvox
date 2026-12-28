/**
 * A stand-in for the Vimar cloud and the entrance panel, on localhost only:
 * TLS SIP with digest, a forked ring, media in SRTP with losses and reordering.
 */
import { execFileSync } from 'node:child_process';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { createSocket, type Socket } from 'node:dgram';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { parseChallenge } from '../dist/vimar/digest.js';
import { parseSdp, type Sdp } from '../dist/vimar/sdp.js';
import { SipMessage, splitStream, tagOf } from '../dist/vimar/sipMessage.js';
import { SrtpContext } from '../dist/vimar/srtp.js';
import { type ClipOptions, testClip } from './clip.ts';

export const USER = '60901';
export const PASSWORD = 'pwd-segretissima-42';
export const DOMAIN = 'plant7f3a.localhost';
export const PORT = 7042;

export function makeQr(fields: Record<string, string> = {}): string {
  const all = {
    ID: USER, PWD: PASSWORD, DOMAIN: '127.0.0.1', CDOMAIN: DOMAIN, CPROXY: 'localhost', GID: '101', PC: '40517',
    PLANTTYPE: '2FV2', CLOUD: '1', VIDEO: '1', ...fields,
  };
  const key = randomBytes(32);
  const iv = randomBytes(16);
  const c = createCipheriv('aes-256-cbc', key, iv);
  const text = Object.entries(all).map(([k, v]) => `${k}=${v}`).join('\n');
  return Buffer.concat([key, c.update(text), c.final(), iv]).toString('base64');
}

export function makeCa(): { dir: string; ca: string; cert: string; key: string } {
  const dir = mkdtempSync(join(tmpdir(), 'elvox-test-'));
  const o = (...a: string[]) => execFileSync('openssl', a, { cwd: dir, stdio: 'ignore' });
  o('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=Test CA', '-keyout', 'ca.key', '-out', 'ca.pem');
  o('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-keyout', 's.key', '-out', 's.csr');
  writeFileSync(join(dir, 'ext'), 'subjectAltName=DNS:localhost\n');
  o('x509', '-req', '-in', 's.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-extfile', 'ext', '-out', 's.pem');
  return { dir, ca: join(dir, 'ca.pem'), cert: join(dir, 's.pem'), key: join(dir, 's.key') };
}

/** Each panel has its own picture size, so that a test can tell whose video it is. */
export const SIZES: Record<string, string> = { 55002: '352x288' };

export interface CloudOptions {
  tls: { cert: string; key: string };
  /** Status a call to this target gets instead of 200. */
  refuse?: Record<string, number>;
  /** Fraction of video packets lost / swapped with the next. */
  loss?: number;
  /** Loses exactly this packet: number of the picture since the call began, index of the packet in the picture, how many it has. */
  lose?: (picture: number, packet: number, of: number) => boolean;
  /** Milliseconds by which a picture leaves late: later ones wait for it, and come in a burst. */
  delay?: (picture: number) => number;
  clip?: ClipOptions;
  /** After hanging up by itself a panel refuses calls (603, after `refusal` ms) for this long. */
  cooldown?: number;
  refusal?: number;
  /** The panel sends a keyframe when asked with a PLI. The 40517 does not. */
  honoursPli?: boolean;
  swap?: boolean;
  /** Status of the answer to a MESSAGE. */
  messageCode?: number;
  port?: number;
  /** The panel rings (180) and answers only at `accept()`. */
  hold?: boolean;
  /** Milliseconds before the 200 to a BYE. */
  byeDelay?: number;
}

interface PanelCall {
  panel: string;
  ring: boolean;
  peer?: Sdp;
  callId: string;
  from: string;
  to: string;
  uri: string;
  audio: Socket;
  video: Socket;
  key: string;
  timers: NodeJS.Timeout[];
  heard: Buffer[];
  rejected: number;
  punched: number;
}

export class FakeCloud {
  readonly log: SipMessage[] = [];
  readonly raw: string[] = [];
  /** The latest call or ring. */
  call?: PanelCall;
  /** Every dialog still open: more than one call at once means that the single line was not respected. */
  readonly open = new Set<PanelCall>();
  /**
   * Rings that the Tab and the phones with the View app are ringing for. As the real relay does (RFC 3261 §16.7),
   * a 2xx or a 6xx from any device stops the others, any other refusal ends only the branch it came from.
   */
  readonly tabRings = new Set<string>();
  /** Panels called (INVITE accepted for processing), in order. */
  readonly dialed: string[] = [];
  /** Calls placed while another one of ours was still open. */
  overlaps = 0;
  /** RTCP packet types received for the video, and those that were not authentic. */
  readonly rtcp: number[] = [];
  badRtcp = 0;
  private readonly closedAt = new Map<string, number>();
  /** Calls refused because they came too early. */
  refused = 0;
  private held?: { m: SipMessage; target: string };
  connections = 0;
  registrations = 0;
  private server!: tls.Server;
  private socket?: tls.TLSSocket;
  private cseq = 1;
  private readonly wakers = new Set<() => void>();
  readonly recordRoute = '<sip:relay.test:7042;transport=tls;lr;d=1>';
  readonly contact = 'sip:60002@127.0.0.1:6095';

  readonly o: CloudOptions;

  constructor(o: CloudOptions) {
    this.o = o;
  }

  async start(): Promise<void> {
    this.server = tls.createServer({ cert: readFileSync(this.o.tls.cert), key: readFileSync(this.o.tls.key) }, (s) => {
      this.connections++;
      this.socket = s;
      let buf: Buffer = Buffer.alloc(0);
      s.on('error', () => undefined);
      s.on('data', (d) => {
        const r = splitStream(Buffer.concat([buf, d]));
        buf = r.rest ?? Buffer.alloc(0);
        r.messages.forEach((m) => this.receive(m));
      });
    });
    await new Promise<void>((ok) => this.server.listen(this.o.port ?? PORT, '127.0.0.1', ok));
  }

  async stop(): Promise<void> {
    this.endMedia();
    this.socket?.destroy();
    await new Promise<void>((ok) => this.server.close(() => ok()));
  }

  drop(): void {
    this.socket?.destroy();
  }

  send(raw: string): void {
    this.socket?.write(raw);
  }

  async waitFor(what: string, f: (m: SipMessage) => boolean, ms = 6000, from = 0): Promise<SipMessage> {
    const end = Date.now() + ms;
    for (;;) {
      const m = this.log.slice(from).find(f);
      if (m) {
        return m;
      }
      if (Date.now() > end) {
        throw new Error(`atteso ${what}, arrivati: ${this.log.map((x) => x.first).join(' / ')}`);
      }
      await new Promise<void>((ok) => {
        const t = setTimeout(done, 100);
        const wakers = this.wakers;
        function done() {
          clearTimeout(t);
          wakers.delete(done);
          ok();
        }
        wakers.add(done);
      });
    }
  }

  reply(m: SipMessage, status: string, extra: string[] = [], body = ''): void {
    const to = m.get('to');
    this.send([
      `SIP/2.0 ${status}`, ...m.all('via').map((v) => `Via: ${v}`), `From: ${m.get('from')}`,
      `To: ${to}${tagOf(to) || status.startsWith('100') ? '' : ';tag=pnl1'}`, `Call-ID: ${m.callId}`, `CSeq: ${m.get('cseq')}`,
      ...extra, `Content-Length: ${Buffer.byteLength(body)}`, '', body,
    ].join('\r\n'));
  }

  private authorized(m: SipMessage): boolean {
    const h = m.get('authorization') || m.get('proxy-authorization');
    const p = parseChallenge(h);
    const md5 = (s: string) => createHash('md5').update(s).digest('hex');
    const ha1 = md5(`${USER}:${p.realm}:${PASSWORD}`);
    const uri = m.first.split(' ')[1];
    return !!h && p.uri === uri
      && p.response === md5(`${ha1}:${p.nonce}:${p.nc}:${p.cnonce}:auth:${md5(`${m.method}:${p.uri}`)}`);
  }

  private receive(raw: string): void {
    const m = new SipMessage(raw);
    this.raw.push(raw);
    this.log.push(m);
    [...this.wakers].forEach((f) => f());
    if (m.cseqMethod === 'INVITE' && ((m.code >= 200 && m.code < 300) || m.code >= 600)) {
      this.tabRings.delete(m.callId);
    }
    if (m.code || m.method === 'ACK') {
      const c = [...this.open].find((x) => x.callId === m.callId);
      if (m.method === 'ACK' && c?.peer && m.get('route') === this.recordRoute) {
        this.startMedia(c);
      }
      return;
    }
    const inDialog = !!tagOf(m.get('to'));
    if (inDialog && (m.get('route') !== this.recordRoute || m.first.split(' ')[1] !== this.contact)) {
      return; // as Flexisip: a request off the recorded route is dropped in silence
    }
    if (m.method === 'CANCEL') {
      this.reply(m, '200 OK');
      if (this.held?.m.callId === m.callId) {
        const { m: invite } = this.held;
        this.held = undefined;
        this.reply(invite, '487 Request Terminated');
      }
      return;
    }
    if (!this.authorized(m)) {
      const [code, name] = m.method === 'REGISTER' ? ['401 Unauthorized', 'WWW'] : ['407 Proxy Authentication Required', 'Proxy'];
      this.reply(m, code, [`${name}-Authenticate: Digest realm="${DOMAIN}", nonce="${randomBytes(6).toString('hex')}", opaque="x,y", qop="auth"`]);
      return;
    }
    const target = /sip:(\d+)@/.exec(m.first)?.[1] ?? '';
    switch (m.method) {
      case 'REGISTER':
        this.registrations++;
        this.reply(m, '200 OK', [`Contact: ${m.get('contact')}`]);
        break;
      case 'MESSAGE':
        this.reply(m, `${this.o.messageCode ?? 200} OK`);
        break;
      case 'INVITE': {
        const no = this.o.refuse?.[target];
        this.reply(m, '100 Trying');
        if (performance.now() - (this.closedAt.get(target) ?? -Infinity) < (this.o.cooldown ?? 0)) {
          this.refused++;
          setTimeout(() => this.reply(m, '603 Decline'), this.o.refusal ?? 0);
        } else if (no) {
          this.reply(m, `${no} Not Found`);
        } else {
          this.dialed.push(target);
          if (this.held || [...this.open].some((c) => !c.ring)) {
            this.overlaps++;
          }
          if (this.o.hold) {
            this.held = { m, target };
            this.reply(m, '180 Ringing', [`Record-Route: ${this.recordRoute}`]);
          } else {
            void this.answer(m, target);
          }
        }
        break;
      }
      case 'BYE':
        setTimeout(() => this.reply(m, '200 OK'), this.o.byeDelay ?? 0);
        this.endMedia(m.callId);
        break;
      default:
        this.reply(m, '200 OK');
    }
  }

  // ─── the panel ──────────────────────────────────────────────────────

  private async openCall(panel: string, ring: boolean, callId: string, from: string, to: string, uri: string): Promise<PanelCall> {
    const bind = () => new Promise<Socket>((ok) => {
      const s = createSocket('udp4');
      s.bind(0, '127.0.0.1', () => ok(s));
    });
    const c: PanelCall = {
      panel, ring, callId, from, to, uri, audio: await bind(), video: await bind(), key: randomBytes(30).toString('base64'), timers: [], heard: [],
      rejected: 0, punched: 0,
    };
    this.call = c;
    this.open.add(c);
    return c;
  }

  private sdp(c: PanelCall): string {
    const crypto = `a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${c.key}`;
    return ['v=0', 'o=- 1 1 IN IP4 127.0.0.1', 's=panel', 'c=IN IP4 127.0.0.1', 't=0 0',
      `m=audio ${c.audio.address().port} RTP/SAVP 0`, 'a=rtpmap:0 PCMU/8000', crypto,
      `m=video ${c.video.address().port} RTP/SAVP 102`, `a=rtcp:${c.video.address().port}`, 'a=rtpmap:102 H264/90000', 'a=fmtp:102 packetization-mode=1;profile-level-id=42e01f',
      crypto, ''].join('\r\n');
  }

  get ringingBack(): boolean {
    return !!this.held;
  }

  /** The panel answers the call it was holding. */
  accept(): void {
    const h = this.held!;
    this.held = undefined;
    void this.answer(h.m, h.target);
  }

  /** The panel ends the call by itself, as the 40517 does after about 11 s. */
  hangUp(): void {
    const c = this.call!;
    this.closedAt.set(c.panel, performance.now());
    this.request('BYE', c, `z9hG4bK${randomBytes(4).toString('hex')}`);
    this.endMedia(c.callId);
  }

  private async answer(m: SipMessage, target: string): Promise<void> {
    const c = await this.openCall(target, false, m.callId, `${m.get('to')};tag=pnl1`, m.get('from'), '');
    c.peer = parseSdp(m.body);
    this.reply(m, '180 Ringing', [`Record-Route: ${this.recordRoute}`]);
    this.reply(m, '200 OK', [`Record-Route: ${this.recordRoute}`, `Contact: <${this.contact}>`, 'Content-Type: application/sdp'], this.sdp(c));
  }

  /** The visitor presses the button. The relay forks the INVITE: same Call-ID, two branches. */
  async press(panel = '55001'): Promise<{ callId: string; branch: string; fork: string }> {
    const { c, ...ring } = await this.ring(panel);
    const seen = await this.waitFor('183', (m) => m.code === 183 && m.callId === ring.callId);
    c.peer = parseSdp(seen.body);
    this.startMedia(c);
    return ring;
  }

  /** The same, whatever we answer. */
  async ring(panel = '55001'): Promise<{ c: PanelCall; callId: string; branch: string; fork: string }> {
    const callId = `ring-${randomBytes(4).toString('hex')}`;
    const from = `<sip:${panel}@${DOMAIN}>;tag=vis${randomBytes(2).toString('hex')}`;
    const c = await this.openCall(panel, true, callId, from, `<sip:${USER}@${DOMAIN}>`, '');
    const branch = `z9hG4bKr${randomBytes(4).toString('hex')}`;
    const fork = `${branch}f`;
    this.tabRings.add(callId);
    for (const b of [branch, fork]) {
      this.request('INVITE', c, b, this.sdp(c), 1);
    }
    return { c, callId, branch, fork };
  }

  request(method: string, c: { callId: string; from: string; to: string }, branch: string, body = '', cseq = ++this.cseq, extra: string[] = []): void {
    this.send([
      `${method} sip:${USER}@127.0.0.1 SIP/2.0`, `Via: SIP/2.0/TLS relay.test:7042;branch=${branch}`, `Record-Route: ${this.recordRoute}`,
      `From: ${c.from}`, `To: ${c.to}`, `Call-ID: ${c.callId}`, `CSeq: ${cseq} ${method}`, `Contact: <${this.contact}>`, 'Max-Forwards: 70',
      ...extra, ...(body && !extra.length ? ['Content-Type: application/sdp'] : []), `Content-Length: ${Buffer.byteLength(body)}`, '', body,
    ].join('\r\n'));
  }

  cancel(callId: string, branch: string, elsewhere = false): void {
    this.request('CANCEL', { ...this.call!, callId }, branch, '', 1, elsewhere ? ['Reason: SIP;cause=200;text="Call completed elsewhere"'] : []);
  }

  plantMessage(body: string): void {
    this.request('MESSAGE', { callId: randomBytes(5).toString('hex'), from: `<sip:55001@${DOMAIN}>;tag=a`, to: `<sip:${USER}@${DOMAIN}>` },
      `z9hG4bK${randomBytes(4).toString('hex')}`, body, 1, ['Panda: blue', 'Content-Type: text/plain']);
  }

  private startMedia(c: PanelCall): void {
    const peer = c.peer!;
    if (c.timers.length) {
      return;
    }
    const rx = new SrtpContext(peer.audio!.crypto!.key);
    const hear = (d: Buffer) => {
      if ((d[0] & 0xc0) !== 0x80) {
        c.punched++;
        return;
      }
      const p = rx.unprotect(d);
      if (p) {
        c.heard.push(p.subarray(12));
      } else {
        c.rejected++;
      }
    };
    c.audio.on('message', hear);
    let wantsKey = false;
    const fromVideo = new SrtpContext(peer.video!.crypto!.key);
    c.video.on('message', (d) => {
      if ((d[0] & 0xc0) !== 0x80 || d[1] < 200) {
        c.punched++;
        return;
      }
      const plain = fromVideo.unprotectRtcp(d);
      if (!plain) {
        this.badRtcp++;
        return;
      }
      for (let i = 0; i < plain.length; i += 4 + plain.readUInt16BE(i + 2) * 4) {
        this.rtcp.push(plain[i + 1]);
        wantsKey ||= plain[i + 1] === 206;
      }
    });

    const tx = new SrtpContext(c.key);
    const out = (s: Socket, port: number, pt: number, seq: number, ts: number, ssrc: number, mark: boolean, data: Buffer) => {
      const h = Buffer.alloc(12);
      h[0] = 0x80;
      h[1] = pt | (mark ? 0x80 : 0);
      h.writeUInt16BE(seq & 0xffff, 2);
      h.writeUInt32BE(ts >>> 0, 4);
      h.writeUInt32BE(ssrc, 8);
      s.send(tx.protect(Buffer.concat([h, data])), port, '127.0.0.1');
    };
    const pics = testClip({ size: SIZES[c.panel], ...this.o.clip });
    const fps = this.o.clip?.fps ?? 15;
    const began = performance.now();
    let sent = 0;
    let n = 0;
    let vseq = 65500; // wraps during the first second
    let held: (() => void) | undefined;
    const picture = () => {
      if (wantsKey && this.o.honoursPli) {
        n = Math.ceil(n / (fps * 3)) * fps * 3;
      }
      wantsKey = false;
      const pic = pics[n % pics.length];
      const at = sent++;
      const ts = at * (90000 / fps);
      n++;
      let index = 0;
      const total = pic.reduce((t, nal) => t + (nal.length <= 1100 ? 1 : Math.ceil((nal.length - 1) / 1100)), 0);
      pic.forEach((nal, i) => {
        const parts: Buffer[] = [];
        if (nal.length <= 1100) {
          parts.push(nal);
        } else {
          for (let off = 1; off < nal.length; off += 1100) {
            const fu = (nal[0] & 0x1f) | (off === 1 ? 0x80 : 0) | (off + 1100 >= nal.length ? 0x40 : 0);
            parts.push(Buffer.concat([Buffer.from([(nal[0] & 0xe0) | 28, fu]), nal.subarray(off, off + 1100)]));
          }
        }
        parts.forEach((p, j) => {
          const seq = vseq++;
          const mark = i === pic.length - 1 && j === parts.length - 1;
          const go = () => out(c.video, peer.video!.port, 102, seq, ts, 0x1111, mark, p);
          if (this.o.lose?.(at, index++, total) || Math.random() < (this.o.loss ?? 0)) {
            return;
          }
          if (this.o.swap && !held && seq % 7 === 0) {
            held = go;
            return;
          }
          go();
          held?.();
          held = undefined;
        });
      });
    };
    let due = 0;
    c.timers.push(setInterval(() => {
      for (;;) {
        due = Math.max(due, began + (sent * 1000) / fps + (this.o.delay?.(sent) ?? 0));
        if (due > performance.now()) {
          break;
        }
        picture();
      }
    }, 10));
    let aseq = 10;
    c.timers.push(setInterval(() => {
      // a 500 Hz square wave in PCMU
      const d = Buffer.alloc(160, 0).map((_, i) => (i % 16 < 8 ? 0x90 : 0x10));
      out(c.audio, peer.audio!.port, 0, aseq, aseq * 160, 0x2222, false, Buffer.from(d));
      aseq++;
    }, 20));
  }

  endMedia(callId?: string): void {
    for (const c of [...this.open]) {
      if (!callId || c.callId === callId) {
        c.timers.forEach(clearInterval);
        c.audio.close();
        c.video.close();
        this.open.delete(c);
        if (this.call === c) {
          this.call = undefined;
        }
      }
    }
  }
}
