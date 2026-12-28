/** One plant: the SIP client, its line, the phonebook and the commands. */
import { EventEmitter } from 'node:events';
import { DEFAULT_CAMERA_TARGET, DEFAULT_DOOR_COMMAND, DEFAULT_DOOR_TARGET, DEFAULT_STATUS_TARGETS, OPEN_CURRENT_COMMAND, OPEN_CURRENT_TARGET, } from '../settings.js';
import { Line } from './line.js';
import { downloadPhonebook, parseInitStatus, parsePhonebook } from './phonebook.js';
import { errText, tracer } from './redact.js';
import { SipClient } from './sipClient.js';
import { Store } from './store.js';
export class Plant extends EventEmitter {
    o;
    log;
    sip;
    store;
    line;
    trace;
    statusTimer;
    statusAsked = false;
    statusSeen;
    fetching = false;
    constructor(o, log) {
        super();
        this.o = o;
        this.log = log;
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
    start() {
        this.sip.start();
    }
    async stop() {
        clearTimeout(this.statusTimer);
        this.line.stop();
        await this.sip.stop();
    }
    get media() {
        return this.line.media;
    }
    get ringing() {
        return !!this.sip.currentRing;
    }
    // ─── panels ─────────────────────────────────────────────────────────
    /**
     * Doorbell a panel belongs to: '' = the main one, which also takes the panels
     * nobody knows, otherwise the id of the extra panel.
     */
    doorOf(panel) {
        return this.panels.slice(1).some((x) => x.gid === panel) ? panel : '';
    }
    targetOf(door) {
        const book = this.store.state.phonebook;
        return door || this.o.cameraTarget || book?.panels?.[0]?.gid || book?.camera || DEFAULT_CAMERA_TARGET;
    }
    onRing(panel) {
        const hasVideo = this.sip.currentRing?.hasVideo;
        if (hasVideo && /^\d{1,10}$/.test(panel) && this.store.state.lastPanel !== panel) {
            this.store.state.lastPanel = panel;
            this.store.save();
        }
        this.emit('ring', panel);
    }
    prepare(m, panel, incoming) {
        // The two directions have different resolutions, hence different parameter sets,
        // and so have the qualities we may ask for.
        const key = `${panel}:${incoming ? 'in' : 'out'}:${this.o.videoKbps}`;
        const known = this.store.state.parameterSets?.[key];
        if (known) {
            m.seedParameterSets(Buffer.from(known[0], 'base64'), Buffer.from(known[1], 'base64'));
        }
        m.on('parameterSets', (sps, pps) => {
            const now = [sps.toString('base64'), pps.toString('base64')];
            const old = this.store.state.parameterSets?.[key];
            if (old?.[0] !== now[0] || old[1] !== now[1]) {
                this.store.state.parameterSets = { ...this.store.state.parameterSets, [key]: now };
                this.store.save();
            }
        });
    }
    // ─── commands ───────────────────────────────────────────────────────
    get actuators() {
        return this.store.state.phonebook?.actuators ?? [];
    }
    get panels() {
        return this.store.state.phonebook?.panels ?? [];
    }
    /** Opens the lock actuator belonging to a panel, e.g. the internal panel's door. */
    async openDoorFor(panel) {
        const known = this.actuators.find((a) => a.kind === 'lock' && a.target === panel);
        await this.command(known?.command || DEFAULT_DOOR_COMMAND, panel);
    }
    get doorTarget() {
        return this.o.doorTarget || this.store.state.phonebook?.door || DEFAULT_DOOR_TARGET;
    }
    /** The panel and the command of the main door. */
    get door() {
        const target = this.doorTarget;
        const known = this.actuators.find((a) => a.kind === 'lock' && (a.target || target) === target);
        return { target, command: this.o.doorCommand || known?.command || DEFAULT_DOOR_COMMAND };
    }
    async openDoor() {
        if (this.o.openCurrent && (this.sip.currentRing || this.sip.currentCall?.incoming)) {
            await this.command(OPEN_CURRENT_COMMAND, OPEN_CURRENT_TARGET);
            return;
        }
        const { target, command } = this.door;
        await this.command(command, target);
    }
    /** Runs a command. Never repeated by itself: a second copy could open twice. */
    async command(command, target = '') {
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
    async askStatus() {
        for (const t of this.o.statusTarget ? [this.o.statusTarget] : DEFAULT_STATUS_TARGETS) {
            try {
                const reply = new Promise((resolve) => {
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
            }
            catch (e) {
                this.log.debug(`stato dell’impianto non letto: ${errText(e)}`);
            }
        }
        if (!this.store.state.phonebook) {
            this.log.info(this.o.videoDoorbellBeta
                ? 'l’impianto non ha fornito la rubrica: uso porta e targa predefinite o quelle in configurazione'
                : 'l’impianto non ha fornito la rubrica: aggiungi gli attuatori nella configurazione');
        }
    }
    onPlantLine(line) {
        const kind = line.split(';', 1)[0].toUpperCase();
        if (kind === 'GET_INIT_STATUS_REPLY') {
            const p = parseInitStatus(line);
            this.log.redactor.add(p.token);
            if (p.token && p.rubrica_ver) {
                this.statusSeen?.();
                void this.fetchPhonebook(p.token, p.rubrica_ver, p.GID || this.o.credentials.gid);
            }
            else {
                this.log.debug('stato dell’impianto senza rubrica');
            }
        }
        else if (kind === 'NEW_PHONEBOOK' && this.o.importPhonebook) {
            clearTimeout(this.statusTimer);
            this.statusTimer = setTimeout(() => void this.askStatus(), 10_000);
        }
        else if (kind === 'C' && /;ANSWERED$/i.test(line) && (!this.sip.busy || this.ringing)) {
            // While a call of ours is up the plant announces that one too: it is not another device.
            this.line.busyElsewhere();
        }
    }
    async fetchPhonebook(token, version, apartment) {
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
            for (const a of book.actuators)
                this.log.debug(`attuatore rubrica: ${a.name} comando=${a.command} target=${a.target || '-'} tipo=${a.kind}`);
            for (const x of book.panels)
                this.log.debug(`targa rubrica: ${x.name || '-'} gid=${x.gid} tipo=${x.type}`);
            this.emit('phonebook');
        }
        catch (e) {
            this.log.warn(`rubrica dell’impianto non letta: ${errText(e)}`);
        }
        finally {
            this.fetching = false;
        }
    }
}
