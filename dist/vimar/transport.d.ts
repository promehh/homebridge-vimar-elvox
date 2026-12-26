import { EventEmitter } from 'node:events';
import { type Log } from './redact.js';
export interface TransportEvents {
    message: [string];
    down: [];
}
export declare function resolveTargets(proxy: string): Promise<{
    host: string;
    port: number;
}[]>;
export declare class TlsTransport extends EventEmitter<TransportEvents> {
    private readonly proxy;
    private readonly log;
    private socket?;
    private buffer;
    private idle?;
    localIp: string;
    constructor(proxy: string, log: Log);
    get up(): boolean;
    connect(): Promise<void>;
    private open;
    private attach;
    send(raw: string): void;
    /** Drops a connection that no longer answers: 'down' follows. */
    drop(): void;
    /** Closes without 'down'. */
    close(): void;
}
