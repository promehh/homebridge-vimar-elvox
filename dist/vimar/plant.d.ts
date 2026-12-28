/** One plant: the SIP client, its line, the phonebook and the commands. */
import { EventEmitter } from 'node:events';
import { Line, type LineOptions } from './line.js';
import type { MediaSession } from './media.js';
import { type Actuator, type Panel } from './phonebook.js';
import type { Credentials } from './qr.js';
import { type SafeLog, type Trace } from './redact.js';
import { SipClient } from './sipClient.js';
export interface PlantOptions extends LineOptions {
    credentials: Credentials;
    deviceName: string;
    cameraTarget: string;
    doorTarget: string;
    doorCommand: string;
    statusTarget: string;
    openCurrent: boolean;
    importPhonebook: boolean;
    videoKbps: number;
    /** Rings, calls and video. Off: only phonebook and commands. */
    videoDoorbellBeta: boolean;
    storageDir: string;
}
export interface PlantEvents {
    /** Panel that rings. */
    ring: [string];
    /** New media, and the doorbell it belongs to ('' = the main one). */
    media: [MediaSession, string];
    registered: [boolean];
    phonebook: [];
}
export declare class Plant extends EventEmitter<PlantEvents> {
    private readonly o;
    private readonly log;
    readonly sip: SipClient;
    private readonly store;
    readonly line: Line;
    readonly trace: Trace;
    private statusTimer?;
    private statusAsked;
    private statusSeen?;
    private fetching;
    constructor(o: PlantOptions, log: SafeLog);
    start(): void;
    stop(): Promise<void>;
    get media(): MediaSession | undefined;
    get ringing(): boolean;
    /**
     * Doorbell a panel belongs to: '' = the main one, which also takes the panels
     * nobody knows, otherwise the id of the extra panel.
     */
    doorOf(panel: string): string;
    private targetOf;
    private onRing;
    private prepare;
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
