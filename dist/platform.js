import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readPlants } from './config.js';
import { Doorbell, setInfo, setupButton, setupLock } from './homekit/accessories.js';
import { findFfmpeg } from './homekit/ffmpeg.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import { Plant } from './vimar/plant.js';
import { credentialsFromQr, readQrImage } from './vimar/qr.js';
import { Redactor, SafeLog, errText } from './vimar/redact.js';
export class VimarElvoxPlatform {
    config;
    api;
    log;
    cached = new Map();
    plants = [];
    doorbells = [];
    /** Accessories in use now: the other cached ones are leftovers of an old configuration. */
    used = new Set();
    constructor(log, config, api) {
        this.config = config;
        this.api = api;
        const redactor = new Redactor();
        this.log = new SafeLog({
            info: (m) => log.info(m), warn: (m) => log.warn(m), error: (m) => log.error(m), debug: (m) => log.debug(m),
        }, redactor, '', config.debug === true);
        for (const p of Array.isArray(config.plants) ? config.plants : []) {
            redactor.add(typeof p?.pairingQr === 'string' ? p.pairingQr.trim() : undefined);
        }
        api.on('didFinishLaunching', () => {
            this.launch().catch((e) => this.log.error(`avvio non riuscito: ${errText(e)}`));
        });
        api.on('shutdown', () => {
            this.doorbells.forEach((d) => d.stop());
            this.plants.forEach((p) => void p.stop());
        });
    }
    configureAccessory(accessory) {
        this.cached.set(accessory.UUID, accessory);
    }
    async launch() {
        const configs = readPlants(this.config, (m) => this.log.warn(m));
        if (!configs.length) {
            this.log.warn('nessun impianto configurato: aggiungi il QR di abbinamento dell’app VIEW nelle impostazioni del plugin');
        }
        const text = (v) => (typeof v === 'string' ? v.trim() : '');
        const video = configs.some((c) => c.videoDoorbellBeta);
        const ffmpeg = video ? await findFfmpeg(text(this.config.ffmpegPath), this.log) : undefined;
        if (video && !ffmpeg) {
            this.log.error('ffmpeg non trovato: campanello e aperture funzionano, il video no');
        }
        let failed = false;
        const accounts = new Set();
        for (const c of configs) {
            const log = this.log.child(c.name);
            try {
                const credentials = this.credentials(c);
                const account = createHash('sha256').update(`${credentials.user}@${credentials.domain}`).digest('hex').slice(0, 12);
                if (accounts.has(account)) {
                    log.error('stesso QR di un altro impianto già configurato: lo ignoro');
                    continue;
                }
                accounts.add(account);
                this.addPlant(c, credentials, account, ffmpeg, log);
            }
            catch (e) {
                failed = true;
                log.error(`impianto non avviato: ${errText(e)}`);
            }
        }
        if (!failed) {
            // With a plant that did not start, its accessories stay: rooms and automations are not lost.
            this.remove((a) => !this.used.has(a.UUID) && !accounts.has(a.context.account));
        }
    }
    credentials(c) {
        if (c.pairingQr) {
            return credentialsFromQr(c.pairingQr);
        }
        if (c.pairingQrImage) {
            return credentialsFromQr(readQrImage(c.pairingQrImage));
        }
        throw new Error('manca il QR di abbinamento');
    }
    addPlant(c, credentials, account, ffmpeg, log) {
        const device = typeof this.config.deviceName === 'string' ? this.config.deviceName.replace(/[^\x20-\x7e]/g, '').trim() : '';
        const plant = new Plant({
            ...c, credentials, deviceName: device || 'Homebridge',
            storageDir: join(this.api.user.storagePath(), 'vimar-elvox'),
        }, log);
        this.plants.push(plant);
        if (c.videoDoorbellBeta) {
            this.addDoorbell(c, plant, credentials, account, ffmpeg, log);
        }
        else {
            log.info('modalità solo attuatori: squillo, risposta e video restano sul Tab e sull’app View');
            this.removeDoorbells(account, log);
        }
        const sync = () => {
            this.syncActuators(c, plant, account, log);
            if (c.videoDoorbellBeta) {
                this.syncPanels(c, plant, account, ffmpeg, log);
            }
        };
        sync();
        plant.on('phonebook', sync);
        plant.start();
    }
    /** The doorbell of the first panel. */
    addDoorbell(c, plant, credentials, account, ffmpeg, log) {
        const uuid = this.doorbellId(account);
        const old = this.cached.get(uuid);
        const accessory = (c.bridged && old) || new this.api.platformAccessory(c.name, uuid, this.api.hap.Categories.VIDEO_DOORBELL);
        accessory.displayName = c.name;
        accessory.context.account = account;
        accessory.context.doorbell = true;
        setInfo(this.api, accessory, credentials.productCode ? `Tab ${credentials.productCode}` : 'Videocitofono Due Fili Plus', account);
        this.doorbells.push(new Doorbell(this.api, accessory, plant, ffmpeg, c, log));
        if (c.bridged) {
            this.publish(accessory);
        }
        else {
            this.remove((a) => a.UUID === uuid);
            this.api.publishExternalAccessories(PLUGIN_NAME, [accessory]);
        }
    }
    doorbellId(account) {
        return this.api.hap.uuid.generate(`${PLUGIN_NAME}:doorbell:${account}`);
    }
    /** Every doorbell of this plant in the bridge, and nothing else: the first by its id, the others by their panel. */
    removeDoorbells(account, log) {
        const main = this.doorbellId(account);
        const n = this.remove((a) => a.UUID === main || (a.context.account === account && !a.context.actuator && !!(a.context.doorbell || a.context.panel)));
        if (n) {
            log.info(`tolti da Casa ${n} campanelli: il videocitofono beta è spento`);
        }
    }
    publish(accessory) {
        this.used.add(accessory.UUID);
        if (this.cached.has(accessory.UUID)) {
            this.api.updatePlatformAccessories([accessory]);
        }
        else {
            this.cached.set(accessory.UUID, accessory);
            this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        }
    }
    remove(which) {
        const gone = [...this.cached.values()].filter(which);
        if (gone.length) {
            gone.forEach((a) => {
                this.cached.delete(a.UUID);
                this.used.delete(a.UUID);
            });
            this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, gone);
        }
        return gone.length;
    }
    /** Extra panels from the phonebook, each as its own bridged doorbell. */
    syncPanels(c, plant, account, ffmpeg, log) {
        const { hap } = this.api;
        const extra = plant.panels.slice(1);
        const keep = new Set();
        for (const panel of extra) {
            const uuid = hap.uuid.generate(`${PLUGIN_NAME}:doorbell:${account}:${panel.gid}`);
            keep.add(uuid);
            if (this.used.has(uuid))
                continue;
            const name = panel.name || `Targa ${panel.gid}`;
            const accessory = this.cached.get(uuid)
                ?? new this.api.platformAccessory(name, uuid, hap.Categories.VIDEO_DOORBELL);
            accessory.displayName = name;
            accessory.context.account = account;
            accessory.context.doorbell = true;
            accessory.context.panel = panel.gid;
            setInfo(this.api, accessory, 'Videocitofono Due Fili Plus', panel.gid);
            const door = plant.actuators.find((a) => a.kind === 'lock' && a.target === panel.gid);
            this.doorbells.push(new Doorbell(this.api, accessory, plant, ffmpeg, { doorName: door?.name || 'Porta', lock: c.lock, relockSeconds: c.relockSeconds, panel: panel.gid }, log));
            this.publish(accessory);
            log.info(`targa aggiuntiva: ${name}`);
        }
        this.remove((a) => a.context.account === account && a.context.panel && !keep.has(a.UUID));
    }
    /** Actuators of the configuration, then those of the phonebook that are not already there. */
    syncActuators(c, plant, account, log) {
        const { hap } = this.api;
        const door = plant.door;
        const id = (a) => `${a.target || door.target}:${a.command}`;
        const wanted = new Map();
        const overrides = new Map();
        for (const a of c.actuators) {
            if (a.command) {
                wanted.set(id(a), a);
            }
            else {
                // Name-only entry: corrects a phonebook actuator, e.g. its onSeconds.
                overrides.set(a.name.toLowerCase(), a);
            }
        }
        for (const a of c.importPhonebook ? plant.actuators : []) {
            // Every phonebook actuator is exposed, including the main door: it is
            // also the lock of the doorbell, but users expect it as its own lock.
            if (!wanted.has(id(a)) && !c.hiddenActuators.includes(a.name.toLowerCase())) {
                const o = overrides.get(a.name.toLowerCase());
                wanted.set(id(a), o ? { ...a, kind: o.kind, onSeconds: o.onSeconds } : a);
            }
        }
        const keep = new Set();
        for (const [key, a] of wanted) {
            const uuid = hap.uuid.generate(`${PLUGIN_NAME}:actuator:${account}:${a.kind}:${key}`);
            keep.add(uuid);
            if (this.used.has(uuid)) {
                continue;
            }
            const accessory = this.cached.get(uuid)
                ?? new this.api.platformAccessory(a.name, uuid, a.kind === 'lock' ? hap.Categories.DOOR_LOCK : hap.Categories.SWITCH);
            accessory.context.account = account;
            accessory.context.actuator = true;
            setInfo(this.api, accessory, 'Attuatore', uuid.slice(0, 12));
            const run = () => plant.command(a.command, a.target);
            const type = a.kind === 'lock' ? hap.Service.LockMechanism : hap.Service.Switch;
            const service = accessory.getService(type) ?? accessory.addService(type, a.name);
            if (a.kind === 'lock') {
                setupLock(this.api, service, c.relockSeconds, run, log);
            }
            else {
                setupButton(this.api, service, run, log, a.onSeconds);
            }
            this.publish(accessory);
            log.info(`attuatore: ${a.name}`);
        }
        this.remove((a) => a.context.account === account && a.context.actuator === true && !keep.has(a.UUID));
    }
}
