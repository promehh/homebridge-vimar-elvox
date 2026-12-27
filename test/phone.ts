/** An iPhone as HomeKit makes it behave towards a camera, without HAP: it talks to the streaming delegate directly. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createSocket, type Socket } from 'node:dgram';
import * as hap from '@homebridge/hap-nodejs';
import type { StreamingDelegate } from '../dist/homekit/streaming.js';
import { H264Depacketizer } from '../dist/vimar/rtp.js';
import { SrtpContext } from '../dist/vimar/srtp.js';

/** An iPhone, as HomeKit makes it behave towards a camera. */
export class Phone {
  id = hap.uuid.generate(randomBytes(4).toString('hex'));
  nals: Buffer[] = [];
  /** performance.now() of start() and of the first picture received. */
  startedAt = 0;
  firstAt = 0;
  audio: Buffer[] = [];
  bad = 0;
  /** When each picture came (ms), once per RTP timestamp. */
  readonly seenAt: number[] = [];
  private lastTs = -1;
  private v!: Socket;
  private a!: Socket;
  private key = randomBytes(30);
  private returnPort = 0;
  private videoPort = 0;
  private rr?: NodeJS.Timeout;
  /** Killed after every test: one left behind would keep the runner waiting. */
  static readonly all = new Set<Phone>();
  /** Set by the test file. */
  static ffmpeg = '';
  private talkers: ReturnType<typeof spawn>[] = [];
  readonly target: StreamingDelegate;

  constructor(target: StreamingDelegate) {
    this.target = target;
    Phone.all.add(this);
  }

  /** The phone stops sending anything, without a STOP. */
  vanish(): void {
    clearInterval(this.rr);
  }

  async open(): Promise<void> {
    const bind = () => new Promise<Socket>((ok) => {
      const s = createSocket('udp4');
      s.bind(0, '127.0.0.1', () => ok(s));
    });
    [this.v, this.a] = [await bind(), await bind()];
    const rtcp = (d: Buffer) => d[1] >= 192 && d[1] <= 223;
    const rx = [new SrtpContext(this.key.toString('base64')), new SrtpContext(this.key.toString('base64'))];
    const depay = new H264Depacketizer((n) => {
      this.firstAt ||= performance.now();
      this.nals.push(Buffer.from(n));
    });
    this.v.on('message', (d) => {
      if (!rtcp(d)) {
        const p = rx[0].unprotect(d);
        if (p) {
          assert.equal(p[1] & 0x7f, 99);
          if (p.readUInt32BE(4) !== this.lastTs) {
            this.lastTs = p.readUInt32BE(4);
            this.seenAt.push(performance.now());
          }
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
    this.startedAt = performance.now();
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
    this.talkers.push(spawn(Phone.ffmpeg, ['-loglevel', 'error', '-re', '-f', 'lavfi', '-i', `sine=f=700:r=16000,volume='if(lt(t,${after}),0.05,4)':eval=frame`, '-ac', '1',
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
    const out = execFileSync(Phone.ffmpeg, ['-loglevel', 'error', '-f', 'h264', '-i', 'pipe:0', '-fps_mode', 'passthrough', '-f', 'image2pipe', '-c:v', 'pgm', 'pipe:1'],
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

  /** Longest time without a new picture, the wait for the next one included. */
  freeze(since = 0): number {
    const t = [...this.seenAt.filter((x) => x >= since), performance.now()];
    return Math.max(...t.slice(1).map((x, i) => x - t[i]));
  }

  /** Whether pictures are arriving now. */
  live(): () => boolean {
    const n = this.nals.length;
    return () => this.nals.length > n + 5;
  }

  release(): void {
    this.stopTalking();
    clearInterval(this.rr);
    this.v.close();
    this.a.close();
  }
}
