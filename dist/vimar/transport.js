/** The TLS connection to the Vimar cloud proxy: SRV lookup, framing, keepalive, reconnection. */
import { readFileSync } from 'node:fs';
import { promises as dns } from 'node:dns';
import { EventEmitter } from 'node:events';
import tls from 'node:tls';
import { CLOUD_SIP_PORT, DEFAULT_CLOUD_PROXY } from '../settings.js';
import { errText } from './redact.js';
import { splitStream } from './sipMessage.js';
const CONNECT_TIMEOUT = 12_000;
const KEEPALIVE = 30_000;
/** The public CAs Node trusts plus Vimar's own, for this connection only. */
function trustedCas() {
    const vimar = readFileSync(new URL('../../assets/vimar_rootca.pem', import.meta.url), 'utf8');
    const get = tls.getCACertificates;
    return [...(get ? get('default') : tls.rootCertificates), vimar];
}
export async function resolveTargets(proxy) {
    const out = [];
    try {
        const srv = await dns.resolveSrv(`_sips._tcp.${proxy}`);
        srv.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
        out.push(...srv.map((r) => ({ host: r.name.replace(/\.$/, ''), port: r.port })));
    }
    catch {
        // no SRV record, or a resolver that does not pass it on
    }
    if (!out.length && proxy.endsWith(DEFAULT_CLOUD_PROXY)) {
        out.push(...[1, 2, 3].map((n) => ({ host: `flexiprod${n}.ipvdes2.vimarsso.cloud`, port: CLOUD_SIP_PORT })));
    }
    out.push({ host: proxy, port: CLOUD_SIP_PORT });
    return out;
}
export class TlsTransport extends EventEmitter {
    proxy;
    log;
    socket;
    buffer = Buffer.alloc(0);
    idle;
    localIp = '127.0.0.1';
    constructor(proxy, log) {
        super();
        this.proxy = proxy;
        this.log = log;
    }
    get up() {
        return !!this.socket && !this.socket.destroyed;
    }
    async connect() {
        this.close();
        let last = new Error('nessun server');
        for (const t of await resolveTargets(this.proxy)) {
            try {
                const s = await this.open(t.host, t.port);
                this.attach(s);
                return;
            }
            catch (e) {
                last = e;
                this.log.debug(`connessione a ${t.host}:${t.port} non riuscita: ${errText(e)}`);
            }
        }
        throw last;
    }
    open(host, port) {
        return new Promise((resolve, reject) => {
            // The certificate is always verified, against the name in the pairing QR.
            const s = tls.connect({ host, port, servername: this.proxy, ca: trustedCas(), minVersion: 'TLSv1.2' });
            const timer = setTimeout(() => s.destroy(new Error('tempo scaduto')), CONNECT_TIMEOUT);
            s.once('error', (e) => {
                clearTimeout(timer);
                reject(e);
            });
            s.once('secureConnect', () => {
                clearTimeout(timer);
                s.removeAllListeners('error');
                resolve(s);
            });
        });
    }
    attach(s) {
        this.socket = s;
        this.buffer = Buffer.alloc(0);
        this.localIp = (s.localAddress ?? '127.0.0.1').replace(/^::ffff:/, '');
        s.setNoDelay(true);
        s.setKeepAlive(true, KEEPALIVE);
        s.on('error', (e) => this.log.debug(`connessione al cloud: ${errText(e)}`));
        s.on('close', () => {
            if (this.socket === s) {
                this.socket = undefined;
                clearInterval(this.idle);
                this.emit('down');
            }
        });
        s.on('data', (d) => {
            const { messages, rest } = splitStream(Buffer.concat([this.buffer, d]));
            this.buffer = rest ? Buffer.from(rest) : Buffer.alloc(0);
            for (const m of messages) {
                this.emit('message', m);
            }
            if (!rest) {
                this.log.warn('flusso SIP non più leggibile: riapro la connessione');
                s.destroy();
            }
        });
        clearInterval(this.idle);
        this.idle = setInterval(() => s.write('\r\n\r\n'), KEEPALIVE);
    }
    send(raw) {
        if (!this.up) {
            throw new Error('connessione al cloud assente');
        }
        this.socket.write(raw);
    }
    /** Drops a connection that no longer answers: 'down' follows. */
    drop() {
        this.socket?.destroy();
    }
    /** Closes without 'down'. */
    close() {
        const s = this.socket;
        this.socket = undefined;
        clearInterval(this.idle);
        s?.destroy();
    }
}
