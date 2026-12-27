/** RTP receive side: reordering and H.264 depacketisation (RFC 6184). */
/** Signed distance b - a between 16-bit sequence numbers. */
const dist = (a, b) => ((b - a + 0x8000) & 0xffff) - 0x8000;
/** At the start of a stream, time to find out which packet is the first one. */
const OPENING_MS = 40;
const HELD_MAX = 400;
/** The cloud relay reorders packets: hold the late ones' successors for a moment. */
export class ReorderBuffer {
    holdMs;
    out;
    next = -1;
    /** Newest number seen. */
    top = 0;
    opening = false;
    ssrc = -1;
    held = new Map();
    /** When each packet held came, oldest first. */
    arrived = new Map();
    timer;
    strays = 0;
    /** Packets that never came, that came out of order, that came after we had given them up. */
    lost = 0;
    reordered = 0;
    late = 0;
    /** Told the sequence numbers missing as soon as a hole shows. */
    missing;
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
            this.opening = true;
            this.timer = setTimeout(() => this.begin(), Math.min(OPENING_MS, this.holdMs));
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
        if (this.opening) {
            // The first packet to come is not always the first one sent: the lowest number wins.
            if (d < 0) {
                this.next = seq;
            }
            this.hold(seq, p);
            return;
        }
        if (d < 0) {
            this.late++;
            return;
        }
        if (d === 0) {
            this.deliver(p, false);
            this.drain();
            return;
        }
        if (!this.held.has(seq)) {
            this.reordered++;
            if (dist(this.top, seq) > 1) {
                this.missing?.(Array.from({ length: Math.min(dist(this.top, seq) - 1, 64) }, (_, i) => (seq - 1 - i) & 0xffff));
            }
        }
        this.hold(seq, p);
        this.top = dist(this.top, seq) > 0 ? seq : this.top;
        if (this.held.size > HELD_MAX) {
            this.skip();
        }
        else if (!this.timer) {
            this.arm();
        }
    }
    begin() {
        this.opening = false;
        this.timer = undefined;
        this.top = (this.next - 1) & 0xffff;
        this.drain();
        this.arm();
    }
    deliver(p, gap) {
        const seq = p.readUInt16BE(2);
        this.next = (seq + 1) & 0xffff;
        if (dist(this.top, seq) > 0 || Math.abs(dist(this.top, seq)) > 500) {
            this.top = seq;
        }
        this.out(p, gap);
    }
    drain() {
        for (let p = this.held.get(this.next); p; p = this.held.get(this.next)) {
            this.drop(this.next);
            this.deliver(p, false);
        }
        if (!this.held.size) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
    }
    hold(seq, p) {
        if (!this.held.has(seq)) {
            this.held.set(seq, p);
            this.arrived.set(seq, performance.now());
        }
    }
    arm() {
        clearTimeout(this.timer);
        this.timer = undefined;
        const oldest = this.arrived.values().next().value;
        if (oldest !== undefined) {
            this.timer = setTimeout(() => this.skip(), Math.max(1, this.holdMs - (performance.now() - oldest)));
        }
    }
    /**
     * The missing packets are not coming: go on without them. What counts is how long the
     * packets behind the hole have waited, not the hole: many losses in a row cost one wait,
     * not one each, or the delay would pile up faster than the video goes by.
     */
    skip() {
        for (;;) {
            const oldest = this.arrived.values().next().value;
            if (oldest === undefined || (this.held.size <= HELD_MAX && performance.now() - oldest < this.holdMs - 1)) {
                break;
            }
            let first = -1;
            for (const s of this.held.keys()) {
                if (first < 0 || dist(this.next, s) < dist(this.next, first)) {
                    first = s;
                }
            }
            this.lost += dist(this.next, first);
            const p = this.held.get(first);
            this.drop(first);
            this.deliver(p, true);
            this.drain();
        }
        this.arm();
    }
    drop(seq) {
        this.held.delete(seq);
        this.arrived.delete(seq);
    }
    reset() {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.held.clear();
        this.arrived.clear();
        this.opening = false;
        this.next = -1;
        this.strays = 0;
    }
}
export class H264Depacketizer {
    nal;
    headless;
    fragments = [];
    size = 0;
    /** No start of a NAL since the stream began or packets were lost. */
    hole = true;
    /** Type of the NAL already given out up to the hole: its other pieces are not news. */
    cut = 0;
    /**
     * `damaged`: the end of the NAL is missing. A decoder still shows what is there,
     * while a missing keyframe can stop it until the next one. `headless(type)`: the
     * start is missing, and nothing can be made of the rest.
     */
    constructor(nal, headless) {
        this.nal = nal;
        this.headless = headless;
    }
    flush(damaged) {
        const f = this.fragments;
        this.fragments = [];
        if (f.length > 1) {
            this.nal(Buffer.concat(f), damaged);
        }
    }
    push(payload, gap) {
        if (gap) {
            if (this.fragments.length) {
                this.cut = this.fragments[0][0] & 0x1f;
            }
            this.flush(true); // up to the hole: what follows it cannot be decoded
            this.hole = true;
        }
        if (!payload.length) {
            return;
        }
        const type = payload[0] & 0x1f;
        if (type >= 1 && type <= 23) {
            this.fragments = [];
            this.hole = false;
            this.cut = 0;
            this.nal(payload, false);
        }
        else if (type === 24) {
            this.hole = false;
            for (let off = 1; off + 2 <= payload.length;) {
                const n = payload.readUInt16BE(off);
                off += 2;
                if (!n || off + n > payload.length) {
                    break;
                }
                this.nal(payload.subarray(off, off + n), false);
                off += n;
            }
        }
        else if (type === 28 && payload.length > 2) {
            const fu = payload[1];
            if (fu & 0x80) {
                this.hole = false;
                this.cut = 0;
                this.fragments = [Buffer.from([(payload[0] & 0xe0) | (fu & 0x1f)])];
                this.size = 0;
            }
            else if (!this.fragments.length) {
                if (this.hole) {
                    this.hole = false;
                    if ((fu & 0x1f) !== this.cut) {
                        this.headless?.(fu & 0x1f);
                    }
                }
                return;
            }
            this.size += payload.length;
            if (this.size > 2_000_000) {
                this.fragments = [];
                return;
            }
            this.fragments.push(payload.subarray(2));
            if (fu & 0x40) {
                this.flush(false);
            }
        }
    }
}
