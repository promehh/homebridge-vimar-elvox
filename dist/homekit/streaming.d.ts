import type { API, CameraController, CameraStreamingDelegate, PrepareStreamCallback, PrepareStreamRequest, SnapshotRequest, SnapshotRequestCallback, StreamingRequest, StreamRequestCallback } from 'homebridge';
import type { Plant } from '../vimar/plant.js';
import { type SafeLog } from '../vimar/redact.js';
import { type FfmpegInfo } from './ffmpeg.js';
import type { Snapshots } from './snapshot.js';
export declare class StreamingDelegate implements CameraStreamingDelegate {
    private readonly api;
    private readonly plant;
    private readonly ffmpeg;
    private readonly snapshots;
    private readonly log;
    private readonly panel;
    controller: CameraController;
    private readonly sessions;
    constructor(api: API, plant: Plant, ffmpeg: FfmpegInfo | undefined, snapshots: Snapshots, log: SafeLog, panel?: string);
    handleSnapshotRequest(_request: SnapshotRequest, callback: SnapshotRequestCallback): void;
    prepareStream(request: PrepareStreamRequest, callback: PrepareStreamCallback): void;
    handleStreamRequest(request: StreamingRequest, callback: StreamRequestCallback): void;
    private start;
    private startTalk;
    private attach;
    private close;
    stop(): void;
}
