/**
 * The pairing QR of the VIEW app: Base64( AES key[32] | AES-256-CBC ciphertext | IV[16] ),
 * whose plaintext is `KEY=value` lines. It holds the SIP password: never logged.
 */
import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DEFAULT_CLOUD_PROXY } from '../settings.js';

export interface Credentials {
  user: string;
  password: string;
  /** SIP domain of the account on the Vimar cloud. */
  domain: string;
  /** Cloud proxy host. */
  proxy: string;
  gid: string;
  plantType: string;
  productCode: string;
}

export class QrError extends Error {}

const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const NON_ROUTABLE = new Set(['', 'localhost', '127.0.0.1', '0.0.0.0', '::1']);

export function decodeQr(text: string): Record<string, string> {
  const compact = text.replace(/\s+/g, '');
  if (!compact) {
    throw new QrError('il testo del QR è vuoto');
  }
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
    throw new QrError('non è il testo di un QR di abbinamento Vimar (attesa una lunga stringa Base64)');
  }
  const data = Buffer.from(compact, 'base64');
  if (data.length < 49) {
    throw new QrError('il testo del QR è troppo corto: probabilmente è stato copiato solo in parte');
  }
  let plain: string;
  try {
    const d = createDecipheriv('aes-256-cbc', data.subarray(0, 32), data.subarray(-16));
    d.setAutoPadding(false);
    let out = Buffer.concat([d.update(data.subarray(32, -16)), d.final()]);
    const pad = out.at(-1) ?? 0;
    if (pad >= 1 && pad <= 16) {
      out = out.subarray(0, -pad);
    }
    plain = out.toString('utf8');
  } catch {
    // The OpenSSL error is dropped: nothing derived from the QR goes in a message.
    throw new QrError('il QR non si decifra: copialo di nuovo per intero');
  }
  const fields: Record<string, string> = {};
  for (const line of plain.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0) {
      fields[line.slice(0, eq).trim().toLowerCase()] = line.slice(eq + 1).trim();
    }
  }
  if (!fields.id || (!fields.domain && !fields.cdomain)) {
    throw new QrError('il QR non contiene i dati SIP (id, dominio): usa il QR di abbinamento dell’app VIEW mostrato dal Tab');
  }
  return fields;
}

export function credentialsFromQr(text: string): Credentials {
  const f = decodeQr(text);
  const local = f.domain ?? '';
  const domain = f.cdomain || local;
  if (NON_ROUTABLE.has(domain.toLowerCase())) {
    throw new QrError('il QR non contiene un dominio cloud: sul Tab va attivata la connessione al cloud Vimar');
  }
  return checkCredentials({
    user: f.id,
    password: f.pwd ?? '',
    domain,
    proxy: f.cproxy || f.proxy || DEFAULT_CLOUD_PROXY,
    gid: f.gid ?? '',
    plantType: f.planttype ?? '',
    productCode: f.pc ?? '',
  });
}

/** These values end up in SIP request lines and headers: nothing that could split them gets through. */
export function checkCredentials(c: Credentials): Credentials {
  if (!/^[A-Za-z0-9._+-]{1,64}$/.test(c.user)) {
    throw new QrError('id utente SIP mancante o non valido');
  }
  if (!c.password) {
    throw new QrError('password SIP mancante');
  }
  if (!HOST.test(c.domain) || !HOST.test(c.proxy)) {
    throw new QrError('dominio o proxy cloud non valido');
  }
  return c;
}

/** Reads the QR text from a JPEG or PNG photo on the Homebridge host. Everything stays on this machine. */
export function readQrImage(path: string): string {
  const data = readFileSync(path);
  const require = createRequire(import.meta.url);
  let img: { width: number; height: number; data: Uint8Array };
  if (data[0] === 0xff && data[1] === 0xd8) {
    const jpeg = require('jpeg-js') as typeof import('jpeg-js');
    img = jpeg.decode(data, { useTArray: true, maxMemoryUsageInMB: 512 });
  } else if (data.subarray(1, 4).toString('latin1') === 'PNG') {
    const { PNG } = require('pngjs') as typeof import('pngjs');
    img = PNG.sync.read(data);
  } else {
    throw new QrError('immagine non riconosciuta: servono JPEG o PNG (le foto HEIC vanno convertite)');
  }
  type Scan = (d: Uint8ClampedArray, w: number, h: number) => { data: string } | null;
  const mod = require('jsqr') as Scan | { default: Scan };
  const scan = typeof mod === 'function' ? mod : mod.default;
  const found = scan(new Uint8ClampedArray(img.data), img.width, img.height);
  if (!found) {
    throw new QrError('nessun QR leggibile nell’immagine: ritagliala attorno al codice e riprova');
  }
  return found.data;
}
