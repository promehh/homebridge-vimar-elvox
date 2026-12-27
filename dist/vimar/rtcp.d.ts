/** What a receiver of video says back to the sender (RFC 3550, RFC 4585). */
export interface Reception {
    /** Highest sequence number received, with the wraps in the upper 16 bits. */
    top: number;
    /** Packets lost since the start, and share lost since the last report (0-255). */
    lost: number;
    fraction: number;
}
export interface Feedback {
    /** Ask for a keyframe. */
    pli?: boolean;
    /** Ask for these packets again. */
    nack?: number[];
}
/** Receiver report plus SDES, then the requests: a compound packet always starts this way. */
export declare function buildRtcp(own: number, sender: number, r: Reception, f?: Feedback): Buffer;
