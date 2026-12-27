/** HomeKit live view: the panel's video and audio to the phone, the phone's voice to the panel. */
import { createSocket, type Socket } from 'node:dgram';
import type {
  API, CameraController, CameraStreamingDelegate, PrepareStreamCallback, PrepareStreamRequest, SnapshotRequest,
  SnapshotRequestCallback, StartStreamRequest, StreamingRequest, StreamRequestCallback,
} from 'homebridge';
import { ULAW_SILENCE, pcmToUlaw, rms } from '../vimar/g711.js';
import { AUD, type MediaSession } from '../vimar/media.js';
import type { View } from '../vimar/line.js';
import type { Plant } from '../vimar/plant.js';
import type { SafeLog } from '../vimar/redact.js';
import { type FfmpegInfo, FfmpegProcess, H264_INPUT } from './ffmpeg.js';
import type { Snapshots } from './snapshot.js';

/** Voice, not background noise: this level for this long means that the person pressed Talk. */
const VOICE_RMS = 800;
const VOICE_BYTES = 16 * 200; // 200 ms of 16-bit PCM at 8 kHz
/** No RTCP from the phone for this long: it is gone. */
const PHONE_GONE_MS = 30_000;
/** A stream that was prepared and never started. */
const START_TIMEOUT_MS = 20_000;
let count = 0;
/** AudioSpecificConfig of AAC-ELD, 16 kHz mono, as HomeKit sends it. */
const ELD_CONFIG = 'F8F0212C00BC00';

interface Session {
  view: View;
  preparedAt: number;
  startedAt: number;
  unused?: NodeJS.Timeout;
  request: PrepareStreamRequest;
  videoSsrc: number;
  audioSsrc: number;
  rtcp: Socket;
  audioReturnPort: number;
  video?: FfmpegProcess;
  audio?: FfmpegProcess;
  talk?: FfmpegProcess;
  attached?: MediaSession;
  /** First media given to this session. */
  attachedAt?: number;
  detach?: () => void;
  /** Last keyframe given to ffmpeg, with its parameter sets. */
  key: Buffer[];
  holding?: NodeJS.Timeout;
  watchdog?: NodeJS.Timeout;
  lastSeen: number;
  /** The phone has sent its first RTCP. */
  heard?: boolean;
}

function udp(family: 'ipv4' | 'ipv6'): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = createSocket(family === 'ipv6' ? 'udp6' : 'udp4');
    s.once('error', reject);
    s.bind(0, () => {
      s.off('error', reject);
      s.on('error', () => undefined);
      resolve(s);
    });
  });
}

