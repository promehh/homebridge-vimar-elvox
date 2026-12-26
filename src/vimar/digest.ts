/** Digest authentication (MD5, qop=auth) for SIP and for the cloud phonebook. */
import { createHash, randomBytes } from 'node:crypto';

const md5 = (s: string) => createHash('md5').update(s).digest('hex');

export function parseChallenge(value: string): Record<string, string> {
  const text = value.trim();
  if (!/^digest\s/i.test(text)) {
    return {};
  }
  const out: Record<string, string> = {};
  // A quoted value may hold commas: matched whole.
  for (const m of text.slice(7).matchAll(/([A-Za-z][A-Za-z0-9_-]*)\s*=\s*(?:"([^"]*)"|([^,\s]+))/g)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3];
  }
  return out;
}

export class DigestAuth {
  /** nc per nonce: always 1, a reused challenge looks like a replay. */
  private readonly counts = new Map<string, number>();

  constructor(
    private readonly user: string,
    private readonly password: string,
    private readonly defaultRealm: string,
  ) {}

  header(method: string, uri: string, challenge: string): string {
    const p = parseChallenge(challenge);
    const nonce = p.nonce ?? '';
    const realm = p.realm ?? this.defaultRealm;
    const ha1 = md5(`${this.user}:${realm}:${this.password}`);
    const ha2 = md5(`${method}:${uri}`);
    let h = `Digest username="${this.user}", realm="${realm}", nonce="${nonce}", uri="${uri}", `;
    if ((p.qop ?? '').split(',').some((q) => q.trim().toLowerCase() === 'auth')) {
      if (!this.counts.has(nonce) && this.counts.size >= 16) {
        this.counts.delete(this.counts.keys().next().value!);
      }
      const n = (this.counts.get(nonce) ?? 0) + 1;
      this.counts.set(nonce, n);
      const nc = n.toString(16).padStart(8, '0');
      const cnonce = randomBytes(8).toString('hex');
      const resp = md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`);
      h += `response="${resp}", algorithm=MD5, qop=auth, nc=${nc}, cnonce="${cnonce}"`;
    } else {
      h += `response="${md5(`${ha1}:${nonce}:${ha2}`)}", algorithm=MD5`;
    }
    return p.opaque ? `${h}, opaque="${p.opaque}"` : h;
  }
}
