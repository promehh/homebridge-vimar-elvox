/** RTP receive side: reordering and H.264 depacketisation (RFC 6184). */
/** The cloud relay reorders packets: hold the late ones' successors for a moment. */
export declare class ReorderBuffer {
    private readonly holdMs;
    private readonly out;
    private next;
    /** Newest number seen. */
    private top;
    private opening;
    private ssrc;
    private held;
    /** When each packet held came, oldest first. */
    private arrived;
    private timer?;
    private strays;
    /** Packets that never came, that came out of order, that came after we had given them up. */
    lost: number;
    reordered: number;
    late: number;
    /** Told the sequence numbers missing as soon as a hole shows. */
    missing?: (seqs: number[]) => void;
    /** `out(packet, gap)`: gap is true when packets before this one were lost. */
    constructor(holdMs: number, out: (packet: Buffer, gap: boolean) => void);
    push(p: Buffer): void;
    private begin;
    private deliver;
    private drain;
    private hold;
    private arm;
    /**
     * The missing packets are not coming: go on without them. What counts is how long the
     * packets behind the hole have waited, not the hole: many losses in a row cost one wait,
     * not one each, or the delay would pile up faster than the video goes by.
     */
    private skip;
    private drop;
    reset(): void;
}
export declare class H264Depacketizer {
    private readonly nal;
    private readonly headless?;
    private fragments;
    private size;
    /** No start of a NAL since the stream began or packets were lost. */
    private hole;
    /** Type of the NAL already given out up to the hole: its other pieces are not news. */
    private cut;
    /**
     * `damaged`: the end of the NAL is missing. A decoder still shows what is there,
     * while a missing keyframe can stop it until the next one. `headless(type)`: the
     * start is missing, and nothing can be made of the rest.
     */
    constructor(nal: (nal: Buffer, damaged: boolean) => void, headless?: ((type: number) => void) | undefined);
    private flush;
    push(payload: Buffer, gap: boolean): void;
}
