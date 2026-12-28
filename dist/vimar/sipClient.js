/**
 * The SIP user agent: registers on the Vimar cloud as one more phone of the
 * plant, takes the ring with early media, calls an entrance panel, sends the
 * MESSAGE commands. One instance per plant.
 *
 * Ported from sip_client.py of ha-vimar-intercom (MIT), see NOTICE.md.
 */
import { randomBytes, randomInt } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { SIP_USER_AGENT } from '../settings.js';
import { DigestAuth, parseChallenge } from './digest.js';
import { MediaSession } from './media.js';
import { errText } from './redact.js';
import { buildSdp, parseSdp, usable } from './sdp.js';
import { SipMessage, tagOf, uriOf } from './sipMessage.js';
import { TlsTransport } from './transport.js';
const ALLOW = 'INVITE,ACK,BYE,CANCEL,OPTIONS,NOTIFY,INFO,MESSAGE,UPDATE';
const PORT = 5070;
const RING_MAX = 90_000;
const CALL_TIMEOUT = 45_000;
const MESSAGE_TIMEOUT = 20_000;
/** Longest wait for the cloud to confirm the end of a call. The line is ours again anyway: requests keep their order. */
const END_TIMEOUT = 2000;
const REGISTER_EXPIRES = 3600;
const REGISTER_EVERY = 120;
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const hex8 = () => randomBytes(4).toString('hex');
const newBranch = () => `z9hG4bK${hex8()}`;
const appCallId = () => Array.from({ length: 10 }, () => ALNUM[randomInt(ALNUM.length)]).join('');
export class CallError extends Error {
    code;
    constructor(message, code = 0) {
        super(message);
        this.code = code;
    }
}
export class SipClient extends EventEmitter {
    o;
    log;
    registered = false;
    /** Asked when a panel rings while the line is ours: true gives the line to the ring. */
    mayYield = () => false;
    transport;
    auth;
    aor;
    transactions = new Map();
    seen = new Map();
    cseq = randomInt(1, 1000);
    /** Tag of the refusals when rings are not ours: they keep no state. */
    refusalTag = hex8();
    ring;
    /** The last ring once over: a repeated INVITE gets the same final answer. */
    lastRing;
    call;
    outgoing;
    proxyChallenge;
    stopped = true;
    renewTimer;
    connecting;
    constructor(o, log) {
        super();
        this.o = o;
        this.log = log;
        const { user, password, domain, proxy } = o.credentials;
        this.aor = `sip:${user}@${domain}`;
        this.auth = new DigestAuth(user, password, domain);
        this.transport = new TlsTransport(proxy, log);
        this.transport.on('message', (raw) => {
            try {
                this.onMessage(raw);
            }
            catch (e) {
                this.log.warn(`messaggio SIP non gestito: ${errText(e)}`);
            }
        });
        this.transport.on('down', () => this.onDown());
    }
    // ─── lifecycle ──────────────────────────────────────────────────────
    start() {
        if (this.stopped) {
            this.stopped = false;
            void this.reconnect();
        }
    }
    async stop() {
        this.stopped = true;
        clearTimeout(this.renewTimer);
        this.outgoing?.cancel();
        if (this.ring) {
            this.decline();
        }
        await this.hangup();
        this.transport.close();
        this.setRegistered(false);
        for (const t of [...this.transactions.values()]) {
            t.fail(new Error('client fermato'));
        }
    }
    setRegistered(v) {
        if (v !== this.registered) {
            this.registered = v;
            this.emit('registered', v);
        }
    }
    onDown() {
        this.setRegistered(false);
        for (const t of [...this.transactions.values()]) {
            t.fail(new Error('connessione al cloud caduta'));
        }
        if (this.ring) {
            this.endRing('connection');
        }
        if (this.call) {
            this.endCall('connection');
        }
        if (!this.stopped) {
            this.log.warn('connessione al cloud Vimar caduta, mi ricollego');
            void this.reconnect();
        }
    }
    reconnect() {
        this.connecting ??= this.connectLoop().finally(() => {
            this.connecting = undefined;
        });
        return this.connecting;
    }
    async connectLoop() {
        clearTimeout(this.renewTimer);
        for (let delay = 2; !this.stopped; delay = Math.min(delay * 2, 64)) {
            let why;
            try {
                await this.transport.connect();
                const r = await this.register();
                if (r === 'ok') {
                    this.log.info('registrato sul cloud Vimar');
                    return;
                }
                if (r === 'refused') {
                    this.log.error('il cloud Vimar rifiuta le credenziali del QR: forse l’abbinamento è stato rimosso dal Tab. '
                        + 'Genera un nuovo QR e aggiornalo in configurazione. Riprovo fra 10 minuti.');
                    delay = 600;
                }
                why = 'registrazione senza risposta';
            }
            catch (e) {
                why = errText(e);
            }
            this.transport.close();
            if (this.stopped) {
                return;
            }
            this.log[delay >= 64 ? 'warn' : 'info'](`cloud Vimar non raggiunto (${why}), riprovo fra ${delay} s`);
            await new Promise((r) => {
                this.renewTimer = setTimeout(r, delay * 1000);
            });
        }
    }
    // ─── requests ───────────────────────────────────────────────────────
    get contact() {
        return `<sip:${this.o.credentials.user}@${this.transport.localIp}:${PORT};transport=tls>`;
    }
    get identity() {
        return [`User-Agent: ${SIP_USER_AGENT}`, `Mobile-IMEI: ${this.o.imei}`, `MyName: ${this.o.deviceName}`];
    }
    get proxyRoute() {
        return `<sip:${this.o.credentials.proxy};transport=tls;lr>`;
    }
    build(method, uri, h) {
        return [
            `${method} ${uri} SIP/2.0`,
            `Via: SIP/2.0/TLS ${this.transport.localIp}:${PORT};branch=${h.branch};rport`,
            `Route: ${h.route}`,
            'Max-Forwards: 70',
            `To: ${h.to}`,
            `From: ${h.from}`,
            `Call-ID: ${h.callId}`,
            `CSeq: ${h.cseq} ${method}`,
            ...(h.extra ?? []),
            `Content-Length: ${Buffer.byteLength(h.body ?? '')}`,
            '',
            h.body ?? '',
        ].join('\r\n');
    }
    /** Sends a request and resolves with its final response, null when none came. */
    request(raw, callId, cseq, timeout) {
        const key = `${callId}|${cseq}`;
        return new Promise((resolve, reject) => {
            const done = (f) => {
                clearTimeout(timer);
                this.transactions.delete(key);
                f();
            };
            const timer = setTimeout(() => done(() => resolve(null)), timeout);
            this.transactions.set(key, {
                onResponse: (m) => {
                    if (m.code >= 200) {
                        done(() => resolve(m));
                    }
                },
                fail: (e) => done(() => reject(e)),
            });
            try {
                this.transport.send(raw);
            }
            catch (e) {
                done(() => reject(e));
            }
        });
    }
    /**
     * A request with its 401/407 handled: a fresh nonce is tried again, the same
     * nonce twice means that the credentials were refused.
     */
    async authenticated(method, uri, callId, timeout, make, preAuth) {
        const nonces = new Set();
        let auth = preAuth ? [`Proxy-Authorization: ${this.auth.header(method, uri, preAuth)}`] : [];
        let last = null;
        for (let i = 0; i < 4; i++) {
            const cseq = ++this.cseq;
            last = await this.request(make(cseq, auth), callId, cseq, timeout);
            const next = last && this.answerChallenge(method, uri, last, nonces);
            if (!next) {
                return last;
            }
            auth = next;
        }
        return last;
    }
    /** The Authorization line answering a 401/407, or null when it is not one we can answer. */
    answerChallenge(method, uri, m, nonces) {
        if (m.code !== 401 && m.code !== 407) {
            return null;
        }
        const challenge = m.all(m.code === 401 ? 'www-authenticate' : 'proxy-authenticate')
            .find((c) => parseChallenge(c).nonce);
        const nonce = challenge ? parseChallenge(challenge).nonce : '';
        if (!challenge || nonces.has(nonce)) {
            return null;
        }
        nonces.add(nonce);
        if (m.code === 407) {
            this.proxyChallenge = challenge;
        }
        return [`${m.code === 401 ? 'Authorization' : 'Proxy-Authorization'}: ${this.auth.header(method, uri, challenge)}`];
    }
    async register() {
        const uri = `sip:${this.o.credentials.domain}`;
        const callId = `reg-${hex8()}`;
        const from = `<${this.aor}>;tag=${hex8()}`;
        const r = await this.authenticated('REGISTER', uri, callId, 15_000, (cseq, auth) => this.build('REGISTER', uri, {
            branch: newBranch(), route: this.proxyRoute, to: `<${this.aor}>`, from, callId, cseq,
            extra: [
                `Contact: ${this.contact};+sip.instance="<urn:uuid:${this.o.uuid}>";expires=${REGISTER_EXPIRES}`,
                ...this.identity, 'Supported: replaces,outbound,gruu', `Allow: ${ALLOW}`, ...auth,
            ],
        }));
        if (r?.code !== 200) {
            this.setRegistered(false);
            if (r) {
                this.log.debug(`REGISTER: risposta ${r.code}`);
            }
            return r && [401, 403, 404, 407].includes(r.code) ? 'refused' : 'failed';
        }
        // What the registrar granted to this contact, which may be less than asked.
        const mine = r.all('contact').join(',').split(/,(?=\s*(?:"|<|sip))/i).find((c) => c.includes(this.o.uuid));
        const granted = Number(/;\s*expires=(\d+)/i.exec(mine ?? '')?.[1] ?? (r.get('expires') || REGISTER_EXPIRES));
        const renew = Math.min(REGISTER_EVERY, Math.max(5, granted - Math.min(60, granted * 0.2)));
        clearTimeout(this.renewTimer);
        this.renewTimer = setTimeout(() => void this.renew(), renew * 1000);
        this.setRegistered(true);
        return 'ok';
    }
    async renew() {
        if (this.stopped || !this.transport.up) {
            return;
        }
        try {
            if ((await this.register()) === 'ok') {
                return;
            }
        }
        catch {
            return; // the connection fell: 'down' reconnects
        }
        this.transport.drop();
    }
    /** A MESSAGE to a plant id. code null: no final answer, it may still arrive. */
    async sendMessage(target, body, panda) {
        if (!/^\d{1,10}$/.test(target) || !body || /[\r\n]/.test(body)) {
            throw new Error('destinatario o comando non valido');
        }
        if (!this.registered) {
            throw new Error('non registrato sul cloud Vimar');
        }
        const uri = `sip:${target}@${this.o.credentials.domain}`;
        const callId = appCallId();
        const from = `<${this.aor}>;tag=${hex8()}`;
        const r = await this.authenticated('MESSAGE', uri, callId, MESSAGE_TIMEOUT, (cseq, auth) => this.build('MESSAGE', uri, {
            branch: newBranch(), route: this.proxyRoute, to: `<${uri}>`, from, callId, cseq, body,
            extra: [`Contact: ${this.contact}`, ...this.identity, `Panda: ${panda}`, ...auth, 'Content-Type: text/plain'],
        }));
        const code = r?.code ?? null;
        // 202: the relay queued it and no device has confirmed it.
        return { ok: code !== null && code >= 200 && code < 300 && code !== 202, code };
    }
    // ─── outgoing call ──────────────────────────────────────────────────
    get busy() {
        return !!(this.ring || this.call || this.outgoing);
    }
    get currentRing() {
        return this.ring;
    }
    get currentCall() {
        return this.call;
    }
    /** Calls an entrance panel. `onMedia` gets the media before the answer. */
    async dial(target, prepare) {
        if (!/^\d{1,10}$/.test(target)) {
            throw new CallError('destinatario non valido');
        }
        if (!this.o.calls) {
            throw new CallError('videocitofono beta spento');
        }
        if (!this.registered) {
            throw new CallError('non registrato sul cloud Vimar');
        }
        if (this.busy) {
            throw new CallError('chiamata o squillo già in corso');
        }
        let cancelled = false;
        let abort;
        const slot = {
            cancel: () => {
                cancelled = true;
                abort?.();
            },
        };
        this.outgoing = slot;
        let media;
        try {
            media = await MediaSession.open(this.log);
            prepare?.(media);
            if (cancelled) {
                throw new CallError('chiamata annullata');
            }
            return await this.invite(target, media, () => cancelled, (f) => {
                abort = f;
            });
        }
        catch (e) {
            media?.close();
            throw e;
        }
        finally {
            if (this.outgoing === slot) {
                this.outgoing = undefined;
            }
        }
    }
    async invite(target, media, isCancelled, onAbort) {
        const uri = `sip:${target}@${this.o.credentials.domain}`;
        const callId = `call-${hex8()}`;
        const from = `<${this.aor}>;tag=${hex8()}`;
        const appId = appCallId();
        const local = buildSdp({
            ip: this.transport.localIp, audioPort: media.audioPort, videoPort: media.videoPort, videoKbps: this.o.videoKbps, srtp: true,
        });
        const nonces = new Set();
        let auth = [];
        const deadline = Date.now() + CALL_TIMEOUT;
        let earlySdp = '';
        for (;;) {
            const cseq = ++this.cseq;
            const branch = newBranch();
            const common = { branch, route: this.proxyRoute, from, callId, cseq };
            const raw = this.build('INVITE', uri, {
                ...common, to: `<${uri}>`, body: local.text,
                extra: [
                    `Contact: ${this.contact};+sip.instance="<urn:uuid:${this.o.uuid}>"`, `User-Agent: ${SIP_USER_AGENT}`,
                    'Supported: replaces,outbound,gruu,timer', `Allow: ${ALLOW}`, 'Session-Expires: 600;refresher=uas', 'Min-SE: 90',
                    ...auth, `Mobile-IMEI: ${this.o.imei}`, `MyName: ${this.o.deviceName}`, `X-Call-ID: ${appId}`,
                    'Content-Type: application/sdp',
                ],
            });
            const cancel = () => this.trySend(this.build('CANCEL', uri, { ...common, to: `<${uri}>` }));
            const r = await new Promise((resolve, reject) => {
                const key = `${callId}|${cseq}`;
                const finish = (f) => {
                    clearTimeout(timer);
                    this.transactions.delete(key);
                    f();
                };
                const giveUp = (why) => {
                    cancel(); // a 200 that crosses it is closed by onStrayResponse
                    finish(() => reject(new CallError(why)));
                };
                let timer = setTimeout(() => giveUp('la targa non risponde'), Math.max(1000, deadline - Date.now()));
                onAbort(() => {
                    // The line is free only when the panel has confirmed: 487, or a 200 that crossed the CANCEL.
                    cancel();
                    this.emit('trace', 'CANCEL inviato');
                    clearTimeout(timer);
                    timer = setTimeout(() => finish(() => reject(new CallError('chiamata annullata'))), END_TIMEOUT);
                });
                this.transactions.set(key, {
                    onResponse: (m) => {
                        if (m.cseqMethod !== 'INVITE') {
                            return;
                        }
                        if (m.code > 100) {
                            this.emit('trace', `INVITE: ${m.code}`);
                        }
                        if (m.code >= 200) {
                            finish(() => resolve(m));
                        }
                        else if (m.code === 183 && m.body) {
                            earlySdp = m.body;
                        }
                    },
                    fail: (e) => finish(() => reject(e)),
                });
                try {
                    this.transport.send(raw);
                    this.emit('trace', 'INVITE inviato');
                }
                catch (e) {
                    finish(() => reject(e));
                }
            });
            if (r.code >= 300) {
                // The ACK of a refusal belongs to the INVITE's transaction: same branch, same route.
                this.trySend(this.build('ACK', uri, { ...common, to: r.get('to') }));
                const next = this.answerChallenge('INVITE', uri, r, nonces);
                if (next && nonces.size <= 3 && !isCancelled()) {
                    auth = next;
                    continue;
                }
                throw new CallError(isCancelled() ? 'chiamata annullata' : `la targa ha rifiutato la chiamata (${r.code} ${r.reason})`, r.code);
            }
            const dialog = {
                callId, me: from, peer: r.get('to'), peerUri: uri, contact: uriOf(r.get('contact')), routes: r.routeSet().reverse(),
            };
            const ack = this.inDialog('ACK', dialog, cseq);
            const remote = parseSdp(r.body || earlySdp);
            if (isCancelled() || !(usable(remote.audio) || usable(remote.video))) {
                this.trySend(ack);
                await this.bye(dialog);
                throw new CallError(isCancelled() ? 'chiamata annullata' : 'la targa ha risposto senza audio né video utilizzabili');
            }
            // Media first, then the ACK: the panel starts its video when the ACK arrives.
            media.start(local, remote);
            media.enableTx();
            this.transport.send(ack);
            const call = {
                callId, peer: target, incoming: false, media, startedAt: Date.now(), dialog, local, branch, ack,
            };
            this.call = call;
            this.outgoing = undefined;
            this.emit('callStarted', call);
            return call;
        }
    }
    inDialog(method, d, cseq, extra = [], branch = newBranch()) {
        // Request-URI = the peer's Contact, Route = the recorded route: without it the cloud proxy
        // drops the request silently. With no recorded route, the AOR through the fixed proxy.
        const recorded = d.routes.length > 0;
        return this.build(method, recorded ? d.contact || d.peerUri : d.peerUri, {
            branch, route: recorded ? d.routes.join(', ') : this.proxyRoute, to: d.peer, from: d.me, callId: d.callId, cseq,
            extra: [`User-Agent: ${SIP_USER_AGENT}`, ...extra],
        });
    }
    async bye(d) {
        const uri = d.routes.length ? d.contact || d.peerUri : d.peerUri;
        this.emit('trace', 'BYE inviato');
        try {
            // The proxy challenges a BYE too: its last challenge saves a round trip.
            const r = await this.authenticated('BYE', uri, d.callId, END_TIMEOUT, (cseq, auth) => this.inDialog('BYE', d, cseq, auth), this.proxyChallenge);
            this.emit('trace', `BYE: ${r?.code ?? 'nessuna risposta'}`);
        }
        catch (e) {
            this.log.debug(`BYE non inviato: ${errText(e)}`);
        }
    }
    /** Gives up the call being placed. `dial` fails once the panel has let go. */
    cancelDial() {
        this.outgoing?.cancel();
    }
    /** The line goes to a ring: what is there ends now, its last messages follow by themselves. */
    yieldLine() {
        this.outgoing?.cancel();
        this.outgoing = undefined;
        const c = this.call;
        if (c) {
            this.endCall('yielded');
            void this.bye(c.dialog);
        }
    }
    /** Ends the call in progress, or the one being placed. Resolves when the cloud has confirmed, or soon after. */
    async hangup() {
        this.cancelDial();
        const c = this.call;
        if (c) {
            this.endCall('hangup');
            await this.bye(c.dialog);
        }
    }
    endCall(reason) {
        const c = this.call;
        this.call = undefined;
        this.log.debug(`fine chiamata: ${c.media.stats()}`);
        c.media.close();
        this.emit('callEnded', c, reason);
    }
    // ─── incoming ───────────────────────────────────────────────────────
    trySend(raw) {
        try {
            this.transport.send(raw);
        }
        catch (e) {
            this.log.debug(`invio SIP non riuscito: ${errText(e)}`);
        }
    }
    response(req, status, o = {}) {
        let to = req.get('to');
        if (o.tag && !tagOf(to)) {
            to += `;tag=${o.tag}`;
        }
        return [
            `SIP/2.0 ${status}`,
            ...req.all('via').map((v) => `Via: ${v}`),
            ...(o.contact ? req.all('record-route').map((v) => `Record-Route: ${v}`) : []),
            `To: ${to}`,
            `From: ${req.get('from')}`,
            `Call-ID: ${req.callId}`,
            `CSeq: ${req.get('cseq')}`,
            ...(o.contact ? [`Contact: ${this.contact}`] : []),
            ...(o.sdp ? ['Content-Type: application/sdp'] : []),
            `Content-Length: ${Buffer.byteLength(o.sdp ?? '')}`,
            '',
            o.sdp ?? '',
        ].join('\r\n');
    }
    onMessage(raw) {
        const m = new SipMessage(raw);
        this.log.debug(m.code ? `< ${m.code} ${m.cseqMethod}` : `< ${m.method}`);
        if (m.code) {
            const t = this.transactions.get(`${m.callId}|${m.cseq}`);
            if (t) {
                t.onResponse(m);
            }
            else {
                this.onStrayResponse(m);
            }
            return;
        }
        switch (m.method) {
            case 'INVITE':
                void this.onInvite(m).catch((e) => this.log.error(`squillo non gestito: ${errText(e)}`));
                break;
            case 'CANCEL':
                this.onCancel(m);
                break;
            case 'BYE':
                if (this.call?.callId === m.callId) {
                    this.trySend(this.response(m, '200 OK'));
                    this.emit('trace', 'BYE ricevuto');
                    this.endCall('remote');
                }
                else {
                    this.trySend(this.response(m, '481 Call/Transaction Does Not Exist'));
                }
                break;
            case 'ACK':
                break; // the cloud relay never delivers it: nothing may depend on it
            case 'MESSAGE':
                this.trySend(this.response(m, '200 OK'));
                if (m.get('panda').trim().toLowerCase() === 'blue' && !this.duplicate(m)) {
                    this.emit('plantMessage', m.body);
                }
                break;
            case 'OPTIONS':
            case 'INFO':
            case 'UPDATE':
            case 'NOTIFY':
                this.trySend(this.response(m, '200 OK'));
                break;
            default:
                if (m.method) {
                    this.trySend(this.response(m, '501 Not Implemented'));
                }
        }
    }
    duplicate(m) {
        const now = Date.now();
        for (const [k, at] of this.seen) {
            if (now - at > 30_000) {
                this.seen.delete(k);
            }
        }
        const key = `${m.callId}|${m.get('cseq')}`;
        const dup = this.seen.has(key);
        this.seen.set(key, now);
        return dup;
    }
    /** A late answer to an INVITE we gave up, or a repeated one. */
    onStrayResponse(m) {
        if (m.cseqMethod !== 'INVITE' || m.code < 200) {
            return;
        }
        if (m.code < 300 && this.call?.callId === m.callId && this.call.ack) {
            this.trySend(this.call.ack);
            return;
        }
        const uri = uriOf(m.get('to'));
        if (m.code >= 300) {
            this.trySend(this.build('ACK', uri, {
                branch: m.branch, route: this.proxyRoute, to: m.get('to'), from: m.get('from'), callId: m.callId, cseq: m.cseq,
            }));
            return;
        }
        // The panel answered as we were giving up: close what it opened.
        const d = {
            callId: m.callId, me: m.get('from'), peer: m.get('to'), peerUri: uri, contact: uriOf(m.get('contact')),
            routes: m.routeSet().reverse(),
        };
        this.trySend(this.inDialog('ACK', d, m.cseq));
        void this.bye(d);
    }
    async onInvite(m) {
        const c = this.call;
        if (tagOf(m.get('to'))) {
            if (c?.callId === m.callId) {
                this.reinvite(c, m);
            }
            else {
                this.trySend(this.response(m, '481 Call/Transaction Does Not Exist'));
            }
            return;
        }
        if (!this.o.calls) {
            // The relay forks a ring to every device of the apartment. 486 ends our branch at once and leaves the others
            // ringing; a 6xx would stop them all, and an 18x would open a call here. No state, no socket, no media.
            this.trySend(this.response(m, '486 Busy Here', { tag: this.refusalTag }));
            this.log.debug('squillo lasciato al Tab e all’app View');
            return;
        }
        const known = this.ring?.callId === m.callId
            ? { branch: this.ring.invite.branch, response: this.ring.lastResponse }
            : c?.incoming && c.callId === m.callId
                ? { branch: c.branch, response: c.lastResponse ?? '' }
                : this.lastRing?.callId === m.callId ? this.lastRing : undefined;
        if (known) {
            // The relay forks a ring in two INVITEs that differ only in the branch: the second is refused, the ring goes on.
            if (known.branch !== m.branch) {
                this.trySend(this.response(m, '482 Loop Detected', { tag: hex8() }));
            }
            else if (known.response) {
                this.trySend(known.response);
            }
            return;
        }
        const visitor = /^sips?:([^@;]+)@/i.exec(uriOf(m.get('from')))?.[1] ?? '';
        const offer = m.body.trim() ? parseSdp(m.body) : undefined; // before the line is given away
        if (this.busy && this.mayYield(visitor)) {
            this.yieldLine();
        }
        if (this.busy) {
            // 486 and never 603: a 6xx would cancel the ring on the Tab and on the other phones too.
            this.trySend(this.response(m, '486 Busy Here', { tag: hex8() }));
            return;
        }
        const ring = {
            callId: m.callId, caller: visitor, hasVideo: usable(offer?.video),
            invite: m, toTag: hex8(), lastResponse: '',
        };
        this.ring = ring;
        let early = false;
        if (offer && (usable(offer.audio) || usable(offer.video))) {
            let media;
            try {
                media = await MediaSession.open(this.log);
                if (this.ring !== ring) {
                    media.close();
                    return; // cancelled meanwhile
                }
                const local = buildSdp({
                    ip: this.transport.localIp, audioPort: media.audioPort, videoPort: media.videoPort,
                    videoKbps: this.o.videoKbps, srtp: true,
                }, offer);
                // Listening before the 183 leaves: the panel sends its first pictures right after it.
                media.start(local, offer);
                ring.media = media;
                ring.local = local;
                early = true;
            }
            catch (e) {
                media?.close();
                this.log.warn(`anteprima dello squillo non disponibile: ${errText(e)}`);
            }
        }
        if (this.ring !== ring) {
            return;
        }
        ring.timer = setTimeout(() => this.decline('480 Temporarily Unavailable', 'timeout'), RING_MAX);
        this.emit('ring', ring); // before the 183, so that whoever listens is attached to the media
        ring.lastResponse = this.response(m, early ? '183 Session Progress' : '180 Ringing', { tag: ring.toTag, contact: true, sdp: early ? ring.local.text : undefined });
        this.trySend(ring.lastResponse);
    }
    reinvite(c, m) {
        if (m.body.trim()) {
            const offer = parseSdp(m.body);
            if (!usable(offer.audio) && !usable(offer.video)) {
                this.trySend(this.response(m, '488 Not Acceptable Here'));
                return;
            }
            c.local = buildSdp({
                ip: this.transport.localIp, audioPort: c.media.audioPort, videoPort: c.media.videoPort,
                videoKbps: this.o.videoKbps, srtp: true, reuse: c.local,
            }, offer);
            c.media.start(c.local, offer);
        }
        this.trySend(this.response(m, '200 OK', { contact: true, sdp: c.local.text }));
    }
    endRing(reason, final = '') {
        const r = this.ring;
        this.ring = undefined;
        clearTimeout(r.timer);
        this.lastRing = { callId: r.callId, branch: r.invite.branch, response: final };
        r.media?.close();
        this.emit('ringEnded', r, reason);
    }
    onCancel(m) {
        const r = this.ring;
        const c = this.call;
        // The transaction is (Call-ID, branch): the relay also cancels the forked copy, which is not the ring.
        const isRing = r?.callId === m.callId && r.invite.branch === m.branch;
        const isCall = !!c?.incoming && c.callId === m.callId && c.branch === m.branch;
        this.trySend(this.response(m, isRing || isCall ? '200 OK' : '481 Call/Transaction Does Not Exist'));
        if (isRing) {
            const final = this.response(r.invite, '487 Request Terminated', { tag: r.toTag });
            this.trySend(final);
            this.endRing(m.answeredElsewhere() ? 'elsewhere' : 'cancelled', final);
        }
        else if (isCall && m.answeredElsewhere()) {
            // Another device won while our 200 was on its way.
            this.endCall('elsewhere');
            void this.bye(c.dialog);
        }
    }
    /** Answers the ring: 200 with the SDP and the keys of the preview, then our voice may go out. */
    async answer() {
        const r = this.ring;
        if (!r) {
            throw new CallError('nessuno squillo in corso');
        }
        if (!r.media || !r.local) {
            throw new CallError('lo squillo non ha audio né video utilizzabili');
        }
        const m = r.invite;
        const final = this.response(m, '200 OK', { tag: r.toTag, contact: true, sdp: r.local.text });
        this.transport.send(final);
        clearTimeout(r.timer);
        this.ring = undefined;
        const call = {
            callId: r.callId, peer: r.caller, incoming: true, media: r.media, startedAt: Date.now(), local: r.local,
            branch: m.branch, lastResponse: final,
            dialog: {
                callId: r.callId, me: `${m.get('to')};tag=${r.toTag}`, peer: m.get('from'), peerUri: uriOf(m.get('from')),
                contact: uriOf(m.get('contact')), routes: m.routeSet(),
            },
        };
        this.call = call;
        r.media.enableTx();
        this.emit('callStarted', call);
        return call;
    }
    /** Stops ringing here only: 480, never a 6xx. */
    decline(status = '480 Temporarily Unavailable', reason = 'declined') {
        if (this.ring) {
            const final = this.response(this.ring.invite, status, { tag: this.ring.toTag });
            this.trySend(final);
            this.endRing(reason, final);
        }
    }
}
