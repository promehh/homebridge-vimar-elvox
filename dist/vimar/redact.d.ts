/**
 * Last line of defence for the logs: nothing in the plugin logs a credential on
 * purpose, and whatever slips into a message (an error text, a dumped header) is
 * masked here. Every log line of the plugin goes through `SafeLog`.
 */
export interface Log {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
    debug(message: string): void;
}
export declare class Redactor {
    private readonly secrets;
    add(...values: (string | undefined)[]): void;
    clean(text: string): string;
}
export declare class SafeLog implements Log {
    private readonly target;
    readonly redactor: Redactor;
    private readonly prefix;
    private readonly verbose;
    constructor(target: Log, redactor: Redactor, prefix?: string, verbose?: boolean);
    child(prefix: string): SafeLog;
    private text;
    info(m: string): void;
    warn(m: string): void;
    error(m: string): void;
    debug(m: string): void;
}
export type Trace = (step: string, fields?: Record<string, string | number | undefined>) => void;
/**
 * Diagnostic timeline, at debug level. The time is monotonic (ms since the process
 * started), so that delays can be measured even across a clock change; the names of
 * views (v…), calls (c…) and rings (q…) are counters and tell nothing about the plant.
 */
export declare function tracer(log: SafeLog): Trace;
export declare function errText(e: unknown): string;
