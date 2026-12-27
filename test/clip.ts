/** H.264 as the entrance panels send it: baseline, one slice, a keyframe every 3 s, no VUI, a wide frame_num. */
import { execFileSync } from 'node:child_process';

const START = 32; // bits of an SPS before its first Exp-Golomb code

/** NAL to bits, without the emulation prevention bytes. */
function toBits(n: Buffer): string {
  let s = '';
  for (let i = 0; i < n.length; i++) {
    if (!(i > 2 && n[i] === 3 && !n[i - 1] && !n[i - 2])) {
      s += n[i].toString(2).padStart(8, '0');
    }
  }
  return s;
}

function toNal(bits: string): Buffer {
  const b = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const out: number[] = [];
  for (let i = 0; i < b.length; i += 8) {
    const x = Number.parseInt(b.slice(i, i + 8), 2);
    if (out.length > 2 && x <= 3 && !out[out.length - 1] && !out[out.length - 2]) {
      out.push(3);
    }
    out.push(x);
  }
  while (out[out.length - 1] === 0) {
    out.pop();
  }
  return Buffer.from(out);
}

const code = (v: number) => {
  const s = (v + 1).toString(2);
  return '0'.repeat(s.length - 1) + s;
};

function reader(b: string, p: number) {
  return {
    get pos() {
      return p;
    },
    skip(n: number) {
      p += n;
    },
    bit: () => b[p++],
    ue() {
      const one = b.indexOf('1', p);
      const v = Number.parseInt(b.slice(one, one + one - p + 1), 2) - 1;
      p = one + one - p + 1;
      return v;
    },
  };
}

/**
 * x264 gives baseline a 4-bit frame_num; hardware encoders use more. It matters: when a
 * keyframe is lost, a decoder ignores the pictures after it until frame_num catches up.
 */
function likeAPanel(pictures: Buffer[][]): Buffer[][] {
  let bits = 4;
  let n = 0;
  return pictures.map((pic) => pic.map((nal) => {
    const type = nal[0] & 0x1f;
    const b = toBits(nal);
    if (type === 7) {
      const r = reader(b, START);
      r.ue();
      const at = r.pos;
      bits = r.ue() + 4;
      const after = r.pos;
      if (r.ue() === 0) {
        r.ue();
      }
      r.ue();
      r.skip(1);
      r.ue();
      r.ue();
      if (r.bit() === '0') {
        r.skip(1);
      }
      r.skip(1);
      if (r.bit() === '1') {
        [0, 0, 0, 0].forEach(() => r.ue());
      }
      return toNal(`${b.slice(0, at)}${code(4)}${b.slice(after, r.pos)}01`);
    }
    if (type === 1 || type === 5) {
      n = type === 5 ? 0 : n + 1;
      const r = reader(b, 8);
      [0, 0, 0].forEach(() => r.ue());
      return toNal(b.slice(0, r.pos) + (n & 255).toString(2).padStart(8, '0') + b.slice(r.pos + bits));
    }
    return nal;
  }));
}

export interface ClipOptions {
  size?: string;
  fps?: number;
  kbps?: number;
}

const clips = new Map<string, Buffer[][]>();

/** Six seconds of pictures, a list of NALs each. */
export function testClip({ size = '320x240', fps = 15, kbps = 256 }: ClipOptions = {}): Buffer[][] {
  const name = `${size} ${fps} ${kbps}`;
  const known = clips.get(name);
  if (known) {
    return known;
  }
  const es = execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${fps},noise=alls=10:allf=t`, '-t', '6', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-profile:v', 'baseline', '-g', String(fps * 3), '-x264-params', 'slices=1:scenecut=0', '-b:v', `${kbps}k`, '-f', 'h264', 'pipe:1'],
  { maxBuffer: 1 << 26 });
  const nals: Buffer[] = [];
  let start = -1;
  for (let i = 0; i + 3 <= es.length; i++) {
    if (es[i] === 0 && es[i + 1] === 0 && es[i + 2] === 1) {
      if (start >= 0) {
        nals.push(es.subarray(start, es[i - 1] === 0 ? i - 1 : i));
      }
      start = i + 3;
      i += 2;
    }
  }
  nals.push(es.subarray(start));
  const out: Buffer[][] = [];
  let cur: Buffer[] = [];
  for (const n of nals) {
    const t = n[0] & 0x1f;
    if (t === 6 || t === 9) {
      continue;
    }
    cur.push(n);
    if (t === 1 || t === 5) {
      out.push(cur);
      cur = [];
    }
  }
  const pictures = likeAPanel(out);
  clips.set(name, pictures);
  return pictures;
}
