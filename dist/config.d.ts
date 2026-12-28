/** Reading the user's configuration: everything is checked here, one bad plant does not stop the others. */
import type { PlatformConfig } from 'homebridge';
import { type ActuatorKind } from './vimar/phonebook.js';
export interface ActuatorConfig {
    name: string;
    command: string;
    target: string;
    kind: ActuatorKind;
    /** How long a switch stays on in HomeKit, to mirror a timed load such as stair lights. */
    onSeconds?: number;
}
export interface PlantConfig {
    name: string;
    /** Doorbell, video and voice in Home. Off: only the actuators, and rings are left to the Tab and the View app. */
    videoDoorbellBeta: boolean;
    pairingQr: string;
    pairingQrImage: string;
    doorName: string;
    lock: boolean;
    relockSeconds: number;
    cameraTarget: string;
    doorTarget: string;
    doorCommand: string;
    statusTarget: string;
    openCurrent: boolean;
    answerOnView: boolean;
    resumeView: boolean;
    importPhonebook: boolean;
    bridged: boolean;
    /** Bandwidth asked of the panel, kbit/s. */
    videoKbps: number;
    maxViewSeconds: number;
    maxCallSeconds: number;
    hiddenActuators: string[];
    actuators: ActuatorConfig[];
}
export declare function readPlants(config: PlatformConfig, warn: (m: string) => void): PlantConfig[];
