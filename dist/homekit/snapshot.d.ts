import { type MediaSession } from '../vimar/media.js';
import type { SafeLog } from '../vimar/redact.js';
import { type FfmpegInfo } from './ffmpeg.js';
export declare class Snapshots {
    private readonly ffmpeg;
    private readonly log;
    /** Kept in memory only. */
    private last?;
    private fresh;
    private live?;
    private waiters;
    private readonly placeholder;
    constructor(ffmpeg: FfmpegInfo | undefined, log: SafeLog);
    attach(media: MediaSession): void;
    /** Where the picture get() gives now comes from, for the log. */
    get origin(): string;
    private wake;
    /** During a ring or a call waits a moment for the first picture: it is the one in the notification. */
    get(waitMs?: number): Promise<Buffer>;
}