async function freePort(family: 'ipv4' | 'ipv6'): Promise<number> {
  const s = await udp(family);
  const { port } = s.address();
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

export class StreamingDelegate implements CameraStreamingDelegate {
  controller!: CameraController;
  private readonly sessions = new Map<string, Session>();

  private rangAt = -Infinity;

  constructor(
    private readonly api: API,
    private readonly plant: Plant,
    private readonly ffmpeg: FfmpegInfo | undefined,
    private readonly snapshots: Snapshots,
    private readonly log: SafeLog,
    /** Doorbell shown here: '' = the main one, otherwise the id of the extra panel. */
    private readonly door = '',
    private readonly phoneGoneMs = PHONE_GONE_MS,
  ) {}

  /** The doorbell rings in Home from now: the log tells how long each step after it takes. */
  rang(): void {
    this.rangAt = performance.now();
    this.plant.trace('squillo segnalato a HomeKit', { porta: this.door });
  }

  handleSnapshotRequest(request: SnapshotRequest, callback: SnapshotRequestCallback): void {
    const asked = performance.now();
    const ring = asked - this.rangAt < 60_000 ? this.rangAt : undefined;
    const after = () => (ring === undefined ? undefined : Math.round(performance.now() - ring));
    this.plant.trace('istantanea chiesta', { porta: this.door, formato: `${request.width}x${request.height}`, dopo_squillo: after() });
    this.snapshots.get().then((b) => {
      this.plant.trace('istantanea pronta', {
        porta: this.door, origine: this.snapshots.origin, attesa: Math.round(performance.now() - asked), dopo_squillo: after(),
      });
      callback(undefined, b);
    }, (e) => callback(e as Error));
  }

  prepareStream(request: PrepareStreamRequest, callback: PrepareStreamCallback): void {
    void (async () => {
      const rtcp = await udp(request.addressVersion);
      const audioReturnPort = await freePort(request.addressVersion);
      const generate = () => this.api.hap.CameraController.generateSynchronisationSource();
      const id = request.sessionID;
      const tag = `v${++count}`;
      const now = performance.now();
      const s: Session = {
        request, rtcp, audioReturnPort, videoSsrc: generate(), audioSsrc: generate(), lastSeen: now, preparedAt: now, startedAt: 0, key: [],
        view: {
          tag, door: this.door,
          attach: (m, call) => this.attach(s, m, call),
          hold: () => this.hold(s),
          end: (reason) => this.close(id, reason),
        },
      };
      rtcp.on('message', () => {
        if (!s.heard) {
          s.heard = true;
          this.plant.trace('primo RTCP dal telefono', { vista: tag, dopo_start: Math.round(performance.now() - s.startedAt) });
        }
        s.lastSeen = performance.now();
      });
      s.unused = setTimeout(() => this.close(id, 'mai avviata'), START_TIMEOUT_MS);
      this.sessions.set(id, s);
      this.plant.trace('HomeKit prepare', { vista: tag, porta: this.door });
      return {
        video: { port: rtcp.address().port, ssrc: s.videoSsrc, srtp_key: request.video.srtp_key, srtp_salt: request.video.srtp_salt },
        audio: { port: audioReturnPort, ssrc: s.audioSsrc, srtp_key: request.audio.srtp_key, srtp_salt: request.audio.srtp_salt },
      };
    })().then((r) => callback(undefined, r), (e) => callback(e as Error));
  }

  handleStreamRequest(request: StreamingRequest, callback: StreamRequestCallback): void {
    const { StreamRequestTypes } = this.api.hap;
    if (request.type === StreamRequestTypes.START) {
      this.start(request as StartStreamRequest, callback);
      return;
    }
    if (request.type === StreamRequestTypes.STOP) {
      this.close(request.sessionID);
    }
    callback(); // RECONFIGURE: the panel decides the quality
  }

  private start(r: StartStreamRequest, callback: StreamRequestCallback): void {
    const id = r.sessionID;
    const s = this.sessions.get(id);
    if (!s || !this.ffmpeg) {
      this.close(id);
      callback(new Error(s ? 'ffmpeg non disponibile' : 'sessione sconosciuta'));
      return;
    }
    clearTimeout(s.unused);
    s.startedAt = performance.now();
    this.plant.trace('HomeKit start', { vista: s.view.tag, dopo_prepare: Math.round(s.startedAt - s.preparedAt) });
    const failed = () => this.close(id, 'ffmpeg terminato');
    const v6 = s.request.addressVersion === 'ipv6';
    const host = v6 ? `[${s.request.targetAddress}]` : s.request.targetAddress;
    const key = (x: { srtp_key: Buffer; srtp_salt: Buffer }) => Buffer.concat([x.srtp_key, x.srtp_salt]).toString('base64');
    const srtp = (x: PrepareStreamRequest['video'], size: number) => [
      '-srtp_out_suite', 'AES_CM_128_HMAC_SHA1_80', '-srtp_out_params', key(x),
      `srtp://${host}:${x.port}?rtcpport=${x.port}&pkt_size=${size}`,
    ];
    const { video, audio } = r;
    this.log.debug(`Casa apre il video ${video.width}x${video.height}@${video.fps}, ${video.max_bit_rate} kbit/s`);

    s.video = new FfmpegProcess(this.ffmpeg.path, [
      '-progress', 'pipe:1', '-stats_period', '0.25',
      ...H264_INPUT, '-an',
      '-vf', `fps=${Math.min(video.fps, 25)},scale='min(${video.width},iw)':'min(${video.height},ih)'`
        + ':force_original_aspect_ratio=decrease:force_divisible_by=2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-level:v', '3.1',
      '-pix_fmt', 'yuv420p', '-bf', '0', '-force_key_frames', 'expr:gte(t,n_forced*1)', '-sc_threshold', '0',
      '-x264-params', 'repeat-headers=1',
      '-b:v', `${video.max_bit_rate}k`, '-maxrate', `${video.max_bit_rate}k`, '-bufsize', `${video.max_bit_rate * 2}k`,
      '-payload_type', String(video.pt), '-ssrc', String(s.videoSsrc), '-f', 'rtp', ...srtp(s.request.video, Math.min(video.mtu, 1316)),
    ], 'video', this.log, failed);
    this.reportOutput(s);

    if (this.ffmpeg.audio) {
      s.audio = new FfmpegProcess(this.ffmpeg.path, [
        '-fflags', 'nobuffer', '-probesize', '32', '-analyzeduration', '0', '-f', 'mulaw', '-ar', '8000', '-ac', '1', '-i', 'pipe:0', '-vn',
        '-c:a', 'libfdk_aac', '-profile:a', 'aac_eld', '-flags', '+global_header', '-ar', `${audio.sample_rate}k`, '-ac', '1',
        '-b:a', `${audio.max_bit_rate}k`, '-flush_packets', '1',
        '-payload_type', String(audio.pt), '-ssrc', String(s.audioSsrc), '-f', 'rtp', ...srtp(s.request.audio, 188),
      ], 'audio', this.log);
      this.startTalk(s, audio.pt, key(s.request.audio), v6);
    }

    s.lastSeen = performance.now();
    s.watchdog = setInterval(() => {
      if (performance.now() - s.lastSeen > this.phoneGoneMs) {
        this.log.info('il telefono non risponde più: chiudo il video');
        this.close(id, 'nessun RTCP dal telefono');
      }
    }, Math.min(5000, this.phoneGoneMs / 3));

    // The answer goes out at once: calling the panel takes a few seconds.
    callback();
    this.plant.line.open(s.view);
  }

  /**
   * ffmpeg tells four times a second how many pictures it has sent. The first report above
   * zero closes the timeline of the opening; then one line every 2 s, and one when it stops:
   * a picture frozen in Home while the count goes on is not ffmpeg's doing.
   */
  private reportOutput(s: Session): void {
    let text = '';
    let seen = 0;
    let changed = 0;
    let told = 0;
    let stuck = false;
    s.video!.onData((d) => {
      text = (text + d.toString()).slice(-2000);
      const at = text.lastIndexOf('progress=');
      const frames = Number(/.*^frame=\s*(\d+)/ms.exec(text.slice(0, Math.max(at, 0)))?.[1] ?? 0);
      const now = performance.now();
      const fields = { vista: s.view.tag, fotogrammi: frames, dopo_start: Math.round(now - s.startedAt) };
      if (frames > seen) {
        if (!seen) {
          this.plant.trace('primo video da ffmpeg', { ...fields, dopo_attach: Math.round(now - (s.attachedAt ?? now)) });
          told = now;
        } else if (stuck) {
          this.plant.trace('ffmpeg riprende', { ...fields, fermo_ms: Math.round(now - changed) });
          told = now;
        } else if (now - told >= 2000) {
          this.plant.trace('ffmpeg', fields);
          told = now;
        }
        stuck = false;
        seen = frames;
        changed = now;
      } else if (seen && !stuck && now - changed > 700) {
        stuck = true;
        this.plant.trace('ffmpeg fermo', fields);
      }
    });
  }

  /** ffmpeg gives up after 20 s in which the phone sends no sound: it starts again, or Talk would be dead from then on. */
  private startTalk(s: Session, pt: number, key: string, v6: boolean): void {
    const ip = v6 ? 'IP6 ::' : 'IP4 0.0.0.0';
    const started = performance.now();
    const talk = new FfmpegProcess(this.ffmpeg!.path, [
      '-protocol_whitelist', 'pipe,udp,rtp,crypto,data', '-fflags', 'nobuffer', '-flags', 'low_delay',
      '-probesize', '32', '-analyzeduration', '0', '-c:a', 'libfdk_aac', '-f', 'sdp', '-i', 'pipe:0',
      '-map', '0:a:0', '-ar', '8000', '-ac', '1', '-flush_packets', '1', '-f', 's16le', 'pipe:1',
    ], 'voce', this.log, () => {
      // Not at once: should it fail for another reason, it must not start over and over.
      setTimeout(() => {
        if (s.talk === talk && this.sessions.get(s.request.sessionID) === s) {
          this.startTalk(s, pt, key, v6);
        }
      }, performance.now() - started < 5000 ? 5000 : 0);
    }, /timed out/i);
    talk.end([
      'v=0', `o=- 0 0 IN ${ip}`, 's=Talk', `c=IN ${ip}`, 't=0 0',
      `m=audio ${s.audioReturnPort} RTP/SAVP ${pt}`, 'a=rtcp-mux', `a=rtpmap:${pt} MPEG4-GENERIC/16000/1`,
      `a=fmtp:${pt} profile-level-id=1;mode=AAC-hbr;sizelength=13;indexlength=3;indexdeltalength=3;config=${ELD_CONFIG}`,
      `a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${key}`, '',
    ].join('\r\n'));
    let odd: Buffer = Buffer.alloc(0);
    let voiced = 0;
    talk.onData((d) => {
      const all = Buffer.concat([odd, d]);
      const pcm = all.subarray(0, all.length & ~1);
      odd = all.subarray(pcm.length);
      s.lastSeen = performance.now();
      voiced = rms(pcm) >= VOICE_RMS ? voiced + pcm.length : 0;
      if (voiced >= VOICE_BYTES) {
        this.plant.line.talk(s.view);
      }
      this.plant.line.voice(s.view, pcmToUlaw(pcm));
    });
    s.talk = talk;
  }

  private attach(s: Session, media: MediaSession, call: string): void {
    if (!s.video || s.attached === media) {
      return;
    }
    s.detach?.();
    clearInterval(s.holding);
    s.attached = media;
    s.attachedAt ??= performance.now();
    const { video, audio } = s;
    const onVideo = (d: Buffer) => {
      const type = d[4] & 0x1f;
      if (type === 7) {
        s.key = [d];
      } else if (type === 5) {
        s.key.push(d);
      }
      video.write(d);
    };
    const onAudio = (d: Buffer) => audio?.write(d);
    const replay = media.replay();
    this.plant.trace('media collegato a ffmpeg', { vista: s.view.tag, chiamata: call, replay: replay.length });
    replay.forEach(onVideo);
    media.on('h264', onVideo);
    media.on('audio', onAudio);
    s.detach = () => {
      media.off('h264', onVideo);
      media.off('audio', onAudio);
    };
  }

  /**
   * Between two calls the phone keeps getting the last keyframe, and silence: with nothing
   * coming Home would show its spinner, and the sound would be late by the length of the pause.
   */
  private hold(s: Session): void {
    s.detach?.();
    s.detach = undefined;
    clearInterval(s.holding);
    const from = performance.now();
    let sent = 0;
    let shown = from;
    s.holding = setInterval(() => {
      const now = performance.now();
      const due = Math.floor(now - from) * 8; // PCMU, 8 bytes per ms
      s.audio?.write(Buffer.alloc(due - sent, ULAW_SILENCE));
      sent = due;
      if (now - shown >= 1000 && s.key.length > 1) {
        shown = now;
        s.video?.write(Buffer.concat([...s.key, AUD]));
      }
    }, 100);
  }

  /** `reason`: the plugin ends the session. Without it, Home did. */
  private close(id: string, reason = ''): void {
    const s = this.sessions.get(id);
    if (!s) {
      return;
    }
    this.sessions.delete(id);
    clearInterval(s.watchdog);
    clearInterval(s.holding);
    clearTimeout(s.unused);
    this.plant.trace(reason ? 'force-stop' : 'HomeKit stop', {
      vista: s.view.tag, motivo: reason, durata: s.startedAt ? Math.round(performance.now() - s.startedAt) : undefined,
    });
    s.detach?.();
    s.video?.stop();
    s.audio?.stop();
    s.talk?.stop();
    s.rtcp.close();
    this.plant.line.close(s.view);
    if (reason) {
      this.controller.forceStopStreamingSession(id);
    }
  }

  stop(): void {
    for (const id of [...this.sessions.keys()]) {
      this.close(id);
    }
  }
}
