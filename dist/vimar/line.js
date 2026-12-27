/**
 * The single SIP line, and who may use it. This is the only place that decides
 * to call, hang up, or drop a view: the sessions of Home say what they want
 * (`open`, `close`) and are told what they get (`attach`, `end`), each by name.
 * There is no "the media is over" broadcast, so that the end of an old call can
 * never close a session that waits for the next one.
 *
 * Rules:
 *  - a ring comes first: it takes the line from a silent view, never from a conversation;
 *  - among views the last one opened decides the panel; views of the other panel end;
 *  - one call at a time: the old one is over, here and at the cloud, before the next INVITE;
 *  - a call nobody watches any more ends after a short grace.
 */
import { EventEmitter } from 'node:events';
import { errText } from './redact.js';
import { CallError } from './sipClient.js';
/** After another device answered, a view must not call a panel that is busy with it. */
const ELSEWHERE_SETTLE = 15_000;
/** Home closes and reopens a stream when it goes full screen. */
const GRACE = 5000;
/** A call that the panel ended sooner than this is not worth repeating. */
const RESUME_MIN = 5000;
/**
 * A panel that has just hung up refuses a new call: measured on a 40517, 8 calls out of 8
 * placed at once got 603 after 5.5 s, 25 out of 25 placed 5 s later or more were answered.
 */
