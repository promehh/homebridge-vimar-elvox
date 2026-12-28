import { EventEmitter } from 'node:events';
import { MediaSession } from './media.js';
import type { Credentials } from './qr.js';
import { type Log } from './redact.js';
export interface SipOptions {
    credentials: Credentials;
    deviceName: string;
    imei: string;
    uuid: string;
    /** b=AS asked to the panel, kbit/s. */
    videoKbps: number;
    /** Takes rings and places calls. Off: only the commands, and every ring is left to the other devices. */
    calls: boolean;
}
export type EndReason = 'hangup' | 'remote' | 'elsewhere' | 'cancelled' | 'timeout' | 'connection' | 'declined' | 'yielded';
export interface SipEvents {
    registered: [boolean];
    /** A panel rings. Its media (preview) is already receiving, when the panel offered any. */
    ring: [Ring];
    ringEnded: [Ring, EndReason];
    callStarted: [Call];
    callEnded: [Call, EndReason];
    /** Body of a MESSAGE of the plant (`Panda: blue`). */
    plantMessage: [string];
    /** A step of a call, for the diagnostic timeline. */
    trace: [string];
}
export interface Ring {
    callId: string;
    caller: string;
    media?: MediaSession;
    hasVideo: boolean;
}
export interface Call {
    callId: string;
    peer: string;
    incoming: boolean;
    media: MediaSession;
    startedAt: number;
}
export type SendResult = {
    ok: boolean;
    code: number | null;
};
export declare class CallError extends Error {
    readonly code: number;
    constructor(message: string, code?: number);
}
export declare class SipClient extends EventEmitter<SipEvents> {
    private readonly o;
    private readonly log;
    registered: boolean;
    /** Asked when a panel rings while the line is ours: true gives the line to the ring. */
    mayYield: (panel: string) => boolean;
    private readonly transport;
    private readonly auth;
    private readonly aor;
    private readonly transactions;
    private readonly seen;
    private cseq;
    /** Tag of the refusals when rings are not ours: they keep no state. */
    private readonly refusalTag;
    private ring?;
    /** The last ring once over: a repeated INVITE gets the same final answer. */
    private lastRing?;
    private call?;
    private outgoing?;
    private proxyChallenge?;
    private stopped;
    private renewTimer?;
    private connecting?;
    constructor(o: SipOptions, log: Log);
    start(): void;
    stop(): Promise<void>;
    private setRegistered;
    private onDown;
    private reconnect;
    private connectLoop;
    private get contact();
    private get identity();
    private get proxyRoute();
    private build;
    /** Sends a request and resolves with its final response, null when none came. */
    private request;
    /**
     * A request with its 401/407 handled: a fresh nonce is tried again, the same
     * nonce twice means that the credentials were refused.
     */
    private authenticated;
    /** The Authorization line answering a 401/407, or null when it is not one we can answer. */
    private answerChallenge;
    private register;
    private renew;
    /** A MESSAGE to a plant id. code null: no final answer, it may still arrive. */
    sendMessage(target: string, body: string, panda: 'command' | 'blue'): Promise<SendResult>;
    get busy(): boolean;
    get currentRing(): Ring | undefined;
    get currentCall(): Call | undefined;
    /** Calls an entrance panel. `onMedia` gets the media before the answer. */
    dial(target: string, prepare?: (m: MediaSession) => void): Promise<Call>;
    private invite;
    private inDialog;
    private bye;
    /** Gives up the call being placed. `dial` fails once the panel has let go. */
    cancelDial(): void;
    /** The line goes to a ring: what is there ends now, its last messages follow by themselves. */
    private yieldLine;
    /** Ends the call in progress, or the one being placed. Resolves when the cloud has confirmed, or soon after. */
    hangup(): Promise<void>;
    private endCall;
    private trySend;
    private response;
    private onMessage;
    private duplicate;
    /** A late answer to an INVITE we gave up, or a repeated one. */
    private onStrayResponse;
    private onInvite;
    private reinvite;
    private endRing;
    private onCancel;
    /** Answers the ring: 200 with the SDP and the keys of the preview, then our voice may go out. */
    answer(): Promise<Call>;
    /** Stops ringing here only: 480, never a 6xx. */
    decline(status?: string, reason?: EndReason): void;
}
