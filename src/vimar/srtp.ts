/** SRTP AES_CM_128_HMAC_SHA1_80 / _32 (RFC 3711), one context per direction. */
import { createCipheriv, createHmac, timingSafeEqual } from 'node:crypto';

export const SUITES: Record<string, number> = {
  AES_CM_128_HMAC_SHA1_80: 10,
  AES_CM_128_HMAC_SHA1_32: 4,
};

const WINDOW = 128;
/** Authentic packets in a row far behind / far ahead of the window that move it there. */
const RESYNC_BEHIND = 3;
const RESYNC_AHEAD = 50;

function aesCm(key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const c = createCipheriv('aes-128-ctr', key, iv);
  return Buffer.concat([c.update(data), c.final()]);
}

function kdf(key: Buffer, salt: Buffer, label: number, length: number): Buffer {
  const iv = Buffer.alloc(16);
  salt.copy(iv, 0, 0, 14);
  iv[7] ^= label;
  return aesCm(key, iv, Buffer.alloc(length));
}

export function rtpHeaderLength(p: Buffer): number {
  let len = 12 + (p[0] & 0x0f) * 4;
  if (p[0] & 0x10 && p.length >= len + 4) {
    len += 4 + p.readUInt16BE(len + 2) * 4;
  }
  return len;
}

interface RxState {
  top: number;
  seen: Set<number>;
  far: number;
  run: number;
}

export class SrtpContext {
  private readonly tagLen: number;
  private readonly cipherKey: Buffer;
  private readonly authKey: Buffer;
  private readonly salt: Buffer;
  private readonly tx = new Map<number, number>();
  private readonly rx = new Map<number, RxState>();
  private readonly rtcp: { cipherKey: Buffer; authKey: Buffer; salt: Buffer };
  private rtcpIndex = 0;

  constructor(keyB64: string, suite = 'AES_CM_128_HMAC_SHA1_80') {
    const tag = SUITES[suite];
    const raw = Buffer.from(keyB64, 'base64');
    if (!tag || raw.length < 30) {
      throw new Error('unsupported SRTP suite or short key');
    }
    this.tagLen = tag;
    const master = raw.subarray(0, 16);
    const salt = raw.subarray(16, 30);
    this.cipherKey = kdf(master, salt, 0, 16);
    this.authKey = kdf(master, salt, 1, 20);
    this.salt = kdf(master, salt, 2, 14);
    this.rtcp = { cipherKey: kdf(master, salt, 3, 16), authKey: kdf(master, salt, 4, 20), salt: kdf(master, salt, 5, 14) };
  }

  private tag(packet: Buffer, roc: number): Buffer {
    const r = Buffer.alloc(4);
    r.writeUInt32BE(roc);
    return createHmac('sha1', this.authKey).update(packet).update(r).digest().subarray(0, this.tagLen);
  }

  private crypt(ssrc: number, index: number, data: Buffer, salt = this.salt, key = this.cipherKey): Buffer {
    const iv = Buffer.alloc(16);
    salt.copy(iv);
    iv.writeUInt32BE((iv.readUInt32BE(4) ^ ssrc) >>> 0, 4);
    // 48-bit index at bytes 8..13
    iv.writeUInt16BE(iv.readUInt16BE(8) ^ Math.floor(index / 0x100000000), 8);
    iv.writeUInt32BE((iv.readUInt32BE(10) ^ (index >>> 0)) >>> 0, 10);
    return aesCm(key, iv, data);
  }

  /** Index nearest to the last good one of the stream (RFC 3711 3.3.1). */
  private static estimate(last: number | undefined, seq: number): number {
    if (last === undefined) {
      return seq;
    }
    const roc = Math.floor(last / 65536);
    let best = -1;
    for (const r of [roc, roc + 1, roc - 1]) {
      const idx = r * 65536 + seq;
      if (r >= 0 && (best < 0 || Math.abs(idx - last) < Math.abs(best - last))) {
        best = idx;
      }
    }
    return best;
  }

