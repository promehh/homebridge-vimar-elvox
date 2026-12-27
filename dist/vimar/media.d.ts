import { EventEmitter } from 'node:events';
import { type LocalSdp, type Sdp } from './sdp.js';
import { type Log } from './redact.js';
/** An access unit delimiter after each picture lets the decoder start on it without waiting for the next. */
export declare const AUD: Buffer<ArrayBuffer>;
export interface MediaEvents {
    /** H.264 Annex B bytes. */
    h264: [Buffer];
    /** 20 ms of PCMU from the panel, always at an even pace (silence when nothing comes). */
    audio: [Buffer];
    /** First video packet of the call. */
    firstPacket: [];
    /** First decodable picture of the call. */
    picture: [];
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
    private receive;
    private payload;
    private onAudio;
    private onNal;
    private push;
    private tick;
    private frame;
    private sendTo;
    close(): void;
}
