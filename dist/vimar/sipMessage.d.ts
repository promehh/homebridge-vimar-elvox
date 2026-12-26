/** SIP parsing and stream framing. No sockets and no call state here. */
export declare class SipMessage {
    readonly headers: Map<string, string[]>;
    readonly first: string;
    readonly body: string;
    /** Status code of a response, 0 for a request. */
    readonly code: number;
    /** Method of a request, '' for a response. */
    readonly method: string;
    constructor(raw: string);
    all(name: string): string[];
    get(name: string): string;
    get callId(): string;
    get cseq(): number;
    get cseqMethod(): string;
    /** Branch of the topmost Via. */
    get branch(): string;
    get reason(): string;
    /** Record-Route entries, one per URI, in message order. */
    routeSet(): string[];
    /** `Reason: SIP;cause=200`: another device took the call (RFC 3326). */
    answeredElsewhere(): boolean;
}
/** Splits on `sep` outside double quotes and angle brackets. */
export declare function splitUnquoted(text: string, sep: string): string[];
export declare function tagOf(header: string): string;
export declare function uriOf(header: string): string;
/** The numeric plant id of a SIP URI ("55001"), or ''. */
export declare function plantIdOf(uri: string): string;
/**
 * Cuts the TLS stream into messages. `rest` null: the stream can no longer be
 * framed and the connection has to be dropped.
 */
export declare function splitStream(input: Buffer): {
    messages: string[];
    rest: Buffer | null;
};
