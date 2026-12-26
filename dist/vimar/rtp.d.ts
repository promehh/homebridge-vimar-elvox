/** RTP receive side: reordering and H.264 depacketisation (RFC 6184). */
/** The cloud relay reorders packets: hold the late ones' successors for a moment. */
export declare class ReorderBuffer {
    private readonly holdMs;
    private readonly out;
    private next;
    private ssrc;
    private held;
    private timer?;
    private strays;
    /** `out(packet, gap)`: gap is true when packets before this one were lost. */
    constructor(holdMs: number, out: (packet: Buffer, gap: boolean) => void);
    push(p: Buffer): void;
    private deliver;
    private drain;
    /** The missing packet is not coming: go on from the oldest one held. */
    private skip;
    reset(): void;
}
export declare class H264Depacketizer {
    private readonly nal;
    private fragments;
    private size;
    constructor(nal: (nal: Buffer) => void);
    push(payload: Buffer, gap: boolean): void;
}
