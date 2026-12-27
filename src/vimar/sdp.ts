/** SDP offer/answer, as the VIEW app and the Vimar relay speak it. */
import { randomBytes } from 'node:crypto';
import { SUITES } from './srtp.js';

export interface MediaLine {
  media: string;
  port: number;
  proto: string;
  fmts: string[];
  secure: boolean;
  ip: string;
  /** Where the peer takes RTCP. */
  rtcpPort: number;
  rtpmap: Map<string, string>;
  fmtp: Map<string, string>;
  crypto?: { tag: string; suite: string; key: string };
}

export interface Sdp {
  conn: string;
  lines: MediaLine[];
  audio?: MediaLine;
  video?: MediaLine;
}

export interface LocalLine {
  /** Our SRTP key for this line, undefined for plain RTP. */
  key?: string;
  suite?: string;
  live: boolean;
}

export interface LocalSdp {
  text: string;
  audio: LocalLine;
  video: LocalLine;
}

export function parseSdp(text: string): Sdp {
  const sdp: Sdp = { conn: '', lines: [] };
  let cur: MediaLine | undefined;
  for (const line of text.split(/\r?\n/).map((l) => l.trim())) {
    if (line.startsWith('c=IN IP4 ')) {
      const ip = line.slice(9).split(/[\s/]/)[0];
      if (cur) {
        cur.ip = ip;
      } else {
        sdp.conn = ip;
      }
    } else if (line.startsWith('m=')) {
      const [media, port, proto = '', ...fmts] = line.slice(2).split(/\s+/);
      cur = {
        media, port: Number.parseInt(port, 10) || 0, proto, fmts, ip: '', rtcpPort: (Number.parseInt(port, 10) || 0) + 1,
        secure: proto.toUpperCase().includes('SAVP'), rtpmap: new Map(), fmtp: new Map(),
      };
      sdp.lines.push(cur);
      if (media === 'audio' && !sdp.audio) {
        sdp.audio = cur;
      } else if (media === 'video' && !sdp.video) {
        sdp.video = cur;
      }
    } else if (cur && /^a=rtcp:\d+/.test(line)) {
      cur.rtcpPort = Number.parseInt(line.slice(7), 10);
    } else if (cur && line.startsWith('a=rtpmap:')) {
      const [pt, ...codec] = line.slice(9).split(/\s+/);
      cur.rtpmap.set(pt, codec.join(' '));
    } else if (cur && line.startsWith('a=fmtp:')) {
      const sp = line.indexOf(' ');
      if (sp > 0) {
        cur.fmtp.set(line.slice(7, sp), line.slice(sp + 1).trim());
      }
    } else if (cur?.secure && !cur.crypto && line.startsWith('a=crypto:')) {
      const [tag, suite = '', params = ''] = line.slice(9).split(/\s+/);
      const key = params.startsWith('inline:') ? params.slice(7).split('|')[0] : '';
      if (suite.toUpperCase() in SUITES && Buffer.from(key, 'base64').length >= 30) {
        cur.crypto = { tag, suite: suite.toUpperCase(), key };
      }
    }
  }
  for (const l of sdp.lines) {
    l.ip ||= sdp.conn;
  }
  return sdp;
}

/** Whether a line carries media we can use. */
export function usable(l: MediaLine | undefined): l is MediaLine {
  return !!l && l.port > 0 && !!l.ip && (!l.secure || !!l.crypto);
}

/** Mode 1 and mode 0: the 2F panels take only the second, the 2FV2 the first. */
const H264_OFFER: [string, string][] = [
  ['96', 'profile-level-id=42801F;packetization-mode=1'],
  ['97', 'profile-level-id=42800c;packetization-mode=0'],
];

function h264Answer(video?: MediaLine): [string, string][] {
  for (const pt of video?.fmts ?? []) {
    if (/^H264\//i.test(video!.rtpmap.get(pt) ?? '')) {
      const keep = (video!.fmtp.get(pt) ?? '').split(';').map((s) => s.trim())
        .filter((s) => /^(packetization-mode|profile-level-id)=/i.test(s));
      return [[pt, keep.join(';') || 'packetization-mode=0']];
    }
  }
  return H264_OFFER;
}

