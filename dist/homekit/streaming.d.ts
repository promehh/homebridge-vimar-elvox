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
    private rangAt;
    constructor(api: API, plant: Plant, ffmpeg: FfmpegInfo | undefined, snapshots: Snapshots, log: SafeLog, 
    /** Doorbell shown here: '' = the main one, otherwise the id of the extra panel. */
    door?: string, phoneGoneMs?: number);
    /** The doorbell rings in Home from now: the log tells how long each step after it takes. */
    rang(): void;
    handleSnapshotRequest(request: SnapshotRequest, callback: SnapshotRequestCallback): void;
    prepareStream(request: PrepareStreamRequest, callback: PrepareStreamCallback): void;
    handleStreamRequest(request: StreamingRequest, callback: StreamRequestCallback): void;
    private start;
    /**
     * ffmpeg tells four times a second how many pictures it has sent. The first report above
     * zero closes the timeline of the opening; then one line every 2 s, and one when it stops:
     * a picture frozen in Home while the count goes on is not ffmpeg's doing.
     */
    private reportOutput;
    /** ffmpeg gives up after 20 s in which the phone sends no sound: it starts again, or Talk would be dead from then on. */
    private startTalk;
    private attach;
    /**
     * Between two calls the phone keeps getting the last keyframe, and silence: with nothing
     * coming Home would show its spinner, and the sound would be late by the length of the pause.
     */
    private hold;
    /** `reason`: the plugin ends the session. Without it, Home did. */
    private close;
    stop(): void;
}
