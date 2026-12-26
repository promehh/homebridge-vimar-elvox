/** SIP parsing and stream framing. No sockets and no call state here. */
const COMPACT = {
    c: 'content-type', e: 'content-encoding', f: 'from', i: 'call-id', k: 'supported', l: 'content-length',
    m: 'contact', o: 'event', s: 'subject', t: 'to', v: 'via', x: 'session-expires',
};
const MAX_BODY = 1_000_000;
export class SipMessage {
    headers = new Map();
    first;
    body;
    /** Status code of a response, 0 for a request. */
    code;
    /** Method of a request, '' for a response. */
    method;
    constructor(raw) {
        const cut = raw.indexOf('\r\n\r\n');
        const head = cut < 0 ? raw : raw.slice(0, cut);
        this.body = cut < 0 ? '' : raw.slice(cut + 4);
        const lines = head.replace(/\r\n[ \t]+/g, ' ').split('\r\n');
        this.first = lines[0] ?? '';
        if (this.first.startsWith('SIP/2.0')) {
            this.code = Number.parseInt(this.first.split(' ')[1] ?? '', 10) || 0;
            this.method = '';
        }
        else {
            this.code = 0;
            this.method = this.first.split(' ')[0] ?? '';
        }
        for (const line of lines.slice(1)) {
            const c = line.indexOf(':');
            if (c <= 0) {
                continue;
            }
            let key = line.slice(0, c).trim().toLowerCase();
            key = COMPACT[key] ?? key;
            const list = this.headers.get(key);
            const value = line.slice(c + 1).trim();
            if (list) {
                list.push(value);
            }
            else {
                this.headers.set(key, [value]);
            }
        }
    }
    all(name) {
        return this.headers.get(name) ?? [];
    }
    get(name) {
        return this.headers.get(name)?.[0] ?? '';
    }
    get callId() {
        return this.get('call-id');
    }
    get cseq() {
        return Number.parseInt(this.get('cseq'), 10) || 0;
    }
    get cseqMethod() {
        return this.get('cseq').split(/\s+/)[1]?.toUpperCase() ?? '';
    }
    /** Branch of the topmost Via. */
    get branch() {
        return /;\s*branch=([^;,\s]+)/i.exec(this.get('via'))?.[1] ?? '';
    }
    get reason() {
        return this.first.split(' ').slice(2).join(' ');
    }
    /** Record-Route entries, one per URI, in message order. */
    routeSet() {
        return this.all('record-route').flatMap((v) => splitUnquoted(v, ',')).filter(Boolean);
    }
    /** `Reason: SIP;cause=200`: another device took the call (RFC 3326). */
    answeredElsewhere() {
        return this.all('reason').flatMap((v) => splitUnquoted(v, ',')).some((v) => {
            const [proto, ...params] = splitUnquoted(v, ';');
            return proto?.toUpperCase() === 'SIP' && params.some((p) => /^cause\s*=\s*200$/i.test(p));
        });
    }
}
/** Splits on `sep` outside double quotes and angle brackets. */
export function splitUnquoted(text, sep) {
    const out = [];
    let cur = '';
    let quoted = false;
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted && ch === '\\') {
            cur += ch + (text[++i] ?? '');
            continue;
        }
        if (ch === '"') {
            quoted = !quoted;
        }
        else if (!quoted && ch === '<') {
            depth++;
        }
        else if (!quoted && ch === '>') {
            depth = Math.max(0, depth - 1);
        }
        if (ch === sep && !quoted && depth === 0) {
            out.push(cur.trim());
            cur = '';
        }
        else {
            cur += ch;
        }
    }
    out.push(cur.trim());
    return out;
}
const DISPLAY_NAME = /^\s*"(?:[^"\\]|\\.)*"/;
export function tagOf(header) {
    const rest = header.replace(DISPLAY_NAME, '').replace(/<[^>]*>/, '');
    return /;\s*tag=([^;\s]+)/i.exec(rest)?.[1] ?? '';
}
export function uriOf(header) {
    const rest = header.replace(DISPLAY_NAME, '');
    return /<([^>]*)>/.exec(rest)?.[1] ?? rest.split(';')[0].trim();
}
/** The numeric plant id of a SIP URI ("55001"), or ''. */
export function plantIdOf(uri) {
    return /^sips?:(\d{1,10})@/i.exec(uri)?.[1] ?? '';
}
/**
 * Cuts the TLS stream into messages. `rest` null: the stream can no longer be
 * framed and the connection has to be dropped.
 */
export function splitStream(input) {
    const messages = [];
    let buf = input;
    for (;;) {
        let skip = 0;
        while (skip < buf.length && (buf[skip] === 0x0d || buf[skip] === 0x0a)) {
            skip++; // keepalive CRLFs between messages
        }
        buf = buf.subarray(skip);
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) {
            return { messages, rest: buf.length > MAX_BODY ? null : buf };
        }
        const m = /^(?:content-length|l)[ \t]*:[ \t]*([^\r\n]*)$/im.exec(buf.subarray(0, end).toString('latin1'));
        let len = 0;
        if (m) {
            const v = m[1].trim();
            if (!/^-?\d+$/.test(v) || Number(v) > MAX_BODY) {
                return { messages, rest: null };
            }
            len = Math.max(0, Number(v));
        }
        const total = end + 4 + len;
        if (buf.length < total) {
            return { messages, rest: buf };
        }
        messages.push(buf.subarray(0, total).toString('utf8'));
        buf = buf.subarray(total);
    }
}
