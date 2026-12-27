export interface MediaLine {
    media: string;
    port: number;
    proto: string;
    fmts: string[];
    secure: boolean;
    ip: string;
    /** Where the peer takes RTCP. */
    rtcpPort: number;
    rtpmap: Map<string, string>;
    fmtp: Map<string, string>;
    crypto?: {
        tag: string;
        suite: string;
        key: string;
    };
}
export interface Sdp {
    conn: string;
    lines: MediaLine[];
    audio?: MediaLine;
    video?: MediaLine;
}
export interface LocalLine {
    /** Our SRTP key for this line, undefined for plain RTP. */
    key?: string;
    suite?: string;
    live: boolean;
}
export interface LocalSdp {
    text: string;
    audio: LocalLine;
    video: LocalLine;
}
export declare function parseSdp(text: string): Sdp;
/** Whether a line carries media we can use. */
export declare function usable(l: MediaLine | undefined): l is MediaLine;
/** base64 of sprop-parameter-sets, when the peer gives them in the SDP. */
export declare function spropNals(video?: MediaLine): Buffer[];
export interface BuildOptions {
    ip: string;
    audioPort: number;
    videoPort: number;
    /** b=AS of the video line, kbit/s. */
    videoKbps: number;
    srtp: boolean;
    /** Keys already in use, kept when answering a re-INVITE. */
    reuse?: LocalSdp;
}
/** Our offer (no `offer`), or the answer that mirrors each m-line of `offer`. */
export declare function buildSdp(o: BuildOptions, offer?: Sdp): LocalSdp;
