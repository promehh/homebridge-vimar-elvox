/** The few fields of the H.264 headers that matter here. */

function reader(nal: Buffer, p: number) {
  let bits = '';
  for (let i = 0; i < Math.min(nal.length, 64); i++) {
    if (!(i > 2 && nal[i] === 3 && !nal[i - 1] && !nal[i - 2])) {
      bits += nal[i].toString(2).padStart(8, '0');
    }
  }
  const u = (n: number) => Number.parseInt(bits.slice(p, p += n), 2);
  const ue = () => {
    let zeros = 0;
    while (bits[p] === '0') {
      zeros++;
      p++;
    }
    return u(zeros + 1) - 1;
  };
  return { u, ue };
}

export interface SpsInfo {
  /** "320x240 profilo 66 livello 3.1 poc 2 frame_num 8 bit": for the logs. */
  text: string;
  /** Length of frame_num in the slices, 0 when unknown. */
  frameNumBits: number;
}

/** Reads an SPS of the profiles the panels use. */
export function readSps(sps: Buffer): SpsInfo {
  const profile = sps[1];
  const text = `profilo ${profile} livello ${sps[3] / 10}`;
  if (![66, 77, 88].includes(profile)) {
    return { text, frameNumBits: 0 };
  }
  const { u, ue } = reader(sps, 32);
  ue(); // id
  const frameNumBits = ue() + 4;
  const poc = ue();
  if (poc === 1 || !(frameNumBits <= 16)) {
    return { text, frameNumBits: 0 };
  }
  if (poc === 0) {
    ue();
  }
  ue(); // reference frames
  u(1);
  let width = (ue() + 1) * 16;
  let height = (ue() + 1) * 16;
  if (!u(1)) { // interlaced
    height *= 2;
    u(1);
  }
  u(1);
  if (u(1)) {
    width -= 2 * (ue() + ue());
    height -= 2 * (ue() + ue());
  }
  return { text: `${width}x${height} ${text} poc ${poc} frame_num ${frameNumBits} bit${u(1) ? '' : ' senza VUI'}`, frameNumBits };
}

/** frame_num of a slice: 0 at a keyframe, then one more for each picture. */
export function frameNum(slice: Buffer, bits: number): number {
  const { u, ue } = reader(slice, 8);
  ue(); // first macroblock
  ue(); // slice type
  ue(); // PPS
  return u(bits);
}
