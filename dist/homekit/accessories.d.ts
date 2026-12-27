/** The accessories: the video doorbell with its lock, and one accessory per actuator. */
import type { API, PlatformAccessory, Service } from 'homebridge';
import type { Plant } from '../vimar/plant.js';
import { type SafeLog } from '../vimar/redact.js';
import type { FfmpegInfo } from './ffmpeg.js';
export declare const VERSION = "1.0.20";
export declare function setInfo(api: API, accessory: PlatformAccessory, model: string, serial: string): void;
/** A lock that opens on command and shows itself closed again after a moment: the plant tells no state. */
export declare function setupLock(api: API, service: Service, relockSeconds: number, open: () => Promise<void>, log: SafeLog): void;
/** A button: on, then off by itself. */
export declare function setupButton(api: API, service: Service, press: () => Promise<void>, log: SafeLog, onSeconds?: number): void;
export interface DoorbellConfig {
    doorName: string;
    lock: boolean;
    relockSeconds: number;
    /** Panel gid this doorbell belongs to; '' = the main panel. */
    panel?: string;
}
export declare class Doorbell {
    private readonly streaming;
    constructor(api: API, accessory: PlatformAccessory, plant: Plant, ffmpeg: FfmpegInfo | undefined, c: DoorbellConfig, log: SafeLog);
    stop(): void;
}
