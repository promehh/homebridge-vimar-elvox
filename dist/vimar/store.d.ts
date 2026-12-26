import type { Phonebook } from './phonebook.js';
import { type Log } from './redact.js';
export interface PlantState {
    imei: string;
    uuid: string;
    /** Last panel that rang with video. */
    lastPanel?: string;
    /** base64 [SPS, PPS] by "panel:in" / "panel:out". */
    parameterSets?: Record<string, [string, string]>;
    phonebook?: Phonebook & {
        version: string;
    };
}
export declare class Store {
    private readonly log;
    readonly state: PlantState;
    private readonly file;
    constructor(dir: string, account: string, log: Log);
    save(): void;
}
