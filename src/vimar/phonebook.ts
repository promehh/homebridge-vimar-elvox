/**
 * The plant's phonebook, as the VIEW app gets it: a long GET_INIT_STATUS reply
 * gives a token and a version, the Vimar cloud gives an SQLite file.
 *
 * It lists the people of the whole building: only the actuators and the panel
 * ids are read from it, the file is deleted at once and nothing else is kept.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HTTP_USER_AGENT } from '../settings.js';
import { DigestAuth } from './digest.js';

export type ActuatorKind = 'lock' | 'switch';

export interface Actuator {
  name: string;
  command: string;
  /** Plant id, '' = the door panel. */
  target: string;
  kind: ActuatorKind;
}

export interface Panel {
  gid: string;
  name: string;
  type: string;
}

export interface Phonebook {
  actuators: Actuator[];
  /** Panel to call for the picture. */
  camera: string;
  /** Panel that opens the door. */
  door: string;
  /** Every outdoor panel in the phonebook. */
  panels: Panel[];
}

const COMMAND = /^[\x20-\x7e]{1,64}$/;

export function validCommand(s: string): boolean {
  return COMMAND.test(s);
}

export function validTarget(s: string): boolean {
  return /^\d{1,10}$/.test(s);
}

/** PARAM/VALUE pairs of a GET_INIT_STATUS_REPLY. */
export function parseInitStatus(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const arr: unknown = JSON.parse(line.slice(line.indexOf(';') + 1));
    for (const item of Array.isArray(arr) ? arr : []) {
      const { PARAM, VALUE } = (item ?? {}) as { PARAM?: unknown; VALUE?: unknown };
      if (typeof PARAM === 'string' && VALUE !== undefined && VALUE !== null) {
        out[PARAM] = String(VALUE);
      }
    }
  } catch {
    // not JSON: a short reply of another firmware
  }
  return out;
}

export function phonebookPath(domain: string, proxy: string, version: string): string {
  const short = domain.endsWith(`.${proxy}`) ? domain.slice(0, -proxy.length - 1) : domain;
  return `/phonebook/domains/${encodeURIComponent(short)}/${encodeURIComponent(version)}`;
}

function get(host: string, path: string, headers: Record<string, string>): Promise<{ code: number; challenge: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = https.get({ host, path, headers, timeout: 30_000 }, (res) => {
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (d: Buffer) => {
        size += d.length;
        if (size > 50_000_000) {
          req.destroy(new Error('risposta troppo grande'));
        }
        parts.push(d);
      });
      res.on('error', reject);
      res.on('end', () => resolve({
        code: res.statusCode ?? 0, challenge: String(res.headers['www-authenticate'] ?? ''), body: Buffer.concat(parts),
      }));
    });
    req.on('timeout', () => req.destroy(new Error('tempo scaduto')));
    req.on('error', reject);
  });
}

/** Downloads the file. The token is a password: it stays in memory only. */
export async function downloadPhonebook(domain: string, proxy: string, token: string, version: string): Promise<Buffer> {
  const path = phonebookPath(domain, proxy, version);
  const headers = { 'User-Agent': HTTP_USER_AGENT };
  let r = await get(proxy, path, headers);
  if (r.code === 401 && r.challenge) {
    const auth = new DigestAuth(domain, token, domain).header('GET', path, r.challenge);
    r = await get(proxy, path, { ...headers, Authorization: auth });
  }
  if (r.code !== 200) {
    throw new Error(`il cloud ha risposto HTTP ${r.code}`);
  }
  if (r.body.subarray(0, 15).toString('latin1') !== 'SQLite format 3') {
    throw new Error('il cloud non ha risposto con una rubrica');
  }
  return r.body;
}

type Row = Record<string, unknown>;

const field = (r: Row, name: string): string => {
  const k = Object.keys(r).find((x) => x.toUpperCase() === name);
  const v = k === undefined ? null : r[k];
  return v === null || v === undefined ? '' : String(v).trim();
};
const gid = (s: string): string => (validTarget(s) && Number(s) > 0 ? s : '');

export async function parsePhonebook(file: Buffer, apartment: string): Promise<Phonebook> {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'vimar-elvox-'));
  try {
    const path = join(dir, 'rubrica.db');
    writeFileSync(path, file, { mode: 0o600 });
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const all = (sql: string, ...args: string[]) => db.prepare(sql).all(...args) as Row[];
      const tables = new Set(all('SELECT name FROM sqlite_master WHERE type=\'table\'').map((r) => field(r, 'NAME').toUpperCase()));
      let rows: Row[] = [];
      if (tables.has('ACTUATOR_LIST') && tables.has('ACTUATOR_RULES') && tables.has('ICON_LIST')) {
        rows = all('SELECT A.NAME AS NAME, A.GID_PE AS GID_PE, A.MSG AS MSG, I.NAME AS ICON FROM ACTUATOR_LIST A '
          + 'JOIN ACTUATOR_RULES R ON R.ACTUATOR_ID = A.ID LEFT JOIN ICON_LIST I ON I.ID = A.ICON WHERE R.GA_GID = ? ORDER BY A.ID', apartment);
      }
      if (!rows.length && tables.has('ACTUATOR_LIST')) {
        rows = all('SELECT * FROM ACTUATOR_LIST ORDER BY ID');
      }
      const actuators = rows.map((r): Actuator => ({
        name: field(r, 'NAME') || 'Attuatore', command: field(r, 'MSG'), target: gid(field(r, 'GID_PE')),
        kind: field(r, 'ICON').toUpperCase() === 'DOOR' ? 'lock' : 'switch',
      })).filter((a) => validCommand(a.command));

      let camera = '';
      let panels: Panel[] = [];
      if (tables.has('PHONEBOOK')) {
        const book = all('SELECT * FROM PHONEBOOK ORDER BY ID');
        camera = gid(field(book.find((r) => field(r, 'GID') === apartment) ?? {}, 'AUTO'))
          || book.filter((r) => ['PE', 'PE_EXT'].includes(field(r, 'TYPE').toUpperCase())).map((r) => gid(field(r, 'GID'))).find(Boolean)
          || '';
        panels = book
          .filter((r) => ['PE', 'PE_EXT'].includes(field(r, 'TYPE').toUpperCase()))
          .map((r) => ({ gid: gid(field(r, 'GID')), name: field(r, 'NAME'), type: field(r, 'TYPE') }))
          .filter((x) => x.gid);
      }
      return { actuators, camera, door: actuators.find((a) => a.kind === 'lock' && a.target)?.target ?? '', panels };
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
