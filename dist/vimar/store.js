/** What a plant must remember between restarts: the identity of this "phone" and what was learned. No credentials. */
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { errText } from './redact.js';
export class Store {
    log;
    state;
    file;
    constructor(dir, account, log) {
        this.log = log;
        // The file name must not tell the account.
        this.file = join(dir, `${createHash('sha256').update(account).digest('hex').slice(0, 16)}.json`);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        let old = {};
        try {
            old = JSON.parse(readFileSync(this.file, 'utf8'));
        }
        catch {
            // first start
        }
        this.state = {
            ...old,
            imei: /^\d{15}$/.test(old.imei ?? '') ? old.imei : Array.from({ length: 15 }, () => randomInt(10)).join(''),
            uuid: old.uuid ?? randomUUID(),
        };
        if (old.imei !== this.state.imei || old.uuid !== this.state.uuid) {
            this.save();
        }
    }
    save() {
        try {
            writeFileSync(`${this.file}.tmp`, JSON.stringify(this.state), { mode: 0o600 });
            renameSync(`${this.file}.tmp`, this.file);
        }
        catch (e) {
            this.log.warn(`stato non salvato: ${errText(e)}`);
        }
    }
}
