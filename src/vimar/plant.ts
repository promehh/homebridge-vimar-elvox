/** One plant: the SIP client, its line, the phonebook and the commands. */
import { EventEmitter } from 'node:events';
import {
  DEFAULT_CAMERA_TARGET, DEFAULT_DOOR_COMMAND, DEFAULT_DOOR_TARGET, DEFAULT_STATUS_TARGETS, OPEN_CURRENT_COMMAND, OPEN_CURRENT_TARGET,
} from '../settings.js';
import { Line, type LineOptions } from './line.js';
import type { MediaSession } from './media.js';
import { type Actuator, type Panel, downloadPhonebook, parseInitStatus, parsePhonebook } from './phonebook.js';
import type { Credentials } from './qr.js';
import { type SafeLog, type Trace, errText, tracer } from './redact.js';
import { SipClient } from './sipClient.js';
import { Store } from './store.js';

export interface PlantOptions extends LineOptions {
  credentials: Credentials;
  deviceName: string;
  cameraTarget: string;
  doorTarget: string;
  doorCommand: string;
  statusTarget: string;
  openCurrent: boolean;
  importPhonebook: boolean;
  videoKbps: number;
  /** Rings, calls and video. Off: only phonebook and commands. */
  videoDoorbellBeta: boolean;
  storageDir: string;
}

export interface PlantEvents {
  /** Panel that rings. */
  ring: [string];
  /** New media, and the doorbell it belongs to ('' = the main one). */
  media: [MediaSession, string];
  registered: [boolean];
  phonebook: [];
}

export class Plant extends EventEmitter<PlantEvents> {
  readonly sip: SipClient;
  private readonly store: Store;
  readonly line: Line;
  readonly trace: Trace;
  private statusTimer?: NodeJS.Timeout;
  private statusAsked = false;
  private statusSeen?: () => void;
  private fetching = false;

  constructor(private readonly o: PlantOptions, private readonly log: SafeLog) {
    super();
    this.setMaxListeners(30);
    const c = o.credentials;
    log.redactor.add(c.password, c.user, c.domain, c.domain.split('.')[0]);
    this.store = new Store(o.storageDir, `${c.user}@${c.domain}`, log);
    log.redactor.add(this.store.state.imei, this.store.state.uuid);
    this.sip = new SipClient({
      credentials: c, deviceName: o.deviceName, imei: this.store.state.imei, uuid: this.store.state.uuid, videoKbps: o.videoKbps,
      calls: o.videoDoorbellBeta,
    }, log);

    this.sip.on('registered', (up) => {
      this.emit('registered', up);
      if (up && !this.statusAsked && o.importPhonebook) {
        this.statusAsked = true;
        this.statusTimer = setTimeout(() => void this.askStatus(), 3000);
      }
    });
    this.trace = tracer(log);
    this.line = new Line(this.sip, o, {
      target: (door) => this.targetOf(door),
      // Only the main doorbell guesses its panel: the others have the one of the phonebook.
      fallback: (target) => (o.cameraTarget || this.panels.slice(1).some((x) => x.gid === target) ? '' : this.store.state.lastPanel ?? ''),
      doorOf: (panel) => this.doorOf(panel),
      prepare: (m, panel, incoming) => this.prepare(m, panel, incoming),
    }, log, this.trace);
    this.line.on('ring', (panel) => this.onRing(panel));
    this.line.on('media', (m, door) => this.emit('media', m, door));
    this.sip.on('plantMessage', (body) => {
      for (const line of body.split(/\r?\n/)) {
        this.onPlantLine(line.trim());
      }
    });
  }

  start(): void {
    this.sip.start();
  }

  async stop(): Promise<void> {
    clearTimeout(this.statusTimer);
    this.line.stop();
    await this.sip.stop();
  }

  get media(): MediaSession | undefined {
    return this.line.media;
  }

  get ringing(): boolean {
    return !!this.sip.currentRing;
  }

  // ─── panels ─────────────────────────────────────────────────────────

  /**
   * Doorbell a panel belongs to: '' = the main one, which also takes the panels
   * nobody knows, otherwise the id of the extra panel.
   */
  doorOf(panel: string): string {
    return this.panels.slice(1).some((x) => x.gid === panel) ? panel : '';
  }

  private targetOf(door: string): string {
    const book = this.store.state.phonebook;
    return door || this.o.cameraTarget || book?.panels?.[0]?.gid || book?.camera || DEFAULT_CAMERA_TARGET;
  }

  private onRing(panel: string): void {
    const hasVideo = this.sip.currentRing?.hasVideo;
    if (hasVideo && /^\d{1,10}$/.test(panel) && this.store.state.lastPanel !== panel) {
      this.store.state.lastPanel = panel;
      this.store.save();
    }
    this.emit('ring', panel);
  }

  private prepare(m: MediaSession, panel: string, incoming: boolean): void {
    // The two directions have different resolutions, hence different parameter sets,
    // and so have the qualities we may ask for.
    const key = `${panel}:${incoming ? 'in' : 'out'}:${this.o.videoKbps}`;
    const known = this.store.state.parameterSets?.[key];
    if (known) {
      m.seedParameterSets(Buffer.from(known[0], 'base64'), Buffer.from(known[1], 'base64'));
    }
    m.on('parameterSets', (sps, pps) => {
      const now: [string, string] = [sps.toString('base64'), pps.toString('base64')];
      const old = this.store.state.parameterSets?.[key];
      if (old?.[0] !== now[0] || old[1] !== now[1]) {
        this.store.state.parameterSets = { ...this.store.state.parameterSets, [key]: now };
        this.store.save();
      }
    });
  }

