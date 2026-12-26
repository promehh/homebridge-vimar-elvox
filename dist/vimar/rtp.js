/** RTP receive side: reordering and H.264 depacketisation (RFC 6184). */
/** Signed distance b - a between 16-bit sequence numbers. */
const dist = (a, b) => ((b - a + 0x8000) & 0xffff) - 0x8000;
/** The cloud relay reorders packets: hold the late ones' successors for a moment. */
export class ReorderBuffer {
    holdMs;
    out;
    next = -1;
    ssrc = -1;
    held = new Map();
    timer;
    strays = 0;
    /** `out(packet, gap)`: gap is true when packets before this one were lost. */
    constructor(holdMs, out) {
        this.holdMs = holdMs;
        this.out = out;
    }
    push(p) {
        const seq = p.readUInt16BE(2);
        const ssrc = p.readUInt32BE(8);
        if (ssrc !== this.ssrc || this.next < 0) {
            this.reset();
            this.ssrc = ssrc;
            this.next = seq;
        }
        const d = dist(this.next, seq);
        if (Math.abs(d) > 500) {
            // One stray far away is dropped; a run of them is a sender that restarted its numbering.
            if (++this.strays < 4) {
                return;
            }
            this.reset();
            this.next = seq;
            this.deliver(p, true);
            return;
        }
        this.strays = 0;
        if (d < 0) {
            return;
        }
        if (d === 0) {
            this.deliver(p, false);
            this.drain();
            return;
        }
        this.held.set(seq, p);
        if (this.held.size > 400) {
            this.skip();
        }
        else {
            this.timer ??= setTimeout(() => this.skip(), this.holdMs);
        }
    }
    deliver(p, gap) {
        this.next = (p.readUInt16BE(2) + 1) & 0xffff;
        this.out(p, gap);
    }
    drain() {
        for (let p = this.held.get(this.next); p; p = this.held.get(this.next)) {
            this.held.delete(this.next);
            this.deliver(p, false);
        }
        if (!this.held.size) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
    }
    /** The missing packet is not coming: go on from the oldest one held. */
    skip() {
        clearTimeout(this.timer);
        this.timer = undefined;
        let first = -1;
        for (const s of this.held.keys()) {
            if (first < 0 || dist(this.next, s) < dist(this.next, first)) {
                first = s;
            }
        }
        if (first < 0) {
            return;
        }
        const p = this.held.get(first);
        this.held.delete(first);
        this.deliver(p, true);
        this.drain();
        if (this.held.size) {
            this.timer = setTimeout(() => this.skip(), this.holdMs);
        }
    }
    reset() {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.held.clear();
        this.next = -1;
        this.strays = 0;
    }
}
export class H264Depacketizer {
    nal;
    fragments = [];
    size = 0;
    constructor(nal) {
        this.nal = nal;
    }
    push(payload, gap) {
        if (gap) {
            this.fragments = []; // a NAL with a hole is never passed on
        }
        if (!payload.length) {
            return;
        }
        const type = payload[0] & 0x1f;
        if (type >= 1 && type <= 23) {
            this.fragments = [];
            this.nal(payload);
        }
        else if (type === 24) {
            for (let off = 1; off + 2 <= payload.length;) {
                const n = payload.readUInt16BE(off);
                off += 2;
                if (!n || off + n > payload.length) {
                    break;
                }
                this.nal(payload.subarray(off, off + n));
                off += n;
            }
        }
        else if (type === 28 && payload.length > 2) {
            const fu = payload[1];
            if (fu & 0x80) {
                this.fragments = [Buffer.from([(payload[0] & 0xe0) | (fu & 0x1f)])];
                this.size = 0;
            }
            else if (!this.fragments.length) {
                return;
            }
            this.size += payload.length;
            if (this.size > 2_000_000) {
                this.fragments = [];
                return;
            }
            this.fragments.push(payload.subarray(2));
            if (fu & 0x40) {
                this.nal(Buffer.concat(this.fragments));
                this.fragments = [];
            }
        }
    }
}
