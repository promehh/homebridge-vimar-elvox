/** Keeps the latest picture of the calls as a JPEG. A snapshot never places a call. */
import { readFileSync } from 'node:fs';
import { AUD } from '../vimar/media.js';
import { FfmpegProcess, H264_INPUT } from './ffmpeg.js';
const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
export class Snapshots {
    ffmpeg;
    log;
    /** Kept in memory only. */
    last;
    fresh = false;
    live;
    waiters = [];
    placeholder = readFileSync(new URL('../../assets/placeholder.jpg', import.meta.url));
    constructor(ffmpeg, log) {
        this.ffmpeg = ffmpeg;
        this.log = log;
    }
    attach(media) {
        if (!this.ffmpeg || this.live === media) {
            return;
        }
        this.live = media;
        this.fresh = false;
        // Only the keyframes are fed to it: about one decoded picture every 3 s.
        // The fine time base: two pictures in the same 40 ms would end the encoder with an error.
        const ff = new FfmpegProcess(this.ffmpeg.path, [
            ...H264_INPUT, '-an', '-fps_mode', 'passthrough', '-enc_time_base', '1:1000000', '-c:v', 'mjpeg', '-q:v', '4', '-pix_fmt', 'yuvj420p',
            '-flush_packets', '1', '-f', 'image2pipe', 'pipe:1',
        ], 'istantanee', this.log);
        let buf = Buffer.alloc(0);
        ff.onData((d) => {
            buf = Buffer.concat([buf, d]);
            for (;;) {
                const a = buf.indexOf(SOI);
                const b = a < 0 ? -1 : buf.indexOf(EOI, a + 2);
                if (b < 0) {
                    break;
                }
                this.last = Buffer.from(buf.subarray(a, b + 2));
                this.fresh = true;
                buf = buf.subarray(b + 2);
                this.wake();
            }
        });
        let key = [];
        const feed = (d, damaged = false) => {
            const type = d[4] & 0x1f;
            if (damaged && this.fresh) {
                key = []; // a good picture of this call is better
            }
            else if (type === 7) {
                key = [d];
            }
            else if (key.length && type === 5) {
                key.push(d);
            }
            else if (key.length > 1) {
                const picture = Buffer.concat([...key, AUD]);
                key = [];
                // ffmpeg gives a picture out when the next one arrives: the same one, a moment later.
                ff.write(picture);
                setTimeout(() => ff.write(picture), 40);
            }
        };
        media.replay().forEach((d) => feed(d));
        media.on('h264', feed);
        media.on('close', () => {
            ff.stop();
            if (this.live === media) {
                this.live = undefined;
                this.wake();
            }
        });
    }
    /** Where the picture get() gives now comes from, for the log. */
    get origin() {
        return this.last ? (this.live && this.fresh ? 'chiamata in corso' : 'chiamata precedente') : 'segnaposto';
    }
    wake() {
        this.waiters.splice(0).forEach((f) => f());
    }
    /** During a ring or a call waits a moment for the first picture: it is the one in the notification. */
    async get(waitMs = 4000) {
        if (this.live && !this.fresh) {
            await new Promise((resolve) => {
                const t = setTimeout(resolve, waitMs);
                this.waiters.push(() => {
                    clearTimeout(t);
                    resolve();
                });
            });
        }
        return this.last ?? this.placeholder;
    }
}