const COOLDOWN = 6000;
export class Line extends EventEmitter {
    sip;
    o;
    h;
    log;
    trace;
    /** Insertion order: the last one is the newest. */
    views = new Set();
    leg;
    dialing = false;
    /** When somebody began to look at the doorbell shown now: the longest view counts from here, whatever the calls. */
    since = { door: '', at: 0 };
    elsewhereAt = -Infinity;
    grace;
    /** Panel that has just hung up, and when it will take calls again. */
    cooling = { door: '', until: -Infinity };
    wait;
    limit;
    count = 0;
    running = false;
    dirty = false;
    stopped = false;
    constructor(sip, o, h, log, trace) {
        super();
        this.sip = sip;
        this.o = o;
        this.h = h;
        this.log = log;
        this.trace = trace;
        this.setMaxListeners(30);
        sip.on('ring', (r) => this.onRing(r));
        sip.on('ringEnded', (r, why) => this.onRingEnded(r, why));
        sip.on('callStarted', (c) => this.onCallStarted(c));
        sip.on('callEnded', (c, why) => this.onCallEnded(c, why));
        sip.on('trace', (step) => this.trace(step, { chiamata: this.leg?.tag }));
        sip.mayYield = (panel) => this.mayYield(panel);
    }
    stop() {
        this.stopped = true;
        clearTimeout(this.wait);
        clearTimeout(this.grace);
        clearTimeout(this.limit);
    }
    get media() {
        return this.sip.currentCall?.media ?? this.sip.currentRing?.media;
    }
    /** Someone else is known to be talking with the panel. */
    busyElsewhere() {
        this.elsewhereAt = performance.now();
    }
    // ─── views ──────────────────────────────────────────────────────────
    open(v) {
        clearTimeout(this.grace);
        const ring = this.sip.currentRing;
        if (ring && this.h.doorOf(ring.caller) !== v.door) {
            v.end('sta suonando l’altra targa');
            return;
        }
        const others = [...this.views].filter((x) => x.door !== v.door);
        if (this.since.door !== v.door || !this.views.size) {
            this.since = { door: v.door, at: performance.now() };
        }
        this.views.add(v);
        this.trace('vista aperta', { vista: v.tag, porta: v.door, viste: this.views.size, chiamata: this.leg?.tag });
        this.endViews(others, 'si guarda l’altra targa');
        const leg = this.leg;
        if (leg && !leg.dropped && leg.door === v.door && leg.media) {
            v.attach(leg.media, leg.tag);
        }
        if (ring && this.o.answerOnView) {
            void this.answer();
        }
        this.settle();
    }
    close(v) {
        if (!this.views.delete(v)) {
            return;
        }
        this.trace('vista chiusa', { vista: v.tag, viste: this.views.size, chiamata: this.leg?.tag });
        this.settle();
    }
    /** Voice from the phone, PCMU. */
    voice(v, ulaw) {
        if (this.views.has(v) && this.leg?.door === v.door) {
            this.sip.currentCall?.media.sendAudio(ulaw);
        }
    }
    /** The person started talking: it answers a ring, and a view becomes a conversation. */
    talk(v) {
        const leg = this.leg;
        if (!this.views.has(v) || leg?.door !== v.door || leg.talking) {
            return;
        }
        if (this.sip.currentRing) {
            void this.answer();
        }
        else if (this.sip.currentCall) {
            leg.talking = true;
            this.trace('conversazione', { vista: v.tag, chiamata: leg.tag });
            this.armLimit();
        }
    }
    async answer() {
        if (!this.sip.currentRing) {
            return;
        }
        try {
            await this.sip.answer();
        }
        catch (e) {
            this.log.warn(`risposta allo squillo non riuscita: ${errText(e)}`);
        }
    }
    viewsOf(door) {
        return [...this.views].filter((v) => v.door === door);
    }
    endViews(list, reason) {
        // Out of the set first: whatever `end` calls back finds them gone.
        list.forEach((v) => this.views.delete(v));
        for (const v of list) {
            this.trace('vista terminata', { vista: v.tag, motivo: reason });
            v.end(reason);
        }
    }
    /** Doorbell to show, undefined when nobody is looking. */
    get wanted() {
        return [...this.views].at(-1)?.door;
    }
    // ─── the line ───────────────────────────────────────────────────────
    /** Brings the line to what the views want. One step at a time, whoever asks and however often. */
    settle() {
        const leg = this.leg;
        const want = this.wanted;
        if (this.dialing && leg && !leg.dropped && want !== undefined && want !== leg.door) {
            this.trace('chiamata superata', { chiamata: leg.tag });
            leg.dropped = true;
            this.sip.cancelDial();
        }
        clearTimeout(this.grace);
        if (want === undefined && leg && !leg.dropped && !this.sip.currentRing) {
            // A ring that was only looked at keeps ringing.
            this.grace = setTimeout(() => this.release(), this.o.graceMs ?? GRACE);
        }
        this.dirty = true;
        if (!this.running) {
            this.running = true;
            void this.run().finally(() => {
                this.running = false;
            });
        }
    }
    /** The grace is over and nobody came back. */
    release() {
        const leg = this.leg;
        if (this.views.size || !leg || this.sip.currentRing) {
            return;
        }
        this.trace('nessuno guarda', { chiamata: leg.tag });
        leg.dropped = true;
        if (this.dialing) {
            this.sip.cancelDial();
        }
        this.settle();
    }
    async run() {
        while (this.dirty && !this.stopped) {
            this.dirty = false;
            try {
                await this.step();
            }
            catch (e) {
                this.log.warn(`linea: ${errText(e)}`);
            }
        }
    }
    async step() {
        if (this.sip.currentRing) {
            return;
        }
        const want = this.wanted;
        const { leg } = this;
        if (this.sip.currentCall && leg) {
            if (leg.dropped || (want !== undefined && want !== leg.door)) {
                leg.dropped = true;
                await this.sip.hangup();
                this.dirty = true;
            }
            return;
        }
        if (want === undefined) {
            return;
        }
        if (performance.now() - this.elsewhereAt < ELSEWHERE_SETTLE) {
            this.log.warn('video non disponibile: un altro dispositivo è in conversazione con la targa');
            this.endViews(this.viewsOf(want), 'targa occupata da un altro dispositivo');
            this.dirty = true;
            return;
        }
        const cool = this.cooling.door === want ? this.cooling.until - performance.now() : 0;
        if (cool > 0) {
            this.trace('attendo che la targa accetti chiamate', { porta: want, ms: Math.round(cool) });
            clearTimeout(this.wait);
            this.wait = setTimeout(() => this.settle(), cool);
            return;
        }
        await this.dial(want);
        this.dirty = true;
    }
    async dial(door) {
        const leg = { tag: `c${++this.count}`, door, talking: false, dropped: false };
        this.leg = leg;
        this.dialing = true;
        const early = performance.now() < this.cooling.until;
        this.cooling.until = -Infinity;
        const call = async (panel) => {
            this.log.info(`chiamo la targa ${panel}`);
            this.trace('chiamata', { chiamata: leg.tag, targa: panel });
            await this.sip.dial(panel, (m) => {
                this.h.prepare(m, panel, false);
                this.adopt(leg, m);
            });
        };
        try {
            const target = this.h.target(door);
            try {
                await call(target);
            }
            catch (e) {
                const other = e instanceof CallError && (e.code === 404 || e.code === 604) && !leg.dropped ? this.h.fallback(target) : '';
                if (!other || other === target) {
                    throw e;
                }
                this.log.info('targa predefinita inesistente: chiamo l’ultima che ha suonato');
                await call(other);
            }
        }
        catch (e) {
            this.trace('chiamata non riuscita', { chiamata: leg.tag, motivo: errText(e) });
            if (this.leg === leg) {
                this.leg = undefined;
            }
            if (!leg.dropped && early && e instanceof CallError && e.code === 603) {
                // Another panel of the plant had just hung up: that was the cooldown, not a refusal.
                this.trace('richiamo dopo il rifiuto', { porta: door });
            }
            else if (!leg.dropped) {
                if (this.viewsOf(door).length) {
                    this.log.warn(`video non disponibile: ${errText(e)}`);
                }
                this.endViews(this.viewsOf(door), 'chiamata non riuscita');
            }
        }
        finally {
            this.dialing = false;
        }
    }
    adopt(leg, m) {
        leg.media = m;
        m.once('firstPacket', () => this.trace('primo RTP video dalla targa', { chiamata: leg.tag }));
        m.once('picture', (damaged) => this.trace(`primo fotogramma chiave${damaged ? ' (danneggiato)' : ''}`, { chiamata: leg.tag }));
        this.emit('media', m, leg.door);
        if (!leg.dropped) {
            this.viewsOf(leg.door).forEach((v) => v.attach(m, leg.tag));
        }
    }
    onCallStarted(call) {
        this.log.info(call.incoming ? 'risposto allo squillo' : 'collegato alla targa');
        this.trace('collegato', { chiamata: this.leg?.tag });
        if (this.leg) {
            this.leg.talking = call.incoming;
        }
        this.armLimit();
        this.settle();
    }
    onCallEnded(call, why) {
        clearTimeout(this.limit);
        const leg = this.leg;
        this.leg = undefined;
        this.log.info(why === 'remote' ? 'chiamata chiusa dalla targa' : 'chiamata terminata');
        this.trace('chiamata finita', { chiamata: leg?.tag, motivo: why, durata: Date.now() - call.startedAt });
        if (!leg) {
            return;
        }
        if (why === 'elsewhere') {
            this.busyElsewhere();
        }
        if (why === 'remote') {
            this.cooling = { door: leg.door, until: performance.now() + this.cooldown };
        }
        if (why === 'hangup' || why === 'yielded') {
            return; // decided here: whoever decided has already dealt with the views
        }
        const resume = why === 'remote' && this.o.resumeView && !leg.talking && !leg.dropped
            && Date.now() - call.startedAt >= (this.o.resumeMinMs ?? RESUME_MIN) && this.viewLeft() > this.cooldown + 2000;
        if (resume && this.viewsOf(leg.door).length) {
            this.log.info(`Casa sta ancora guardando: richiamo la targa fra ${Math.round(this.cooldown / 1000)} s`);
            this.viewsOf(leg.door).forEach((v) => v.hold());
        }
        else {
            this.endViews(this.viewsOf(leg.door), why === 'remote' ? 'chiusa dalla targa' : `chiamata finita (${why})`);
        }
        this.settle();
    }
    get cooldown() {
        return this.o.cooldownMs ?? COOLDOWN;
    }
    viewLeft() {
        return this.since.at + this.o.maxViewSeconds * 1000 - performance.now();
    }
    armLimit() {
        clearTimeout(this.limit);
        const { leg } = this;
        const call = this.sip.currentCall;
        if (!leg || !call) {
            return;
        }
        const callLeft = call.startedAt + this.o.maxCallSeconds * 1000 - Date.now();
        const left = leg.talking ? callLeft : Math.min(callLeft, this.viewLeft());
        this.limit = setTimeout(() => {
            this.log.info('durata massima raggiunta: chiudo la chiamata');
            leg.dropped = true;
            this.endViews(this.viewsOf(leg.door), 'durata massima');
            this.settle();
        }, Math.max(0, left));
    }
    // ─── ring ───────────────────────────────────────────────────────────
    /** An INVITE came while the line is ours. True: the line has been freed for it. */
    mayYield(panel) {
        const { leg } = this;
        if (this.sip.currentRing || leg?.talking) {
            return false;
        }
        // Some plants echo our own call back while it is being placed: that is not a visitor.
        if (this.dialing && leg && !leg.dropped && this.h.target(leg.door) === panel) {
            return false;
        }
        this.trace('linea ceduta allo squillo', { chiamata: leg?.tag, targa: panel });
        if (leg) {
            leg.dropped = true;
        }
        return true;
    }
    onRing(r) {
        clearTimeout(this.grace);
        const door = this.h.doorOf(r.caller);
        const leg = { tag: `q${++this.count}`, door, talking: false, dropped: false };
        this.leg = leg;
        this.log.info(`squillo${r.hasVideo ? ' con anteprima video' : ''}`);
        this.trace('squillo', { chiamata: leg.tag, targa: r.caller });
        this.endViews([...this.views].filter((v) => v.door !== door), 'sta suonando l’altra targa');
        if (r.media) {
            this.h.prepare(r.media, r.caller, true);
            this.adopt(leg, r.media);
        }
        this.emit('ring', r.caller);
        if (this.o.answerOnView && this.views.size) {
            void this.answer();
        }
    }
    onRingEnded(_r, why) {
        const leg = this.leg;
        this.leg = undefined;
        if (why === 'elsewhere') {
            this.busyElsewhere();
        }
        this.log.info(why === 'elsewhere' ? 'squillo: ha risposto un altro dispositivo' : 'squillo terminato');
        this.trace('squillo finito', { chiamata: leg?.tag, motivo: why });
        if (leg) {
            this.endViews(this.viewsOf(leg.door), 'squillo finito');
        }
        this.settle();
    }
}