  // ─── commands ───────────────────────────────────────────────────────

  get actuators(): Actuator[] {
    return this.store.state.phonebook?.actuators ?? [];
  }

  get panels(): Panel[] {
    return this.store.state.phonebook?.panels ?? [];
  }

  /** Opens the lock actuator belonging to a panel, e.g. the internal panel's door. */
  async openDoorFor(panel: string): Promise<void> {
    const known = this.actuators.find((a) => a.kind === 'lock' && a.target === panel);
    await this.command(known?.command || DEFAULT_DOOR_COMMAND, panel);
  }

  private get doorTarget(): string {
    return this.o.doorTarget || this.store.state.phonebook?.door || DEFAULT_DOOR_TARGET;
  }

  /** The panel and the command of the main door. */
  get door(): { target: string; command: string } {
    const target = this.doorTarget;
    const known = this.actuators.find((a) => a.kind === 'lock' && (a.target || target) === target);
    return { target, command: this.o.doorCommand || known?.command || DEFAULT_DOOR_COMMAND };
  }

  async openDoor(): Promise<void> {
    if (this.o.openCurrent && (this.sip.currentRing || this.sip.currentCall?.incoming)) {
      await this.command(OPEN_CURRENT_COMMAND, OPEN_CURRENT_TARGET);
      return;
    }
    const { target, command } = this.door;
    await this.command(command, target);
  }

  /** Runs a command. Never repeated by itself: a second copy could open twice. */
  async command(command: string, target = ''): Promise<void> {
    const to = target || this.doorTarget;
    const r = await this.sip.sendMessage(to, command, 'command');
    if (r.ok) {
      this.log.info(`comando ${command} eseguito`);
      return;
    }
    if (r.code === 202) {
      throw new Error(`comando ${command}: accodato dal cloud, nessun dispositivo lo ha confermato`);
    }
    throw new Error(r.code === null
      ? `comando ${command}: nessuna conferma (potrebbe comunque essere arrivato)`
      : `comando ${command}: rifiutato (${r.code})`);
  }

  // ─── phonebook ──────────────────────────────────────────────────────

  private async askStatus(): Promise<void> {
    for (const t of this.o.statusTarget ? [this.o.statusTarget] : DEFAULT_STATUS_TARGETS) {
      try {
        const reply = new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), 25_000);
          this.statusSeen = () => {
            clearTimeout(timer);
            resolve(true);
          };
        });
        const r = await this.sip.sendMessage(t, 'GET_INIT_STATUS', 'blue');
        if ((r.ok || r.code === 202 || r.code === null) && await reply) {
          return;
        }
        this.statusSeen?.();
      } catch (e) {
        this.log.debug(`stato dell’impianto non letto: ${errText(e)}`);
      }
    }
    if (!this.store.state.phonebook) {
      this.log.info(this.o.videoDoorbellBeta
        ? 'l’impianto non ha fornito la rubrica: uso porta e targa predefinite o quelle in configurazione'
        : 'l’impianto non ha fornito la rubrica: aggiungi gli attuatori nella configurazione');
    }
  }

  private onPlantLine(line: string): void {
    const kind = line.split(';', 1)[0].toUpperCase();
    if (kind === 'GET_INIT_STATUS_REPLY') {
      const p = parseInitStatus(line);
      this.log.redactor.add(p.token);
      if (p.token && p.rubrica_ver) {
        this.statusSeen?.();
        void this.fetchPhonebook(p.token, p.rubrica_ver, p.GID || this.o.credentials.gid);
      } else {
        this.log.debug('stato dell’impianto senza rubrica');
      }
    } else if (kind === 'NEW_PHONEBOOK' && this.o.importPhonebook) {
      clearTimeout(this.statusTimer);
      this.statusTimer = setTimeout(() => void this.askStatus(), 10_000);
    } else if (kind === 'C' && /;ANSWERED$/i.test(line) && (!this.sip.busy || this.ringing)) {
      // While a call of ours is up the plant announces that one too: it is not another device.
      this.line.busyElsewhere();
    }
  }

  private async fetchPhonebook(token: string, version: string, apartment: string): Promise<void> {
    if (this.fetching || (this.store.state.phonebook?.version === version && this.store.state.phonebook.panels)) {
      return;
    }
    this.fetching = true;
    try {
      const { domain, proxy } = this.o.credentials;
      const book = await parsePhonebook(await downloadPhonebook(domain, proxy, token, version), apartment);
      this.store.state.phonebook = { ...book, version };
      this.store.save();
      this.log.info(`rubrica dell’impianto letta: ${book.actuators.length} attuatori, ${book.panels.length} targhe`);
      for (const a of book.actuators) this.log.debug(`attuatore rubrica: ${a.name} comando=${a.command} target=${a.target || '-'} tipo=${a.kind}`);
      for (const x of book.panels) this.log.debug(`targa rubrica: ${x.name || '-'} gid=${x.gid} tipo=${x.type}`);
      this.emit('phonebook');
    } catch (e) {
      this.log.warn(`rubrica dell’impianto non letta: ${errText(e)}`);
    } finally {
      this.fetching = false;
    }
  }
}
