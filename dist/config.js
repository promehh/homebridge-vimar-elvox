import { validCommand, validTarget } from './vimar/phonebook.js';
const text = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const num = (v, def, min, max) => {
    const n = Number(v);
    return v === undefined || v === null || v === '' || !Number.isFinite(n) ? def : Math.min(max, Math.max(min, n));
};
export function readPlants(config, warn) {
    const list = Array.isArray(config.plants) ? config.plants : [];
    return list.filter((p) => p && typeof p === 'object').map((p, i) => {
        const name = text(p.name) || (i ? `Videocitofono ${i + 1}` : 'Videocitofono');
        const target = (key) => {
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
        const actuators = (Array.isArray(p.actuators) ? p.actuators : []).flatMap((a) => {
            const out = {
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