  protect(rtp: Buffer): Buffer {
    const hdr = rtpHeaderLength(rtp);
    const ssrc = rtp.readUInt32BE(8);
    const last = this.tx.get(ssrc);
    const idx = SrtpContext.estimate(last, rtp.readUInt16BE(2));
    if (last === undefined || idx > last) {
      this.tx.set(ssrc, idx);
    }
    const body = Buffer.concat([rtp.subarray(0, hdr), this.crypt(ssrc, idx, rtp.subarray(hdr))]);
    return Buffer.concat([body, this.tag(body, Math.floor(idx / 65536))]);
  }

  /** SRTCP (RFC 3711 3.4). Its authentication tag is 80 bits long with both suites. */
  protectRtcp(rtcp: Buffer): Buffer {
    const index = ++this.rtcpIndex;
    const e = Buffer.alloc(4);
    e.writeUInt32BE((0x80000000 | index) >>> 0);
    const k = this.rtcp;
    const body = Buffer.concat([rtcp.subarray(0, 8), this.crypt(rtcp.readUInt32BE(4), index, rtcp.subarray(8), k.salt, k.cipherKey), e]);
    return Buffer.concat([body, createHmac('sha1', k.authKey).update(body).digest().subarray(0, 10)]);
  }

  /** Plain RTCP, or null when it does not authenticate. */
  unprotectRtcp(srtcp: Buffer): Buffer | null {
    if (srtcp.length < 8 + 14) {
      return null;
    }
    const k = this.rtcp;
    const body = srtcp.subarray(0, -10);
    if (!timingSafeEqual(createHmac('sha1', k.authKey).update(body).digest().subarray(0, 10), srtcp.subarray(-10))) {
      return null;
    }
    const e = body.readUInt32BE(body.length - 4);
    const data = body.subarray(8, -4);
    return Buffer.concat([body.subarray(0, 8), e >>> 31 ? this.crypt(body.readUInt32BE(4), e & 0x7fffffff, data, k.salt, k.cipherKey) : data]);
  }

  /** Plain RTP, or null when the packet does not authenticate or is a replay. */
  unprotect(srtp: Buffer): Buffer | null {
    if (srtp.length < 12 + this.tagLen) {
      return null;
    }
    const tag = srtp.subarray(-this.tagLen);
    const signed = srtp.subarray(0, -this.tagLen);
    const hdr = rtpHeaderLength(signed);
    if (signed.length <= hdr) {
      return null;
    }
    const seq = signed.readUInt16BE(2);
    const ssrc = signed.readUInt32BE(8);
    const st = this.rx.get(ssrc);
    let idx = SrtpContext.estimate(st?.top, seq);
    if (!timingSafeEqual(tag, this.tag(signed, Math.floor(idx / 65536)))) {
      // The stream may have wrapped before its first packet got here, or during a jump ahead.
      idx = st ? idx + 65536 : 65536 + seq;
      if ((st && idx <= st.top) || !timingSafeEqual(tag, this.tag(signed, Math.floor(idx / 65536)))) {
        return null;
      }
    }
    if (!this.fresh(ssrc, idx)) {
      return null;
    }
    return Buffer.concat([signed.subarray(0, hdr), this.crypt(ssrc, idx, signed.subarray(hdr))]);
  }

  /** Replay window. Called after authentication, so a forged packet never moves it. */
  private fresh(ssrc: number, idx: number): boolean {
    const st = this.rx.get(ssrc);
    if (!st) {
      this.rx.set(ssrc, { top: idx, seen: new Set([idx]), far: -1, run: 0 });
      return true;
    }
    const behind = st.top - idx;
    if (Math.abs(behind) < WINDOW) {
      if (st.seen.has(idx)) {
        return false;
      }
      st.seen.add(idx);
      st.run = 0;
      if (idx > st.top) {
        st.top = idx;
        if (st.seen.size > WINDOW * 2) {
          for (const i of st.seen) {
            if (i <= idx - WINDOW) {
              st.seen.delete(i);
            }
          }
        }
      }
      return true;
    }
    // Far from the window: a single stray must not move it, a run of packets does.
    if (idx === st.far) {
      return false;
    }
    const d = idx - st.far;
    st.run = st.run && d > 0 && d < WINDOW ? st.run + 1 : 1;
    st.far = idx;
    if (st.run >= (behind > 0 ? RESYNC_BEHIND : RESYNC_AHEAD)) {
      this.rx.set(ssrc, { top: idx, seen: new Set([idx]), far: -1, run: 0 });
      return true;
    }
    return behind < 0;
  }
}
