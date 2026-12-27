const PATTERNS = [
    [/((?:proxy-)?(?:authorization|authenticate)\s*:\s*)[^\r\n]*/gi, '$1***'],
    [/(inline:)[A-Za-z0-9+/=]+/g, '$1***'],
    [/\b((?:response|cnonce|nonce|opaque|password|pwd|token|ha1)"?\s*[=:]\s*)"?[^",;\s}]+"?/gi, '$1***'],
    [/("PARAM"\s*:\s*"token"\s*,\s*"VALUE"\s*:\s*")[^"]*/gi, '$1***'],
    [/(sips?:)[^@\s<>;]+@[^\s<>;,"]+/gi, '$1***'],
    [/[A-Za-z0-9+/]{64,}={0,2}/g, '***'],
];
export class Redactor {
    secrets = new Set();
    add(...values) {
        for (const v of values) {
            // Shorter values would mask ordinary text ("101", "0").
            if (v && v.length >= 4) {
                this.secrets.add(v);
            }
        }
    }
    clean(text) {
        let out = text;
        for (const s of [...this.secrets].sort((a, b) => b.length - a.length)) {
            out = out.replaceAll(s, '***');
        }
        for (const [re, to] of PATTERNS) {
            out = out.replace(re, to);
        }
        return out;
    }
}
export class SafeLog {
    target;
    redactor;
    prefix;
    verbose;
    constructor(target, redactor, prefix = '', verbose = false) {
        this.target = target;
        this.redactor = redactor;
        this.prefix = prefix;
        this.verbose = verbose;
    }
    child(prefix) {
        return new SafeLog(this.target, this.redactor, prefix, this.verbose);
    }
    text(m) {
        return this.redactor.clean(this.prefix ? `[${this.prefix}] ${m}` : m);
    }
    info(m) {
        this.target.info(this.text(m));
    }
    warn(m) {
        this.target.warn(this.text(m));
    }
    error(m) {
        this.target.error(this.text(m));
    }
    debug(m) {
        if (this.verbose) {
            this.target.info(this.text(`(debug) ${m}`));
        }
        else {
            this.target.debug(this.text(m));
        }
    }
}
/**
 * Diagnostic timeline, at debug level. The time is monotonic (ms since the process
 * started), so that delays can be measured even across a clock change; the names of
 * views (v…), calls (c…) and rings (q…) are counters and tell nothing about the plant.
 */
export function tracer(log) {
    return (step, fields = {}) => log.debug([`[+${Math.round(performance.now())} ms] ${step}`,
        ...Object.entries(fields).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${v}`)].join(' '));
}
export function errText(e) {
    return e instanceof Error ? e.message : String(e);
}
