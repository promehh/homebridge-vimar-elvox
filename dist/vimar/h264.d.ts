/** The few fields of the H.264 headers that matter here. */
export interface SpsInfo {
    /** "320x240 profilo 66 livello 3.1 poc 2 frame_num 8 bit": for the logs. */
    text: string;
    /** Length of frame_num in the slices, 0 when unknown. */
    frameNumBits: number;
}
/** Reads an SPS of the profiles the panels use. */
export declare function readSps(sps: Buffer): SpsInfo;
/** frame_num of a slice: 0 at a keyframe, then one more for each picture. */
export declare function frameNum(slice: Buffer, bits: number): number;
