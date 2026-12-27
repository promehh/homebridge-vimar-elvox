import type { API, CameraController, CameraStreamingDelegate, PrepareStreamCallback, PrepareStreamRequest, SnapshotRequest, SnapshotRequestCallback, StreamingRequest, StreamRequestCallback } from 'homebridge';
import type { Plant } from '../vimar/plant.js';
import type { SafeLog } from '../vimar/redact.js';
import { type FfmpegInfo } from './ffmpeg.js';
import type { Snapshots } from './snapshot.js';
export declare class StreamingDelegate implements CameraStreamingDelegate {
    private readonly api;
    private readonly plant;
    private readonly ffmpeg;
    private readonly snapshots;
    private readonly log;
    /** Doorbell shown here: '' = the main one, otherwise the id of the extra panel. */
    private readonly door;
    private readonly phoneGoneMs;
    controller: CameraController;
    private readonly sessions;
    constructor(api: API, plant: Plant, ffmpeg: FfmpegInfo | undefined, snapshots: Snapshots, log: SafeLog, 
    /** Doorbell shown here: '' = the main one, otherwise the id of the extra panel. */
    door?: string, phoneGoneMs?: number);
    handleSnapshotRequest(_request: SnapshotRequest, callback: SnapshotRequestCallback): void;
    prepareStream(request: PrepareStreamRequest, callback: PrepareStreamCallback): void;
    handleStreamRequest(request: StreamingRequest, callback: StreamRequestCallback): void;
    private start;
    /** ffmpeg tells how many pictures it has sent: the first report above zero closes the timeline of the opening. */
    private reportFirstPicture;
    private startTalk;
    private attach;
    /** `reason`: the plugin ends the session. Without it, Home did. */
    private close;
    stop(): void;
}
