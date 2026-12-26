/** G.711 tables: PCMU (what the panels speak), PCMA (accepted), 16-bit PCM. */

const ULAW = new Int16Array(256);
const ALAW = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const t = (((u & 0x0f) << 3) + 0x84) << ((u >> 4) & 7);
  ULAW[i] = u & 0x80 ? 0x84 - t : t - 0x84;
  const a = i ^ 0x55;
  const seg = (a >> 4) & 7;
  let v = ((a & 0x0f) << 4) + 8;
  if (seg) {
    v = (v + 0x100) << (seg - 1);
  }
  ALAW[i] = a & 0x80 ? v : -v;
}

export const ULAW_SILENCE = 0xff;
export const ALAW_SILENCE = 0xd5;

function linearToUlaw(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0;
  const s = Math.min(Math.abs(sample), 32635) + 0x84;
  const exp = 31 - Math.clz32(s) - 7;
  return ~(sign | (exp << 4) | ((s >> (exp + 3)) & 0x0f)) & 0xff;
}

function linearToAlaw(sample: number): number {
  const sign = sample >= 0 ? 0x80 : 0;
  const s = Math.min(sample >= 0 ? sample : -sample - 1, 32767);
  const exp = s >= 256 ? 31 - Math.clz32(s) - 7 : 0;
  return (sign | (exp << 4) | ((s >> (exp ? exp + 3 : 4)) & 0x0f)) ^ 0x55;
}

const map = (b: Buffer, f: (v: number) => number): Buffer => Buffer.from(b.map(f));

export const alawToUlaw = (b: Buffer): Buffer => map(b, (v) => linearToUlaw(ALAW[v]));
export const ulawToAlaw = (b: Buffer): Buffer => map(b, (v) => linearToAlaw(ULAW[v]));

export function pcmToUlaw(pcm: Buffer): Buffer {
  const out = Buffer.allocUnsafe(pcm.length >> 1);
  for (let i = 0; i < out.length; i++) {
    out[i] = linearToUlaw(pcm.readInt16LE(i * 2));
  }
  return out;
}

export function rms(pcm: Buffer): number {
  const n = pcm.length >> 1;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += pcm.readInt16LE(i * 2) ** 2;
  }
  return n ? Math.sqrt(sum / n) : 0;
}
