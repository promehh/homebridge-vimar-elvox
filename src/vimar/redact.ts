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

const PATTERNS: [RegExp, string][] = [
  [/((?:proxy-)?(?:authorization|authenticate)\s*:\s*)[^\r\n]*/gi, '$1***'],
  [/(inline:)[A-Za-z0-9+/=]+/g, '$1***'],
  [/\b((?:response|cnonce|nonce|opaque|password|pwd|token|ha1)"?\s*[=:]\s*)"?[^",;\s}]+"?/gi, '$1***'],
  [/("PARAM"\s*:\s*"token"\s*,\s*"VALUE"\s*:\s*")[^"]*/gi, '$1***'],
  [/(sips?:)[^@\s<>;]+@[^\s<>;,"]+/gi, '$1***'],
  [/[A-Za-z0-9+/]{64,}={0,2}/g, '***'],
];

export class Redactor {
  private readonly secrets = new Set<string>();

  add(...values: (string | undefined)[]): void {
    for (const v of values) {
      // Shorter values would mask ordinary text ("101", "0").
      if (v && v.length >= 4) {
        this.secrets.add(v);
      }
    }
  }

  clean(text: string): string {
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

export class SafeLog implements Log {
  constructor(
    private readonly target: Log,
    readonly redactor: Redactor,
    private readonly prefix = '',
    private readonly verbose = false,
  ) {}

  child(prefix: string): SafeLog {
    return new SafeLog(this.target, this.redactor, prefix, this.verbose);
  }

  private text(m: string): string {
    return this.redactor.clean(this.prefix ? `[${this.prefix}] ${m}` : m);
  }

  info(m: string): void {
    this.target.info(this.text(m));
  }

  warn(m: string): void {
    this.target.warn(this.text(m));
  }

  error(m: string): void {
    this.target.error(this.text(m));
  }

  debug(m: string): void {
    if (this.verbose) {
      this.target.info(this.text(`(debug) ${m}`));
    } else {
      this.target.debug(this.text(m));
    }
  }
}

export type Trace = (step: string, fields?: Record<string, string | number | undefined>) => void;

/**
 * Diagnostic timeline, at debug level. The time is monotonic (ms since the process
 * started), so that delays can be measured even across a clock change; the names of
 * views (v…), calls (c…) and rings (q…) are counters and tell nothing about the plant.
 */
export function tracer(log: SafeLog): Trace {
  return (step, fields = {}) => log.debug([`[+${Math.round(performance.now())} ms] ${step}`,
    ...Object.entries(fields).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${v}`)].join(' '));
}

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
