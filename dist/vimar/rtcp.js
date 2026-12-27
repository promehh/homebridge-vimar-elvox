/** What a receiver of video says back to the sender (RFC 3550, RFC 4585). */
function packet(count, type, words) {
    const b = Buffer.alloc(4 + words.length * 4);
    b[0] = 0x80 | count;
    b[1] = type;
    b.writeUInt16BE(words.length, 2);
    words.forEach((w, i) => b.writeUInt32BE(w >>> 0, 4 + i * 4));
    return b;
}
/** Receiver report plus SDES, then the requests: a compound packet always starts this way. */
export function buildRtcp(own, sender, r, f = {}) {
    const out = [
        packet(1, 201, [own, sender, ((r.fraction & 0xff) << 24) | (Math.min(r.lost, 0x7fffff) & 0xffffff), r.top, 0, 0, 0]),
        packet(1, 202, [own, 0x01016800]), // CNAME "h": tells nothing about who we are
    ];
    if (f.pli) {
        out.push(packet(1, 206, [own, sender]));
    }
    if (f.nack?.length) {
        const words = [];
        for (const seq of [...f.nack].sort((a, b) => a - b)) {
            const last = words.length ? words[words.length - 1] : 0;
            const d = words.length ? seq - (last >>> 16) : 0;
            if (words.length && d > 0 && d <= 16) {
                words[words.length - 1] = (last | (1 << (d - 1))) >>> 0;
            }
            else {
                words.push((seq << 16) >>> 0);
            }
        }
        out.push(packet(1, 205, [own, sender, ...words]));
    }
    return Buffer.concat(out);
}
