export type ActuatorKind = 'lock' | 'switch';
export interface Actuator {
    name: string;
    command: string;
    /** Plant id, '' = the door panel. */
    target: string;
    kind: ActuatorKind;
}
export interface Panel {
    gid: string;
    name: string;
    type: string;
}
export interface Phonebook {
    actuators: Actuator[];
    /** Panel to call for the picture. */
    camera: string;
    /** Panel that opens the door. */
    door: string;
    /** Every outdoor panel in the phonebook. */
    panels: Panel[];
}
export declare function validCommand(s: string): boolean;
export declare function validTarget(s: string): boolean;
/** PARAM/VALUE pairs of a GET_INIT_STATUS_REPLY. */
export declare function parseInitStatus(line: string): Record<string, string>;
export declare function phonebookPath(domain: string, proxy: string, version: string): string;
/** Downloads the file. The token is a password: it stays in memory only. */
export declare function downloadPhonebook(domain: string, proxy: string, token: string, version: string): Promise<Buffer>;
export declare function parsePhonebook(file: Buffer, apartment: string): Promise<Phonebook>;
