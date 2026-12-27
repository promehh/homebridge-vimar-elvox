import type { SafeLog } from '../vimar/redact.js';
export interface FfmpegInfo {
    path: string;
    /** Has the AAC-ELD codec (libfdk_aac) HomeKit audio needs. */
    audio: boolean;
}
export declare function findFfmpeg(configured: string, log: SafeLog): Promise<FfmpegInfo | undefined>;
export declare class FfmpegProcess {
    private readonly label;
    private readonly log;
    private readonly child;
    private stopped;
    private tail;
    constructor(path: string, args: string[], label: string, log: SafeLog, onExit?: () => void, 
    /** Last words that are no trouble. */ expected?: RegExp);
    onData(f: (d: Buffer) => void): void;
    write(d: Buffer): void;
    end(d: string): void;
    stop(): void;
}
/**
 * Input options for the panel's H.264, live and with no probing delay. No
 * `nobuffer` here: with it ffmpeg throws the first keyframe away, 3 s of picture.
 */
export declare const H264_INPUT: string[];
