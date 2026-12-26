/** HomeKit live view: the panel's video and audio to the phone, the phone's voice to the panel. */
import { createSocket } from 'node:dgram';
import { pcmToUlaw, rms } from '../vimar/g711.js';
import { errText } from '../vimar/redact.js';
import { FfmpegProcess, H264_INPUT } from './ffmpeg.js';
/** Voice, not background noise: this level for this long means that the person pressed Talk. */
const VOICE_RMS = 800;
const VOICE_BYTES = 16 * 200; // 200 ms of 16-bit PCM at 8 kHz
/** No RTCP from the phone for this long: it is gone. */
const PHONE_GONE_MS = 30_000;
/** AudioSpecificConfig of AAC-ELD, 16 kHz mono, as HomeKit sends it. */
const ELD_CONFIG = 'F8F0212C00BC00';
function udp(family) {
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
async function freePort(family) {
    const s = await udp(family);
    const { port } = s.address();
    await new Promise((r) => s.close(() => r()));
    return port;
}
export class StreamingDelegate {
    api;
    plant;
    ffmpeg;
    snapshots;
    log;
    panel;
    controller;
    sessions = new Map();
    constructor(api, plant, ffmpeg, snapshots, log, panel = '') {
        this.api = api;
        this.plant = plant;
        this.ffmpeg = ffmpeg;
        this.snapshots = snapshots;
        this.log = log;
        this.panel = panel;
        plant.on('media', (m, panel) => {
            if (this.panel && panel !== this.panel)
                return;
            if (!this.panel && plant.panels.length > 1 && panel !== plant.panels[0].gid)
                return;
            for (const s of this.sessions.values()) {
                this.attach(s, m);
            }
        });
        plant.on('mediaEnded', () => {
            for (const [id, s] of [...this.sessions]) {
                if (s.video) {
                    this.close(id, true);
                }
            }
        });
    }
    handleSnapshotRequest(_request, callback) {
        this.snapshots.get().then((b) => callback(undefined, b), (e) => callback(e));
    }
    prepareStream(request, callback) {
        void (async () => {
            const rtcp = await udp(request.addressVersion);
            const audioReturnPort = await freePort(request.addressVersion);
            const generate = () => this.api.hap.CameraController.generateSynchronisationSource();
            const s = {
                request, rtcp, audioReturnPort, videoSsrc: generate(), audioSsrc: generate(), lastSeen: Date.now(),
            };
            rtcp.on('message', () => {
                s.lastSeen = Date.now();
            });
            this.sessions.set(request.sessionID, s);
            return {
                video: { port: rtcp.address().port, ssrc: s.videoSsrc, srtp_key: request.video.srtp_key, srtp_salt: request.video.srtp_salt },
                audio: { port: audioReturnPort, ssrc: s.audioSsrc, srtp_key: request.audio.srtp_key, srtp_salt: request.audio.srtp_salt },
            };
        })().then((r) => callback(undefined, r), (e) => callback(e));
    }
    handleStreamRequest(request, callback) {
        const { StreamRequestTypes } = this.api.hap;
        if (request.type === StreamRequestTypes.START) {
            this.start(request, callback);
            return;
        }
        if (request.type === StreamRequestTypes.STOP) {
            this.close(request.sessionID, false);
        }
        callback(); // RECONFIGURE: the panel decides the quality
    }
    start(r, callback) {
        const id = r.sessionID;
        const s = this.sessions.get(id);
        if (!s || !this.ffmpeg) {
            this.close(id, false);
            callback(new Error(s ? 'ffmpeg non disponibile' : 'sessione sconosciuta'));
            return;
        }
        const failed = () => this.close(id, true);
        const v6 = s.request.addressVersion === 'ipv6';
        const host = v6 ? `[${s.request.targetAddress}]` : s.request.targetAddress;
        const key = (x) => Buffer.concat([x.srtp_key, x.srtp_salt]).toString('base64');
        const srtp = (x, size) => [
            '-srtp_out_suite', 'AES_CM_128_HMAC_SHA1_80', '-srtp_out_params', key(x),
            `srtp://${host}:${x.port}?rtcpport=${x.port}&pkt_size=${size}`,
        ];
        const { video, audio } = r;
        this.log.debug(`Casa apre il video ${video.width}x${video.height}@${video.fps}, ${video.max_bit_rate} kbit/s`);
        s.video = new FfmpegProcess(this.ffmpeg.path, [
            ...H264_INPUT, '-an',
            '-vf', `fps=${Math.min(video.fps, 25)},scale='min(${video.width},iw)':'min(${video.height},ih)'`
                + ':force_original_aspect_ratio=decrease:force_divisible_by=2',
            '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline', '-level:v', '3.1',
            '-pix_fmt', 'yuv420p', '-bf', '0', '-force_key_frames', 'expr:gte(t,n_forced*1)', '-sc_threshold', '0',
            '-x264-params', 'repeat-headers=1',
            '-b:v', `${video.max_bit_rate}k`, '-maxrate', `${video.max_bit_rate}k`, '-bufsize', `${video.max_bit_rate * 2}k`,
            '-payload_type', String(video.pt), '-ssrc', String(s.videoSsrc), '-f', 'rtp', ...srtp(s.request.video, Math.min(video.mtu, 1316)),
        ], 'video', this.log, failed);
        if (this.ffmpeg.audio) {
            s.audio = new FfmpegProcess(this.ffmpeg.path, [
                '-fflags', 'nobuffer', '-probesize', '32', '-analyzeduration', '0', '-f', 'mulaw', '-ar', '8000', '-ac', '1', '-i', 'pipe:0', '-vn',
                '-c:a', 'libfdk_aac', '-profile:a', 'aac_eld', '-flags', '+global_header', '-ar', `${audio.sample_rate}k`, '-ac', '1',
                '-b:a', `${audio.max_bit_rate}k`, '-flush_packets', '1',
                '-payload_type', String(audio.pt), '-ssrc', String(s.audioSsrc), '-f', 'rtp', ...srtp(s.request.audio, 188),
            ], 'audio', this.log);
            this.startTalk(s, audio.pt, key(s.request.audio), v6);
        }
        s.lastSeen = Date.now();
        s.watchdog = setInterval(() => {
            if (Date.now() - s.lastSeen > PHONE_GONE_MS) {
                this.log.info('il telefono non risponde più: chiudo il video');
                this.close(id, true);
            }
        }, 5000);
        const media = this.plant.media;
        const mine = this.panel
            ? this.plant.currentPanel === this.panel
            : this.plant.panels.length <= 1 || this.plant.currentPanel === this.plant.panels[0].gid;
        if (media && mine) {
            this.attach(s, media);
        }
        // The answer goes out at once: calling the panel takes a few seconds.
        callback();
        this.plant.openView(s, this.panel).catch((e) => {
            this.log.warn(`video non disponibile: ${errText(e)}`);
            this.close(id, true);
        });
    }
    startTalk(s, pt, key, v6) {
        const ip = v6 ? 'IP6 ::' : 'IP4 0.0.0.0';
        const talk = new FfmpegProcess(this.ffmpeg.path, [
            '-protocol_whitelist', 'pipe,udp,rtp,crypto,data', '-fflags', 'nobuffer', '-flags', 'low_delay',
            '-probesize', '32', '-analyzeduration', '0', '-c:a', 'libfdk_aac', '-f', 'sdp', '-i', 'pipe:0',
            '-map', '0:a:0', '-ar', '8000', '-ac', '1', '-flush_packets', '1', '-f', 's16le', 'pipe:1',
        ], 'voce', this.log);
        talk.end([
            'v=0', `o=- 0 0 IN ${ip}`, 's=Talk', `c=IN ${ip}`, 't=0 0',
            `m=audio ${s.audioReturnPort} RTP/SAVP ${pt}`, 'a=rtcp-mux', `a=rtpmap:${pt} MPEG4-GENERIC/16000/1`,
            `a=fmtp:${pt} profile-level-id=1;mode=AAC-hbr;sizelength=13;indexlength=3;indexdeltalength=3;config=${ELD_CONFIG}`,
            `a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${key}`, '',
        ].join('\r\n'));
        let odd = Buffer.alloc(0);
        let voiced = 0;
        talk.onData((d) => {
            const all = Buffer.concat([odd, d]);
            const pcm = all.subarray(0, all.length & ~1);
            odd = all.subarray(pcm.length);
            s.lastSeen = Date.now();
            voiced = rms(pcm) >= VOICE_RMS ? voiced + pcm.length : 0;
            if (voiced >= VOICE_BYTES) {
                this.plant.talk();
            }
            this.plant.sendVoice(pcmToUlaw(pcm));
        });
        s.talk = talk;
    }
    attach(s, media) {
        if (!s.video || s.attached === media) {
            return;
        }
        s.detach?.();
        s.attached = media;
        const { video, audio } = s;
        const onVideo = (d) => video.write(d);
        const onAudio = (d) => audio?.write(d);
        media.replay().forEach(onVideo);
        media.on('h264', onVideo);
        media.on('audio', onAudio);
        s.detach = () => {
            media.off('h264', onVideo);
            media.off('audio', onAudio);
        };
    }
    close(id, force) {
        const s = this.sessions.get(id);
        if (!s) {
            return;
        }
        this.sessions.delete(id);
        clearInterval(s.watchdog);
        s.detach?.();
        s.video?.stop();
        s.audio?.stop();
        s.talk?.stop();
        s.rtcp.close();
        this.plant.closeView(s);
        if (force) {
            this.controller.forceStopStreamingSession(id);
        }
    }
    stop() {
        for (const id of [...this.sessions.keys()]) {
            this.close(id, false);
        }
    }
}
