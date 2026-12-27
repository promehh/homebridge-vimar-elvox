import { EventEmitter } from 'node:events';
import { type LocalSdp, type Sdp } from './sdp.js';
import { type Log } from './redact.js';
/** An access unit delimiter after each picture lets the decoder start on it without waiting for the next. */
export declare const AUD: Buffer<ArrayBuffer>;
export interface MediaEvents {
    /** H.264 Annex B bytes, and whether they are part of a damaged keyframe or stand in for one. */
    h264: [Buffer, boolean];
    /** 20 ms of PCMU from the panel, always at an even pace (silence when nothing comes). */
    audio: [Buffer];
    /** First video packet of the call. */
    firstPacket: [];
    /** First decodable picture of the call, and whether it is damaged. */
    picture: [boolean];
    /** New parameter sets of this panel. */
    parameterSets: [Buffer, Buffer];
    close: [];
}
export declare class MediaSession extends EventEmitter<MediaEvents> {
    private readonly audio;
    private readonly video;
    private readonly log;
    closed: boolean;
    hasPicture: boolean;
    local?: LocalSdp;
    private txEnabled;
    private txQueue;
    private rxQueue;
    private readonly ssrc;
    private sent;
    private seq;
    private ts;
    private audioPt;
    private videoPts;
    private ticker?;
    private stun?;
    private sps?;
    private pps?;
    private gop;
    private gopBytes;
    private idrOpen;
    /** Keyframe that came before its parameter sets. */
    private early;
    /** Last keyframe received whole, one buffer per slice. */
    private whole;
    private firstVideoAt;
    private readonly nals;
    /** When each keyframe came (ms since the first packet), '!' for a damaged one. */
    private readonly keyTimes;
    private spsInfo?;
    private lastFrameNum;
    /** `videoIn.lost` at the last picture. */
    private lostBefore;
    private videoSsrc;
    private videoTop;
    private reported;
    private report?;
    private pliAt;
    private asked;
    private readonly nacked;
    private readonly absent;
    private nackTimer?;
    private rtcpHeard;
    private readonly videoIn;
    private readonly audioIn;
    private readonly depay;
    private constructor();
    static open(log: Log): Promise<MediaSession>;
    get audioPort(): number;
    get videoPort(): number;
    /** Parameter sets known from an earlier call, for a stream whose first ones got lost. */
    seedParameterSets(sps: Buffer, pps: Buffer): void;
    /** Points the sockets at the peer. Called before the ACK/183, so that the first pictures are not lost. */
    start(local: LocalSdp, remote: Sdp): void;
    private setup;
    enableTx(): void;
    /** PCMU towards the panel. Kept short: old voice is dropped rather than delayed. */
    sendAudio(ulaw: Buffer): void;
    /** What a decoder joining now needs: parameter sets and the current group of pictures. */
    replay(): Buffer[];
    /** Counts only: safe for the logs. */
    stats(): string;
    private sinceFirst;
    /**
     * Receiver report, with a request when there is one. The 40517 is known to ignore the
     * requests, other panels may not: the counts in `stats` tell which kind this one is.
     */
    private feedback;
    private askKeyframe;
    private askAgain;
    private receive;
    private track;
    private payload;
    private onAudio;
    private onNal;
    /** After a hole, a frame_num that has gone back means that a whole keyframe was in it. */
    private checkKeyframeLost;
    private onKeyframe;
    private openGroup;
    /**
     * A keyframe is lost: the previous one takes its place. Without any, the pictures
     * that follow count from zero again and the decoder takes them for old ones: it shows
     * nothing until the next keyframe, 3 s of frozen video for a single lost packet.
     */
    private standIn;
    private push;
    private tick;
    private frame;
    private sendTo;
    close(): void;
}
