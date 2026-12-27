/**
 * The single SIP line, and who may use it. This is the only place that decides
 * to call, hang up, or drop a view: the sessions of Home say what they want
 * (`open`, `close`) and are told what they get (`attach`, `end`), each by name.
 * There is no "the media is over" broadcast, so that the end of an old call can
 * never close a session that waits for the next one.
 *
 * Rules:
 *  - a ring comes first: it takes the line from a silent view, never from a conversation;
 *  - among views the last one opened decides the panel; views of the other panel end;
 *  - one call at a time: the old one is over, here and at the cloud, before the next INVITE;
 *  - a call nobody watches any more ends after a short grace.
 */
import { EventEmitter } from 'node:events';
import type { MediaSession } from './media.js';
import { type SafeLog, type Trace } from './redact.js';
import { type SipClient } from './sipClient.js';
/** One session of Home that wants to see a panel. */
export interface View {
    /** Short name for the logs. */
    readonly tag: string;
    /** Doorbell it belongs to: '' = the main one, otherwise the id of the extra panel. */
    readonly door: string;
    /** Media to show from now on, in place of what was there. */
    attach(media: MediaSession, call: string): void;
    /** The media is over and another call will follow: keep the phone on the last picture meanwhile. */
    hold(): void;
    /** The line is not for this view (any more). It must not ask again by itself. */
    end(reason: string): void;
}
export interface LineOptions {
    answerOnView: boolean;
    /** Call again a panel that hung up on a view Home is still showing. */
    resumeView: boolean;
    maxViewSeconds: number;
    maxCallSeconds: number;
    graceMs?: number;
    resumeMinMs?: number;
    cooldownMs?: number;
}
export interface LineEvents {
    ring: [string];
    /** New media, and the doorbell it belongs to. */
    media: [MediaSession, string];
}
/** What only the plant knows. */
export interface LineHelpers {
    /** Panel to call for a doorbell, and the one to try when it does not exist. */
    target(door: string): string;
    fallback(target: string): string;
    /** Doorbell of a panel that rings. */
    doorOf(panel: string): string;
    /** Prepares the media of a panel before it starts. */
    prepare(m: MediaSession, panel: string, incoming: boolean): void;
}
export declare class Line extends EventEmitter<LineEvents> {
    private readonly sip;
    private readonly o;
    private readonly h;
    private readonly log;
    private readonly trace;
    /** Insertion order: the last one is the newest. */
    private readonly views;
    private leg?;
    private dialing;
    /** When somebody began to look at the doorbell shown now: the longest view counts from here, whatever the calls. */
    private since;
    private elsewhereAt;
    private grace?;
    /** Panel that has just hung up, and when it will take calls again. */
    private cooling;
    private wait?;
    private limit?;
    private count;
    private running;
    private dirty;
    private stopped;
    constructor(sip: SipClient, o: LineOptions, h: LineHelpers, log: SafeLog, trace: Trace);
    stop(): void;
    get media(): MediaSession | undefined;
    /** Someone else is known to be talking with the panel. */
    busyElsewhere(): void;
    open(v: View): void;
    close(v: View): void;
    /** Voice from the phone, PCMU. */
    voice(v: View, ulaw: Buffer): void;
    /** The person started talking: it answers a ring, and a view becomes a conversation. */
    talk(v: View): void;
    private answer;
    private viewsOf;
    private endViews;
    /** Doorbell to show, undefined when nobody is looking. */
    private get wanted();
    /** Brings the line to what the views want. One step at a time, whoever asks and however often. */
    private settle;
    /** The grace is over and nobody came back. */
    private release;
    private run;
    private step;
    private dial;
    private adopt;
    private onCallStarted;
    private onCallEnded;
    private get cooldown();
    private viewLeft;
    private armLimit;
    /** An INVITE came while the line is ours. True: the line has been freed for it. */
    private mayYield;
    private onRing;
    private onRingEnded;
}
