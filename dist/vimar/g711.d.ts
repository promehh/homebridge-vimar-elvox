/** G.711 tables: PCMU (what the panels speak), PCMA (accepted), 16-bit PCM. */
export declare const ULAW_SILENCE = 255;
export declare const ALAW_SILENCE = 213;
export declare const alawToUlaw: (b: Buffer) => Buffer;
export declare const ulawToAlaw: (b: Buffer) => Buffer;
export declare function pcmToUlaw(pcm: Buffer): Buffer;
export declare function rms(pcm: Buffer): number;
