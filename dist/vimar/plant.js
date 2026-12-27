/** One plant: the SIP client plus the rules on when to call, answer, hang up and open. */
import { EventEmitter } from 'node:events';
import { DEFAULT_CAMERA_TARGET, DEFAULT_DOOR_COMMAND, DEFAULT_DOOR_TARGET, DEFAULT_STATUS_TARGETS, OPEN_CURRENT_COMMAND, OPEN_CURRENT_TARGET, } from '../settings.js';
import { downloadPhonebook, parseInitStatus, parsePhonebook } from './phonebook.js';
import { errText } from './redact.js';
import { CallError, SipClient } from './sipClient.js';
import { Store } from './store.js';
/** After another device answered, a view must not call a panel that is busy with it. */
const ELSEWHERE_SETTLE = 15_000;
/** Home closes and reopens a stream when it goes full screen. */
const VIEW_GRACE = 5000;
export class Plant extends EventEmitter {
    o;
    log;
    sip;
    store;
    views = new Set();
    dialing;
    elsewhereAt = 0;
    limit;
    grace;
    voiceHeard = false;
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
        }, log);
        this.sip.on('registered', (up) => {
            this.emit('registered', up);
            if (up && !this.statusAsked && o.importPhonebook) {
                this.statusAsked = true;
                this.statusTimer = setTimeout(() => void this.askStatus(), 3000);
            }
        });
        this.sip.on('ring', (r) => this.onRing(r));
        this.sip.on('ringEnded', (_r, why) => this.onRingEnded(why));
        this.sip.on('callStarted', (call) => {
            this.voiceHeard = false;
            this.armLimit(call.incoming ? o.maxCallSeconds : Math.min(o.maxViewSeconds, o.maxCallSeconds), call.startedAt);
            this.log.info(call.incoming ? 'risposto allo squillo' : 'collegato alla targa');
            if (!this.views.size) {
                this.scheduleHangup();
            }
        });
        this.sip.on('callEnded', (_c, why) => {
            clearTimeout(this.limit);
            if (why === 'elsewhere') {
                this.elsewhereAt = Date.now();
            }
            this.log.info(why === 'remote' ? 'chiamata chiusa dalla targa' : 'chiamata terminata');
            this.emit('mediaEnded');
            // The panel closes a silent view after ~11s. If Home is still watching,
            // redial at once so the picture continues instead of looping.
            if (why === 'remote' && this.views.size && !this.sip.currentRing) {
                this.log.info('vista ancora aperta: richiamo la targa');
                this.dialing ??= this.dial(this.wantedPanel).finally(() => {
                    this.dialing = undefined;
                });
                this.dialing.catch(() => undefined);
            }
        });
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
        clearTimeout(this.grace);
        clearTimeout(this.limit);
        await this.sip.stop();
    }
    mediaPanel = '';
    get media() {
        return this.sip.currentCall?.media ?? this.sip.currentRing?.media;
    }
    /** Panel the current media belongs to, '' when none. */
    get currentPanel() {
        return this.media ? this.mediaPanel : '';
    }
    get ringing() {
        return !!this.sip.currentRing;
    }
    // ─── ring ───────────────────────────────────────────────────────────
    onRing(r) {
        this.log.info(`squillo${r.hasVideo ? ' con anteprima video' : ''}`);
        if (r.media) {
            this.adopt(r.media, r.caller, true);
        }
        if (r.hasVideo && /^\d{1,10}$/.test(r.caller) && this.store.state.lastPanel !== r.caller) {
            this.store.state.lastPanel = r.caller;
            this.store.save();
        }
        this.emit('ring', r.caller);
        if (this.o.answerOnView && this.views.size) {
            void this.answer();
        }
    }
    onRingEnded(why) {
        if (why === 'elsewhere') {
            this.elsewhereAt = Date.now();
        }
        this.log.info(why === 'elsewhere' ? 'squillo: ha risposto un altro dispositivo' : 'squillo terminato');
        this.emit('mediaEnded');
    }
    adopt(m, panel, incoming) {
        // The two directions have different resolutions, hence different parameter sets.
        const key = `${panel}:${incoming ? 'in' : 'out'}`;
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
        this.mediaPanel = panel;
        this.emit('media', m, panel);
    }
    // ─── views ──────────────────────────────────────────────────────────
    /**
     * Someone opened the camera. During a ring they see the preview, otherwise the
     * panel is called. Resolves when there is media to show; `id` closes the view.
     */
    wantedPanel = '';
    async openView(id, panel = '') {
        clearTimeout(this.grace);
        this.views.add(id);
        this.wantedPanel = panel || this.wantedPanel;
        const wanted = panel || this.panels[0]?.gid || '';
        // A call with the other panel must end before this one can be called:
        // the plant has a single SIP line, so wait for it instead of reusing it.
        if ((this.sip.currentRing || this.sip.currentCall) && wanted && this.currentPanel && this.currentPanel !== wanted) {
            // Switch panels fast: hang up and redial as soon as the line frees,
            // checking every 50ms instead of waiting on a slow poll.
            const ended = new Promise((resolve) => {
                const check = () => {
                    if (!this.sip.currentRing && !this.sip.currentCall) {
                        resolve();
                    }
                    else {
                        setTimeout(check, 50);
                    }
                };
                check();
                setTimeout(resolve, 4000);
            });
            await this.sip.hangup();
            await ended;
        }
        if (this.sip.currentRing) {
            if (this.o.answerOnView) {
                await this.answer();
            }
            return;
        }
        if (this.sip.currentCall) {
            return;
        }
        if (Date.now() - this.elsewhereAt < ELSEWHERE_SETTLE) {
            throw new CallError('un altro dispositivo è in conversazione con la targa');
        }
        this.dialing ??= this.dial(panel).finally(() => {
            this.dialing = undefined;
        });
        await this.dialing;
    }
    closeView(id) {
        if (this.views.delete(id) && !this.views.size) {
            this.scheduleHangup();
        }
    }
    scheduleHangup() {
        clearTimeout(this.grace);
        this.grace = setTimeout(() => {
            // A ring that was only looked at keeps ringing.
            if (!this.views.size && (this.sip.currentCall || this.dialing)) {
                void this.sip.hangup();
            }
        }, VIEW_GRACE);
    }
    async dial(panel = '') {
        const saved = this.store.state;
        const chosen = panel || this.o.cameraTarget || saved.phonebook?.panels?.[0]?.gid || saved.phonebook?.camera || '';
        const first = chosen || DEFAULT_CAMERA_TARGET;
        this.log.info(`chiamo la targa ${first}`);
        const call = (t) => this.sip.dial(t, (m) => this.adopt(m, t, false));
        try {
            await call(first);
        }
        catch (e) {
            const last = saved.lastPanel;
            if (e instanceof CallError && (e.code === 404 || e.code === 604) && !this.o.cameraTarget && last && last !== first) {
                this.log.info('targa predefinita inesistente: chiamo l’ultima che ha suonato');
                await call(last);
                return;
            }
            throw e;
        }
    }
    armLimit(seconds, startedAt) {
        clearTimeout(this.limit);
        this.limit = setTimeout(() => {
            this.log.info('durata massima raggiunta: chiudo la chiamata');
            void this.sip.hangup();
        }, Math.max(0, startedAt + seconds * 1000 - Date.now()));
    }
    /** Voice from the phone, PCMU. */
    sendVoice(ulaw) {
        this.sip.currentCall?.media.sendAudio(ulaw);
    }
    /** The person started talking: it answers a ring, and a view becomes a conversation. */
    talk() {
        const call = this.sip.currentCall;
        if (this.sip.currentRing) {
            void this.answer();
        }
        else if (call && !call.incoming && !this.voiceHeard) {
            this.voiceHeard = true;
            this.armLimit(this.o.maxCallSeconds, call.startedAt);
        }
    }
    async answer() {
        try {
            await this.sip.answer();
        }
        catch (e) {
            this.log.warn(`risposta allo squillo non riuscita: ${errText(e)}`);
        }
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
            this.log.info('l’impianto non ha fornito la rubrica: uso porta e targa predefinite o quelle in configurazione');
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
        else if (kind === 'C' && /;ANSWERED$/i.test(line) && !this.sip.currentCall?.incoming) {
            this.elsewhereAt = Date.now();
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