/** base64 of sprop-parameter-sets, when the peer gives them in the SDP. */
export function spropNals(video?: MediaLine): Buffer[] {
  for (const v of video?.fmtp.values() ?? []) {
    const m = /sprop-parameter-sets=([^;\s]+)/i.exec(v);
    if (m) {
      return m[1].split(',').map((s) => Buffer.from(s, 'base64')).filter((b) => b.length > 3);
    }
  }
  return [];
}

export interface BuildOptions {
  ip: string;
  audioPort: number;
  videoPort: number;
  /** b=AS of the video line, kbit/s. */
  videoKbps: number;
  srtp: boolean;
  /** Keys already in use, kept when answering a re-INVITE. */
  reuse?: LocalSdp;
}

/** Our offer (no `offer`), or the answer that mirrors each m-line of `offer`. */
export function buildSdp(o: BuildOptions, offer?: Sdp): LocalSdp {
  const local = (kind: 'audio' | 'video'): LocalLine & { tag: string } => {
    const theirs = offer?.[kind];
    if (offer && !usable(theirs)) {
      return { live: false, tag: '1' };
    }
    if (offer ? !theirs!.secure : !o.srtp) {
      return { live: true, tag: '1' };
    }
    const old = o.reuse?.[kind];
    return {
      live: true,
      tag: theirs?.crypto?.tag ?? '1',
      suite: theirs?.crypto?.suite ?? 'AES_CM_128_HMAC_SHA1_80',
      key: old?.key ?? randomBytes(30).toString('base64'),
    };
  };
  const audio = local('audio');
  const video = local('video');
  const crypto = (l: LocalLine & { tag: string }) => (l.key ? [`a=crypto:${l.tag} ${l.suite} inline:${l.key}`] : []);
  const proto = (l: LocalLine, theirs?: MediaLine) => theirs?.proto ?? (l.key ? 'RTP/SAVP' : 'RTP/AVP');
  const h264 = h264Answer(offer?.video);

  const blocks = {
    audio: () => [
      `m=audio ${audio.live ? o.audioPort : 0} ${proto(audio, offer?.audio)} 0 8 101`,
      'a=rtpmap:0 PCMU/8000', 'a=rtpmap:8 PCMA/8000', 'a=rtpmap:101 telephone-event/8000', 'a=fmtp:101 0-15',
      'a=ptime:20', 'a=sendrecv', ...crypto(audio),
    ],
    video: () => [
      `m=video ${video.live ? o.videoPort : 0} ${proto(video, offer?.video)} ${h264.map(([pt]) => pt).join(' ')}`,
      `b=AS:${o.videoKbps}`,
      ...h264.flatMap(([pt, fmtp]) => [
        `a=rtpmap:${pt} H264/90000`, `a=fmtp:${pt} ${fmtp}`,
        `a=rtcp-fb:${pt} ccm fir`, `a=rtcp-fb:${pt} nack`, `a=rtcp-fb:${pt} nack pli`,
      ]),
      'a=sendrecv', ...crypto(video),
    ],
  };
  const media: string[] = [];
  if (offer) {
    // RFC 3264 section 6: the same m-lines in the same order; a line is refused with port 0, never dropped.
    for (const l of offer.lines) {
      if (l === offer.audio) {
        media.push(...blocks.audio());
      } else if (l === offer.video) {
        media.push(...blocks.video());
      } else {
        media.push(`m=${l.media} 0 ${l.proto || 'RTP/AVP'} ${l.fmts.join(' ') || '0'}`);
      }
    }
  } else {
    media.push(...blocks.audio(), ...blocks.video());
  }
  const sid = Math.floor(Date.now() / 1000);
  const text = [
    'v=0', `o=- ${sid} ${sid} IN IP4 ${o.ip}`, 's=Talk', `c=IN IP4 ${o.ip}`,
    `b=AS:${o.videoKbps * 2}`, 't=0 0', ...media,
  ].join('\r\n') + '\r\n';
  const strip = ({ live, key, suite }: LocalLine): LocalLine => ({ live, key, suite });
  return { text, audio: strip(audio), video: strip(video) };
}
