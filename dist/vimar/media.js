/** The media of one SIP dialog: RTP/SRTP sockets, STUN punching, audio pacing, H.264 out. */
import { createSocket } from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { ALAW_SILENCE, ULAW_SILENCE, alawToUlaw, ulawToAlaw } from './g711.js';
import { frameNum, readSps } from './h264.js';
import { buildRtcp } from './rtcp.js';
import { H264Depacketizer, ReorderBuffer } from './rtp.js';
import { spropNals, usable } from './sdp.js';
import { SrtpContext, rtpHeaderLength } from './srtp.js';
import { errText } from './redact.js';
const FRAME = 160; // 20 ms of G.711
const FRAME_MS = 20;
const TX_MAX = FRAME * 15;
const RX_MAX = FRAME * 15;
const GOP_MAX_BYTES = 3_000_000;
/** Reception report to the panel. */
const REPORT_MS = 2000;
/** A keyframe is asked for when none came this long after the first packet, and then at most this often. */
const PLI_FIRST_MS = 700;
const PLI_EVERY_MS = 1000;
/** The relay reorders by up to 34 ms: what is missing after this is worth asking for. */
const NACK_AFTER_MS = 40;
/** The previous keyframe stands in for a damaged one while it is this fresh: one group of pictures. */
const STAND_IN_MS = 4500;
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
    /** Keyframe that came before its parameter sets. */
    early = [];
    /** Last keyframe received whole, one buffer per slice. */
    whole = { at: -Infinity, nals: [] };
    firstVideoAt = 0;
    nals = { idr: 0, damagedIdr: 0, lostIdr: 0, p: 0, damagedP: 0, sps: 0, pps: 0, other: 0 };
    /** When each keyframe came (ms since the first packet), '!' for a damaged one. */
    keyTimes = [];
    spsInfo;
    lastFrameNum = 0;
    /** `videoIn.lost` at the last picture. */
    lostBefore = 0;
    videoSsrc = 0;
    videoTop = 0;
    reported = { top: 0, lost: 0 };
    report;
    pliAt = -Infinity;
    asked = { pli: 0, nack: 0, back: 0 };
    nacked = new Set();
    absent = new Set();
    nackTimer;
    rtcpHeard = 0;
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
    depay = new H264Depacketizer((n, damaged) => this.onNal(n, damaged), (type) => {
        if (type === 5) {
            this.nals.lostIdr++;
            this.lastFrameNum = 0;
            this.keyTimes.push(`${this.sinceFirst()}?`);
            this.standIn();
        }
    });
    constructor(audio, video, log) {
        super();
        this.audio = audio;
        this.video = video;
        this.log = log;
        this.setMaxListeners(30);
        audio.socket.on('message', (d, r) => this.receive(audio, d, r.address, this.audioIn));
        video.socket.on('message', (d, r) => this.receive(video, d, r.address, this.videoIn));
        this.videoIn.missing = (seqs) => this.askAgain(seqs);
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
        this.spsInfo ??= readSps(this.sps);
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
            this.spsInfo = readSps(sps);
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
        clearInterval(this.report);
        this.report = setInterval(() => this.feedback(), REPORT_MS);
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
        line.remote = { ip: remote.ip, port: remote.port, rtcpPort: remote.rtcpPort };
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
        const v = this.videoIn;
        const n = this.nals;
        return `audio ${this.audio.packets} pacchetti (${this.audio.rejected} scartati, ${this.sent} inviati), `
            + `video ${this.video.packets} pacchetti (${this.video.rejected} scartati, ${v.lost} persi, ${v.reordered} fuori ordine, `
            + `${v.late} in ritardo); keyframe ${n.idr} interi, ${n.damagedIdr} danneggiati, ${n.lostIdr} senza inizio, a ms [${this.keyTimes.join(' ')}]; `
            + `P ${n.p} (${n.damagedP} danneggiati), SPS ${n.sps}, PPS ${n.pps}, altri ${n.other}; targa ${this.spsInfo?.text ?? 'senza SPS'}; `
            + `chiesti ${this.asked.pli} keyframe e ${this.asked.nack} pacchetti (${this.asked.back} arrivati), RTCP ricevuti ${this.rtcpHeard}`;
    }
    sinceFirst() {
        return Math.round(performance.now() - this.firstVideoAt);
    }
    // ─── feedback to the panel ──────────────────────────────────────────
    /**
     * Receiver report, with a request when there is one. The 40517 is known to ignore the
     * requests, other panels may not: the counts in `stats` tell which kind this one is.
     */
    feedback(f = {}) {
        const line = this.video;
        if (this.closed || !line.remote || !this.videoSsrc || (line.secure && !line.tx)) {
            return;
        }
        const lost = this.videoIn.lost;
        const expected = this.videoTop - this.reported.top;
        const fraction = expected > 0 ? Math.min(255, Math.floor(((lost - this.reported.lost) * 256) / expected)) : 0;
        this.reported = { top: this.videoTop, lost };
        const rtcp = buildRtcp((this.ssrc + 1) >>> 0, this.videoSsrc, { top: this.videoTop, lost, fraction }, f);
        this.sendTo(line, line.tx ? line.tx.protectRtcp(rtcp) : rtcp, line.remote.rtcpPort);
    }
    askKeyframe() {
        const now = performance.now();
        if (now - this.pliAt >= PLI_EVERY_MS) {
            this.pliAt = now;
            this.asked.pli++;
            this.feedback({ pli: true });
        }
    }
    askAgain(seqs) {
        seqs.forEach((s) => this.absent.add(s));
        this.nackTimer ??= setTimeout(() => {
            this.nackTimer = undefined;
            const list = [...this.absent].slice(0, 64);
            this.absent.clear();
            if (list.length) {
                list.forEach((s) => this.nacked.add(s));
                this.asked.nack += list.length;
                this.feedback({ nack: list });
            }
        }, NACK_AFTER_MS);
    }
    receive(line, data, from, out) {
        if (this.closed || !line.remote || data.length < 12 || (data[0] & 0xc0) !== 0x80) {
            return; // STUN answers and anything else that is not RTP
        }
        const pt = data[1] & 0x7f;
        if (pt >= 72 && pt <= 76) {
            this.rtcpHeard++;
            return;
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
            this.firstVideoAt = performance.now();
            this.emit('firstPacket');
        }
        if (line === this.video && this.videoPts.size && !this.videoPts.has(pt)) {
            return;
        }
        if (line === this.video) {
            this.track(rtp);
        }
        out.push(rtp);
    }
    track(rtp) {
        const seq = rtp.readUInt16BE(2);
        const ssrc = rtp.readUInt32BE(8);
        if (ssrc !== this.videoSsrc) {
            this.videoSsrc = ssrc;
            this.videoTop = seq;
            this.reported = { top: seq - 1, lost: this.videoIn.lost };
        }
        const ahead = ((seq - this.videoTop + 0x8000) & 0xffff) - 0x8000;
        if (ahead > 0 && ahead < 500) {
            this.videoTop += ahead;
        }
        this.absent.delete(seq);
        if (this.nacked.delete(seq)) {
            this.asked.back++; // sent again, or very late
        }
        if (!this.hasPicture && performance.now() - this.firstVideoAt > PLI_FIRST_MS) {
            this.askKeyframe();
        }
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
    onNal(nal, damaged) {
        const type = nal[0] & 0x1f;
        if (type === 7 || type === 8) {
            if (damaged) {
                return;
            }
            this.nals[type === 7 ? 'sps' : 'pps']++;
            const old = type === 7 ? this.sps : this.pps;
            if (type === 7) {
                this.sps = Buffer.from(nal);
                this.spsInfo = readSps(this.sps);
                if (!old?.equals(nal)) {
                    this.whole.nals = []; // of another picture size
                }
            }
            else {
                this.pps = Buffer.from(nal);
            }
            if (this.sps && this.pps && !old?.equals(nal)) {
                this.emit('parameterSets', this.sps, this.pps);
            }
            if (this.sps && this.pps && this.early.length) {
                for (const [n, d] of this.early.splice(0)) {
                    if ((n[0] & 0x1f) === 5) {
                        this.onKeyframe(n, d);
                    }
                    else {
                        this.idrOpen = false;
                        this.push(Buffer.concat([START_CODE, n]));
                    }
                }
            }
            return; // sent in front of every keyframe instead
        }
        if (type === 5) {
            if (!this.sps || !this.pps) {
                this.early.push([Buffer.from(nal), damaged]);
                return;
            }
            this.onKeyframe(nal, damaged);
        }
        else if (type === 1) {
            this.idrOpen = false;
            this.nals[damaged ? 'damagedP' : 'p']++;
            this.checkKeyframeLost(nal);
            if (this.early.length) {
                this.early.push([Buffer.from(nal), damaged]); // the group goes on: it is decoded when the parameter sets come
                this.early.splice(200);
            }
            else if (this.hasPicture) {
                this.push(Buffer.concat([START_CODE, nal]));
            }
        }
        else {
            this.nals.other++;
        }
    }
    /** After a hole, a frame_num that has gone back means that a whole keyframe was in it. */
    checkKeyframeLost(slice) {
        const bits = this.spsInfo?.frameNumBits ?? 0;
        if (!bits) {
            return;
        }
        const n = frameNum(slice, bits);
        const back = (n - this.lastFrameNum + (1 << bits)) % (1 << bits) >= 1 << (bits - 1);
        if (back && this.videoIn.lost !== this.lostBefore && this.hasPicture) {
            this.nals.lostIdr++;
            this.keyTimes.push(`${this.sinceFirst()}?`);
            this.standIn();
            this.idrOpen = false;
            this.push(AUD);
        }
        this.lastFrameNum = n;
        this.lostBefore = this.videoIn.lost;
    }
    onKeyframe(nal, damaged) {
        // A picture may come in several slices: only the first one starts a new group.
        const first = !this.idrOpen;
        this.lastFrameNum = 0;
        this.lostBefore = this.videoIn.lost;
        this.nals[damaged ? 'damagedIdr' : 'idr']++;
        if (first) {
            this.keyTimes.push(`${this.sinceFirst()}${damaged ? '!' : ''}`);
        }
        if (damaged) {
            this.askKeyframe();
            if (first && performance.now() - this.whole.at < STAND_IN_MS && this.standIn()) {
                return;
            }
        }
        else {
            if (first) {
                this.whole = { at: performance.now(), nals: [] };
            }
            this.whole.nals.push(Buffer.from(nal));
        }
        this.openGroup(damaged);
        this.push(Buffer.concat([START_CODE, nal]), damaged);
        if (!this.hasPicture) {
            this.hasPicture = true;
            this.emit('picture', damaged);
        }
    }
    openGroup(damaged) {
        if (!this.idrOpen) {
            this.idrOpen = true;
            this.gop = [];
            this.gopBytes = 0;
            this.push(Buffer.concat([START_CODE, this.sps, START_CODE, this.pps]), damaged);
        }
    }
    /**
     * A keyframe is lost: the previous one takes its place. Without any, the pictures
     * that follow count from zero again and the decoder takes them for old ones: it shows
     * nothing until the next keyframe, 3 s of frozen video for a single lost packet.
     */
    standIn() {
        if (!this.whole.nals.length || !this.sps || !this.pps || this.idrOpen) {
            this.askKeyframe();
            return false;
        }
        this.openGroup(true);
        this.whole.nals.forEach((n) => this.push(Buffer.concat([START_CODE, n]), true));
        this.askKeyframe();
        return true;
    }
    push(data, damaged = false) {
        if (this.gopBytes < GOP_MAX_BYTES) {
            this.gop.push(data);
            this.gopBytes += data.length;
        }
        this.emit('h264', data, damaged);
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
    sendTo(line, data, port = line.remote.port) {
        line.socket.send(data, port, line.remote.ip, (e) => {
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
        clearInterval(this.report);
        clearTimeout(this.nackTimer);
        this.videoIn.reset();
        this.audioIn.reset();
        this.audio.socket.close();
        this.video.socket.close();
        this.emit('close');
        this.removeAllListeners();
    }
}
