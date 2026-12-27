/** One plant: the SIP client plus the rules on when to call, answer, hang up and open. */
import { EventEmitter } from 'node:events';
import type { MediaSession } from './media.js';
import { type Actuator, type Panel } from './phonebook.js';
import type { Credentials } from './qr.js';
import { type SafeLog } from './redact.js';
import { SipClient } from './sipClient.js';
export interface PlantOptions {
    credentials: Credentials;
    deviceName: string;
    cameraTarget: string;
    doorTarget: string;
    doorCommand: string;
    statusTarget: string;
    openCurrent: boolean;
    answerOnView: boolean;
    importPhonebook: boolean;
    videoKbps: number;
    maxViewSeconds: number;
    maxCallSeconds: number;
    storageDir: string;
}
export interface PlantEvents {
    ring: [string];
    /** The ring preview, or the call, is over and nobody else has its media. */
    mediaEnded: [];
    media: [MediaSession, string];
    registered: [boolean];
    phonebook: [];
}
export declare class Plant extends EventEmitter<PlantEvents> {
    private readonly o;
    private readonly log;
    readonly sip: SipClient;
    private readonly store;
    private readonly views;
    private dialing?;
    private elsewhereAt;
    private limit?;
    private grace?;
    private voiceHeard;
    private statusTimer?;
    private statusAsked;
    private statusSeen?;
    private fetching;
    constructor(o: PlantOptions, log: SafeLog);
    start(): void;
    stop(): Promise<void>;
    private mediaPanel;
    get media(): MediaSession | undefined;
    /** Panel the current media belongs to, '' when none. */
    get currentPanel(): string;
    get ringing(): boolean;
    private onRing;
    private onRingEnded;
    private adopt;
    /**
     * Someone opened the camera. During a ring they see the preview, otherwise the
     * panel is called. Resolves when there is media to show; `id` closes the view.
     */
    private wantedPanel;
    openView(id: object, panel?: string): Promise<void>;
    closeView(id: object): void;
    private scheduleHangup;
    private dial;
    private armLimit;
    /** Voice from the phone, PCMU. */
    sendVoice(ulaw: Buffer): void;
    /** The person started talking: it answers a ring, and a view becomes a conversation. */
    talk(): void;
    private answer;
    get actuators(): Actuator[];
    get panels(): Panel[];
    /** Opens the lock actuator belonging to a panel, e.g. the internal panel's door. */
    openDoorFor(panel: string): Promise<void>;
    private get doorTarget();
    /** The panel and the command of the main door. */
    get door(): {
        target: string;
        command: string;
    };
    openDoor(): Promise<void>;
    /** Runs a command. Never repeated by itself: a second copy could open twice. */
    command(command: string, target?: string): Promise<void>;
    private askStatus;
    private onPlantLine;
    private fetchPhonebook;
}
