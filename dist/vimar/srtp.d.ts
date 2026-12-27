export declare const SUITES: Record<string, number>;
export declare function rtpHeaderLength(p: Buffer): number;
export declare class SrtpContext {
    private readonly tagLen;
    private readonly cipherKey;
    private readonly authKey;
    private readonly salt;
    private readonly tx;
    private readonly rx;
    private readonly rtcp;
    private rtcpIndex;
    constructor(keyB64: string, suite?: string);
    private tag;
    private crypt;
    /** Index nearest to the last good one of the stream (RFC 3711 3.3.1). */
    private static estimate;
    protect(rtp: Buffer): Buffer;
    /** SRTCP (RFC 3711 3.4). Its authentication tag is 80 bits long with both suites. */
    protectRtcp(rtcp: Buffer): Buffer;
    /** Plain RTCP, or null when it does not authenticate. */
    unprotectRtcp(srtcp: Buffer): Buffer | null;
    /** Plain RTP, or null when the packet does not authenticate or is a replay. */
    unprotect(srtp: Buffer): Buffer | null;
    /** Replay window. Called after authentication, so a forged packet never moves it. */
    private fresh;
}
