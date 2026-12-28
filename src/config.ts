/** Reading the user's configuration: everything is checked here, one bad plant does not stop the others. */
import type { PlatformConfig } from 'homebridge';
import { type ActuatorKind, validCommand, validTarget } from './vimar/phonebook.js';

export interface ActuatorConfig {
  name: string;
  command: string;
  target: string;
  kind: ActuatorKind;
  /** How long a switch stays on in HomeKit, to mirror a timed load such as stair lights. */
  onSeconds?: number;
}

export interface PlantConfig {
  name: string;
  /** Doorbell, video and voice in Home. Off: only the actuators, and rings are left to the Tab and the View app. */
  videoDoorbellBeta: boolean;
  pairingQr: string;
  pairingQrImage: string;
  doorName: string;
  lock: boolean;
  relockSeconds: number;
  cameraTarget: string;
  doorTarget: string;
  doorCommand: string;
  statusTarget: string;
  openCurrent: boolean;
  answerOnView: boolean;
  resumeView: boolean;
  importPhonebook: boolean;
  bridged: boolean;
  /** Bandwidth asked of the panel, kbit/s. */
  videoKbps: number;
  maxViewSeconds: number;
  maxCallSeconds: number;
  hiddenActuators: string[];
  actuators: ActuatorConfig[];
}

type Raw = Record<string, unknown>;

const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const num = (v: unknown, def: number, min: number, max: number): number => {
  const n = Number(v);
  return v === undefined || v === null || v === '' || !Number.isFinite(n) ? def : Math.min(max, Math.max(min, n));
};

export function readPlants(config: PlatformConfig, warn: (m: string) => void): PlantConfig[] {
  const list = Array.isArray(config.plants) ? (config.plants as Raw[]) : [];
  return list.filter((p) => p && typeof p === 'object').map((p, i) => {
    const name = text(p.name) || (i ? `Videocitofono ${i + 1}` : 'Videocitofono');
    const target = (key: string): string => {
      const v = text(p[key]);
      if (v && !validTarget(v)) {
        warn(`${name}: "${key}" deve essere un numero, lo ignoro`);
        return '';
      }
      return v;
    };
    let doorCommand = text(p.doorCommand);
    if (doorCommand && !validCommand(doorCommand)) {
      warn(`${name}: "doorCommand" non valido, lo ignoro`);
      doorCommand = '';
    }
    const actuators = (Array.isArray(p.actuators) ? (p.actuators as Raw[]) : []).flatMap((a): ActuatorConfig[] => {
      const out: ActuatorConfig = {
        name: text(a?.name), command: text(a?.command), target: text(a?.target), kind: a?.type === 'switch' ? 'switch' : 'lock', onSeconds: num(a?.onSeconds, 1, 1, 3600),
      };
      if (!out.name || (out.command && !validCommand(out.command)) || (out.target && !validTarget(out.target))) {
        warn(`${name}: attuatore "${out.name || '?'}" incompleto o non valido, lo ignoro`);
        return [];
      }
      return [out];
    });
    return {
      name, doorCommand, actuators,
      videoDoorbellBeta: p.videoDoorbellBeta === true, // nothing but an explicit choice turns it on
      pairingQr: text(p.pairingQr),
      pairingQrImage: text(p.pairingQrImage),
      doorName: text(p.doorName) || 'Porta',
      lock: p.lock !== false,
      relockSeconds: num(p.relockSeconds, 5, 1, 60),
      cameraTarget: target('cameraTarget'),
      doorTarget: target('doorTarget'),
      statusTarget: target('statusTarget'),
      openCurrent: p.openCurrent === true,
      answerOnView: p.answerOnView === true,
      resumeView: p.resumeView !== false,
      importPhonebook: p.importPhonebook !== false,
      bridged: p.bridged === true,
      // `highQuality` is the older setting, still good when the new one is not there.
      videoKbps: [256, 512, 1024, 2048].includes(Number(p.videoKbps)) ? Number(p.videoKbps) : p.highQuality === true ? 2048 : 256,
      maxViewSeconds: num(p.maxViewSeconds, 120, 15, 300),
      maxCallSeconds: num(p.maxCallSeconds, 300, 30, 600),
      hiddenActuators: (Array.isArray(p.hiddenActuators) ? p.hiddenActuators : []).map((x) => text(x).toLowerCase()).filter(Boolean),
    };
  });
}
