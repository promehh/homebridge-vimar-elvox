# homebridge-vimar-elvox

Il videocitofono **Elvox/Vimar Due Fili Plus** in **Apple Home**, con [Homebridge](https://homebridge.io).
Scritto per il **Tab 7S Up 40517**, collegato al cloud Vimar come fa l'app **View**.

*English: Homebridge plugin for Elvox/Vimar Due Fili Plus video intercoms (Tab 40517 and similar) over the Vimar cloud: video doorbell,
two-way audio, door and gate. It is a TypeScript port of the Home Assistant integration
[ha-vimar-intercom](https://github.com/ha-vimar/ha-vimar-intercom).*

> **Stato: 1.0.0, non ancora provata su un impianto reale.** I test usano un cloud Vimar simulato, con registrazione, squillo, video,
> voce e apertura. Il protocollo viene da ha-vimar-intercom, che gli autori hanno verificato anche su un 40517.

## Cosa trovi in Casa

| | |
|---|---|
| **Campanello** | Notifica con la foto di chi suona. Aprendola vedi l'anteprima **senza rispondere**; rispondi premendo *Parla* e parlando. |
| **Video su richiesta** | Apri la videocamera: il plugin chiama la targa. Chiudi: riaggancia. |
| **Porta** | Una serratura nel campanello. Torna "chiusa" dopo 5 secondi: l'impianto non comunica lo stato reale. |
| **Cancello, luci scale, altro** | Una serratura o un pulsante per ogni attuatore dell'impianto. |

Il video non è continuo: esiste solo durante uno squillo o una chiamata, come nell'app View. Mentre guardi, la targa è occupata anche
per gli altri appartamenti; per questo la vista si chiude da sola dopo 2 minuti se non parli.

## Requisiti

- Homebridge 1.8 o successivo (provato su 2.6), Node.js 22.20+, 24 o 26.
- Un Tab abbinabile all'app **View** con un QR. I kit che usano l'app *View Door* non sono supportati.
- ffmpeg non va installato: arriva con il plugin.

## Installazione

Nella Homebridge UI apri il menu **⋮ → Terminale** (oppure usa `sudo hb-shell` in SSH) e incolla:

```bash
npm --prefix /var/lib/homebridge install https://github.com/promehh/homebridge-vimar-elvox/archive/refs/heads/main.tar.gz
```

Poi riavvia Homebridge. Se Homebridge è installato con `npm install -g`, il comando è:

```bash
sudo npm install -g https://github.com/promehh/homebridge-vimar-elvox/archive/refs/heads/main.tar.gz
```

Il plugin non è su npm, quindi la UI non segnala gli aggiornamenti: per aggiornare ripeti lo stesso comando.

## Configurazione

### 1. Scegli l'impianto giusto: casa o condominio

Se nell'app View scegli tra **casa** e **condominio**, a questo plugin serve **l'impianto su cui suona il campanello**, di solito il
**condominio**. Usa il QR con cui si abbina *quell'*impianto. Se anche l'altro impianto ha un videocitofono, puoi aggiungerlo come
secondo impianto con il suo QR.

### 2. Leggi il QR senza farlo uscire di casa

Il QR è quello che il Tab mostra per abbinare un telefono all'app View. **Contiene la password del citofono**: non usare siti che
decodificano QR, non toccare "Cerca sul web" quando la fotocamera lo riconosce, non pubblicarlo. È meglio generarne uno solo per
Homebridge, invece di riusare quello di un telefono.

- **iPhone**: nell'app Comandi crea un comando con le azioni *Scansiona codice QR o a barre* e *Copia negli appunti*, ed eseguilo.
  Ottieni una lunga stringa di lettere e numeri: è il testo da incollare.
- **Oppure** copia una foto JPEG o PNG del QR sul Raspberry e indica il percorso: la legge il plugin, in locale. Dopo, cancellala.

### 3. Impostazioni del plugin

Homebridge UI → **Plugin** → *Homebridge Vimar Elvox* → **Impostazioni**: nome (per esempio `Condominio`) e testo del QR. Salva e
riavvia. Nel log deve comparire `registrato sul cloud Vimar`.

### 4. Aggiungi il campanello in Casa

Il campanello è un accessorio **separato** dal bridge: in Casa scegli **+ → Aggiungi accessorio → Altre opzioni**, seleziona
`Condominio` e usa il codice di configurazione di Homebridge. Porta e cancello aggiuntivi compaiono invece da soli nel bridge.

### Esempio di `config.json`

```json
{
  "platform": "VimarElvox",
  "name": "Vimar Elvox",
  "plants": [
    {
      "name": "Condominio",
      "pairingQr": "TESTO_DEL_QR",
      "doorName": "Portone",
      "actuators": [
        { "name": "Cancello", "command": "COMANDO", "target": "55003", "type": "lock" }
      ]
    }
  ]
}
```

`actuators` serve solo se il cancello non viene rilevato da solo.

### Opzioni di ogni impianto

| Opzione | Predefinito | |
|---|---|---|
| `name` | `Videocitofono` | Nome del campanello |
| `pairingQr` / `pairingQrImage` | | Testo del QR, oppure percorso di una sua foto |
| `doorName`, `lock`, `relockSeconds` | `Porta`, `true`, `5` | Serratura nel campanello |
| `importPhonebook` | `true` | Rileva porta, targa e attuatori dalla rubrica dell'impianto |
| `actuators` | | Attuatori aggiuntivi o correzioni di quelli rilevati: `name`, `command`, `target`, `type` (`lock` o `switch`), `onSeconds` (per i pulsanti, quanto lo switch resta acceso in Casa: es. `60` per luci scale con timer di un minuto) |
| `hiddenActuators` | | Nomi degli attuatori rilevati da nascondere |
| `answerOnView` | `false` | Risponde appena apri il video durante uno squillo |
| `openCurrent` | `false` | Durante uno squillo apre l'ingresso che chiama (`OPEN_CURRENT`), per i condomini con più targhe |
| `highQuality` | `false` | Chiede 2 Mbit/s invece di 256 kbit/s; via cloud può bloccarsi |
| `bridged` | `false` | Mette il campanello dentro il bridge |
| `cameraTarget`, `doorTarget`, `doorCommand`, `statusTarget` | automatico | ID e comandi dell'impianto, se il rilevamento non basta |
| `maxViewSeconds`, `maxCallSeconds` | `120`, `300` | Durata massima della vista senza parlare e della chiamata |

Per tutta la piattaforma: `deviceName`, `ffmpegPath`, `debug`.

## Se qualcosa non va

| Sintomo | Cosa fare |
|---|---|
| `il cloud Vimar rifiuta le credenziali del QR` | L'abbinamento è stato rimosso dal Tab: genera un nuovo QR. |
| Registrato, ma non suona mai | Probabilmente è il QR dell'altro impianto: serve quello su cui suona il campanello. |
| `la targa ha rifiutato la chiamata (404 …)` | Aspetta uno squillo: il plugin impara la targa da lì. Oppure imposta `cameraTarget`. |
| Suona e si vede, ma la porta non apre | Se il condominio ha più ingressi, prova `openCurrent` mentre squilla. Altrimenti imposta `doorTarget` e `doorCommand`. |
| `accodato dal cloud, nessun dispositivo lo ha confermato` | Il comando è arrivato al cloud ma non alla targa: l'ID di destinazione è sbagliato. |
| Il cancello non compare | L'impianto non ha fornito la rubrica (lo dice il log): aggiungilo in `actuators`. |
| Video senza audio | Il log dice `manca libfdk_aac`: togli `ffmpegPath` e reinstalla il plugin. |

Per una segnalazione attiva *Log dettagliato* e apri una [issue](https://github.com/promehh/homebridge-vimar-elvox/issues).

## Sicurezza e privacy

- Il plugin parla **solo con il cloud Vimar**. Nessun altro server e nessuna statistica. (L'installazione scarica ffmpeg da GitHub, dal
  progetto Homebridge.)
- La connessione è TLS con certificato **sempre verificato**; se la targa negozia SRTP, audio e video sono cifrati e non viaggiano mai
  in chiaro.
- Password, utente, dominio, token e chiavi non vengono scritti nei log, nemmeno in quello dettagliato.
- Il QR resta nel `config.json` di Homebridge: trattalo, backup compresi, come una password.
- La rubrica contiene i nomi dei condòmini: il plugin ne legge solo targhe e attuatori e cancella subito il file.

## Sviluppo

```bash
npm ci
npm test
node test/smoke.ts
```

`dist/` è nel repository perché il plugin si installa direttamente da GitHub: dopo ogni modifica esegui `npm run build` e includila nel
commit (la CI lo controlla). I test richiedono `openssl` e `ffmpeg`. `test/cloud.ts` simula il cloud Vimar e la targa; `test/smoke.ts` avvia Homebridge vero.

## Riconoscimenti

Questo plugin esiste grazie a **[ha-vimar-intercom](https://github.com/ha-vimar/ha-vimar-intercom)** di **lollox80** e collaboratori, e a
**[Noise Heroes](https://github.com/noiseheroes-lab)**, autori del progetto originale. Il protocollo, le prove sugli impianti veri e
molte soluzioni sono loro; qui sono riscritti in TypeScript per Homebridge. Dettagli in [NOTICE.md](NOTICE.md). Se ti è utile,
[metti una stella anche al loro](https://github.com/ha-vimar/ha-vimar-intercom).

## Licenza

[MIT](LICENSE), come il progetto originale. Progetto indipendente, non affiliato a Vimar S.p.A. né ad Apple.
