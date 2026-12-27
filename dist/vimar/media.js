/** The media of one SIP dialog: RTP/SRTP sockets, STUN punching, audio pacing, H.264 out. */
import { createSocket } from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { ALAW_SILENCE, ULAW_SILENCE, alawToUlaw, ulawToAlaw } from './g711.js';
import { H264Depacketizer, ReorderBuffer } from './rtp.js';
import { spropNals, usable } from './sdp.js';
import { SrtpContext, rtpHeaderLength } from './srtp.js';
import { errText } from './redact.js';
const FRAME = 160; // 20 ms of G.711
const FRAME_MS = 20;
const TX_MAX = FRAME * 15;
const RX_MAX = FRAME * 15;
const GOP_MAX_BYTES = 3_000_000;
const START_CODE = Buffer.from([0, 0, 0, 1]);
/** An access unit delimiter after each picture lets the decoder start on it without waiting for the next. */
export const AUD = Buffer.from([0, 0, 0, 1, 9, 0xf0]);
function bind() {
    return new Promise((resolve, reject) => {
        const s = createSocket('udp4');
        s.once('error', reject);
        s.bind(0, () => {
            s.off('error', reject);
            s.on('error', () => undefined);
            try {
                s.setRecvBufferSize(1 << 20);
            }
            catch {
                // a smaller buffer still works
            }
            resolve(s);
        });
    });
}
export class MediaSession extends EventEmitter {
    audio;
    video;
    log;
    closed = false;
    hasPicture = false;
    local;
    txEnabled = false;
    txQueue = Buffer.alloc(0);
    rxQueue = Buffer.alloc(0);
    ssrc = randomBytes(4).readUInt32BE();
    sent = 0;
    seq = randomBytes(2).readUInt16BE() & 0x7fff;
    ts = randomBytes(4).readUInt32BE();
    audioPt = 0;
    videoPts = new Set();
    ticker;
    stun;
    sps;
    pps;
    gop = [];
    gopBytes = 0;
    idrOpen = false;
    videoIn = new ReorderBuffer(300, (p, gap) => {
        this.depay.push(this.payload(p), gap);
        if (p[1] & 0x80) {
            this.idrOpen = false;
            if (this.hasPicture) {
                this.push(AUD);
            }
        }
    });
    audioIn = new ReorderBuffer(60, (p) => this.onAudio(p));
    depay = new H264Depacketizer((n) => this.onNal(n));
    constructor(audio, video, log) {
        super();
        this.audio = audio;
        this.video = video;
        this.log = log;
        this.setMaxListeners(30);
        audio.socket.on('message', (d, r) => this.receive(audio, d, r.address, this.audioIn));
        video.socket.on('message', (d, r) => this.receive(video, d, r.address, this.videoIn));
    }
    static async open(log) {
        const line = (socket) => ({ socket, secure: false, packets: 0, rejected: 0 });
        const a = await bind();
        try {
            return new MediaSession(line(a), line(await bind()), log);
        }
        catch (e) {
            a.close();
            throw e;
        }
    }
    get audioPort() {
        return this.audio.socket.address().port;
    }
    get videoPort() {
        return this.video.socket.address().port;
    }
    /** Parameter sets known from an earlier call, for a stream whose first ones got lost. */
    seedParameterSets(sps, pps) {
        this.sps ??= sps;
        this.pps ??= pps;
    }
    /** Points the sockets at the peer. Called before the ACK/183, so that the first pictures are not lost. */
    start(local, remote) {
        if (this.closed) {
            return;
        }
        this.local = local;
        this.setup(this.audio, local.audio, remote.audio);
        this.setup(this.video, local.video, remote.video);
        this.videoPts = new Set((remote.video?.fmts ?? [])
            .filter((f) => /^H264\//i.test(remote.video.rtpmap.get(f) ?? '')).map(Number));
        const codec = remote.audio?.fmts.find((f) => f === '0' || f === '8');
        this.audioPt = codec === '8' ? 8 : 0;
        const [sps, pps] = spropNals(remote.video);
        if (sps && pps) {
            this.sps = sps;
            this.pps = pps;
        }
        const punch = () => {
            for (const l of [this.audio, this.video]) {
                if (l.remote) {
                    const req = Buffer.alloc(20);
                    req.writeUInt16BE(1, 0);
                    req.writeUInt32BE(0x2112a442, 4);
                    randomBytes(12).copy(req, 8);
                    this.sendTo(l, req);
                }
            }
        };
        punch();
        clearInterval(this.stun);
        this.stun = setInterval(punch, 15_000);
        if (!this.ticker) {
            this.tick(performance.now());
        }
    }
    setup(line, local, remote) {
        if (!local.live || !usable(remote)) {
            line.remote = undefined;
            return;
        }
        line.remote = { ip: remote.ip, port: remote.port };
        line.secure = remote.secure;
        if (remote.secure) {
            line.rx = new SrtpContext(remote.crypto.key, remote.crypto.suite);
            line.tx = local.key ? (line.tx ?? new SrtpContext(local.key, local.suite)) : undefined;
        }
        else {
            line.rx = line.tx = undefined;
        }
    }
    enableTx() {
        this.txEnabled = true;
    }
    /** PCMU towards the panel. Kept short: old voice is dropped rather than delayed. */
    sendAudio(ulaw) {
        if (this.txEnabled) {
            this.txQueue = Buffer.concat([this.txQueue, ulaw]).subarray(-TX_MAX);
        }
    }
    /** What a decoder joining now needs: parameter sets and the current group of pictures. */
    replay() {
        return this.gop.length ? [...this.gop] : [];
    }
    /** Counts only: safe for the logs. */
    stats() {
        return `audio ${this.audio.packets} pacchetti (${this.audio.rejected} scartati, ${this.sent} inviati), `
            + `video ${this.video.packets} pacchetti (${this.video.rejected} scartati)`;
    }
    receive(line, data, from, out) {
        if (this.closed || !line.remote || data.length < 12 || (data[0] & 0xc0) !== 0x80) {
            return; // STUN answers and anything else that is not RTP
        }
        const pt = data[1] & 0x7f;
        if (pt >= 72 && pt <= 76) {
            return; // RTCP
        }
        let rtp = data;
        if (line.secure) {
            rtp = line.rx?.unprotect(data) ?? null;
        }
        else if (from !== line.remote.ip) {
            rtp = null; // plain RTP is taken only from the call's own address
        }
        if (!rtp) {
            line.rejected++;
            return;
        }
        if (line.packets++ === 0 && line === this.video) {
            this.emit('firstPacket');
        }
        if (line === this.video && this.videoPts.size && !this.videoPts.has(pt)) {
            return;
        }
        out.push(rtp);
    }
    payload(p) {
        const end = p[0] & 0x20 ? p.length - p[p.length - 1] : p.length;
        return p.subarray(Math.min(rtpHeaderLength(p), end), end);
    }
    onAudio(p) {
        const pt = p[1] & 0x7f;
        if (pt !== 0 && pt !== 8) {
            return; // telephone-event
        }
        const d = this.payload(p);
        this.rxQueue = Buffer.concat([this.rxQueue, pt === 8 ? alawToUlaw(d) : d]).subarray(-RX_MAX);
    }
    onNal(nal) {
        const type = nal[0] & 0x1f;
        if (type === 7 || type === 8) {
            const old = type === 7 ? this.sps : this.pps;
            if (type === 7) {
                this.sps = Buffer.from(nal);
            }
            else {
                this.pps = Buffer.from(nal);
            }
            if (this.sps && this.pps && !old?.equals(nal)) {
                this.emit('parameterSets', this.sps, this.pps);
            }
            return; // sent in front of every keyframe instead
        }
        if (type === 5) {
            if (!this.sps || !this.pps) {
                return;
            }
            // A picture may come in several slices: only the first one starts a new group.
            if (!this.idrOpen) {
                this.idrOpen = true;
                this.gop = [];
                this.gopBytes = 0;
                this.push(Buffer.concat([START_CODE, this.sps, START_CODE, this.pps]));
            }
            this.push(Buffer.concat([START_CODE, nal]));
            if (!this.hasPicture) {
                this.hasPicture = true;
                this.emit('picture');
            }
        }
        else if (type === 1) {
            this.idrOpen = false;
            if (this.hasPicture) {
                this.push(Buffer.concat([START_CODE, nal]));
            }
        }
    }
    push(data) {
        if (this.gopBytes < GOP_MAX_BYTES) {
            this.gop.push(data);
            this.gopBytes += data.length;
        }
        this.emit('h264', data);
    }
    tick(due) {
        // Catches up after a busy event loop, at most 5 frames at a time.
        let n = 0;
        while (due <= performance.now() && n++ < 5) {
            this.frame();
            due += FRAME_MS;
        }
        due = Math.max(due, performance.now() - FRAME_MS);
        this.ticker = setTimeout(() => this.tick(due), Math.max(1, due - performance.now()));
    }
    frame() {
        const silence = Buffer.alloc(FRAME, ULAW_SILENCE);
        const take = (q) => (q.length >= FRAME ? [q.subarray(0, FRAME), q.subarray(FRAME)] : [silence, q]);
        let heard;
        [heard, this.rxQueue] = take(this.rxQueue);
        this.emit('audio', heard);
        const line = this.audio;
        if (!this.txEnabled || !line.remote || (line.secure && !line.tx)) {
            return; // never in the clear towards a peer that negotiated SRTP
        }
        let voice;
        [voice, this.txQueue] = take(this.txQueue);
        if (this.audioPt === 8) {
            voice = voice === silence ? Buffer.alloc(FRAME, ALAW_SILENCE) : ulawToAlaw(voice);
        }
        const rtp = Buffer.alloc(12 + FRAME);
        rtp[0] = 0x80;
        rtp[1] = this.audioPt;
        rtp.writeUInt16BE(this.seq, 2);
        rtp.writeUInt32BE(this.ts, 4);
        rtp.writeUInt32BE(this.ssrc, 8);
        voice.copy(rtp, 12);
        this.seq = (this.seq + 1) & 0xffff;
        this.ts = (this.ts + FRAME) >>> 0;
        this.sent++;
        this.sendTo(line, line.tx ? line.tx.protect(rtp) : rtp);
    }
    sendTo(line, data) {
        line.socket.send(data, line.remote.port, line.remote.ip, (e) => {
            if (e && !this.closed) {
                this.log.debug(`invio media non riuscito: ${errText(e)}`);
            }
        });
    }
    close() {
        if (this.closed) {
            return;
        }
        this.closed = true;
        clearTimeout(this.ticker);
        clearInterval(this.stun);
        this.videoIn.reset();
        this.audioIn.reset();
        this.audio.socket.close();
        this.video.socket.close();
        this.emit('close');
        this.removeAllListeners();
    }
}
