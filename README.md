# Vimar Elvox per Homebridge

Cancelli, porte e luci degli impianti **Elvox/Vimar Due Fili Plus** in **Apple Home**, con [Homebridge](https://homebridge.io).
Scritto per il **Tab 7S Up 40517**, collegato al cloud Vimar come fa l'app **View**. Il pacchetto si chiama `homebridge-vimar-elvox`.

*English: Homebridge plugin for Elvox/Vimar Due Fili Plus intercom systems (Tab 40517 and similar) over the Vimar cloud: gates, doors and
stair lights in Apple Home, with an optional video doorbell in beta. It is a TypeScript port of the Home Assistant integration
[ha-vimar-intercom](https://github.com/ha-vimar/ha-vimar-intercom).*

## Cosa fa

- **Porta in Casa gli attuatori dell'impianto**: li legge da solo dalla rubrica, come l'app View. Porte e cancelli diventano serrature, luci e
  altri comandi diventano interruttori.
- **Funziona ovunque funzioni Casa**: iPhone, Apple Watch, Siri, scene e automazioni.
- **Lascia lo squillo dov'è**: a chi suona si risponde dal Tab e dall'app View. Il plugin non risponde, non li fa smettere di suonare e i comandi
  funzionano anche mentre squilla.

Per gli utenti esperti c'è anche un videocitofono in Casa, in beta e spento: vedi
[Beta / Advanced](#beta--advanced--videocitofono-solo-expert-user).

## Requisiti

- Homebridge 1.8 o successivo, Node.js 22.20+, 24 o 26.
- Un Tab abbinabile all'app **View** con un QR. I kit che usano l'app *View Door* non sono supportati.

## Installazione

Nella Homebridge UI apri il menu **⋮ → Terminale** (oppure usa `sudo hb-shell` in SSH) e incolla:

```bash
npm --prefix /var/lib/homebridge install https://github.com/promehh/homebridge-vimar-elvox/archive/refs/tags/v1.1.0.tar.gz
```

Se Homebridge è installato con `npm install -g`, il comando è:

```bash
sudo npm install -g https://github.com/promehh/homebridge-vimar-elvox/archive/refs/tags/v1.1.0.tar.gz
```

Poi riavvia Homebridge, o solo il child bridge se il plugin ne ha uno. Il plugin non è su npm, quindi la UI non segnala gli aggiornamenti: per
aggiornare ripeti lo stesso comando sostituendo `v1.1.0` con il tag della nuova release.

## Configurazione

### 1. Scegli l'impianto: casa o condominio

Se nell'app View scegli tra **casa** e **condominio**, serve l'impianto che ha i cancelli e le porte da aprire, di solito il **condominio**.
Usa il QR con cui si abbina *quell'*impianto. Puoi aggiungere anche l'altro come secondo impianto, con il suo QR.

### 2. Leggi il QR senza farlo uscire di casa

Il QR è quello che il Tab mostra per abbinare un telefono all'app View. **Contiene la password del citofono**: non usare siti che
decodificano QR, non toccare "Cerca sul web" quando la fotocamera lo riconosce, non pubblicarlo. È meglio generarne uno solo per
Homebridge, invece di riusare quello di un telefono.

- **iPhone**: nell'app Comandi crea un comando con le azioni *Scansiona codice QR o a barre* e *Copia negli appunti*, ed eseguilo.
  Ottieni una lunga stringa di lettere e numeri: è il testo da incollare.
- **Oppure** copia una foto JPEG o PNG del QR sul Raspberry e indica il percorso: la legge il plugin, in locale. Dopo, cancellala.

### 3. Impostazioni del plugin

Homebridge UI → **Plugin** → *Vimar Elvox* → **Impostazioni**: scrivi un nome (per esempio `Condominio`) e il testo del QR, salva e riavvia.
Nel log devono comparire `registrato sul cloud Vimar` e `modalità solo attuatori`. Gli attuatori compaiono da soli in Casa, nel bridge.

### Esempio di `config.json`

```json
{
  "platform": "VimarElvox",
  "name": "Vimar Elvox",
  "plants": [
    {
      "name": "Condominio",
      "pairingQr": "TESTO_DEL_QR",
      "actuators": [
        { "name": "Luci Scale", "type": "switch", "onSeconds": 60 }
      ]
    }
  ]
}
```

## Attuatori

- **Correggerne uno**: in `actuators` basta il suo **nome**, senza comando. Nell'esempio le luci scale sono un interruttore che resta acceso 60
  secondi, come il timer vero.
- **Aggiungerne uno** che non viene rilevato: servono anche `command` e, se non è quello della porta principale, `target`.
- **Nasconderne uno**: scrivi il suo nome in `hiddenActuators`.

L'impianto non comunica lo stato reale di porte e cancelli: in Casa una serratura torna "chiusa" dopo `relockSeconds`. Un comando non viene mai
ripetuto da solo, perché una seconda copia potrebbe aprire due volte.

| Opzione dell'impianto | Predefinito | |
|---|---|---|
| `name` | `Videocitofono` | Nome dell'impianto nel log |
| `pairingQr` / `pairingQrImage` | | Testo del QR, oppure percorso di una sua foto |
| `importPhonebook` | `true` | Rileva gli attuatori dalla rubrica dell'impianto |
| `actuators` | | Attuatori aggiunti o corretti: `name`, `command`, `target`, `type` (`lock` o `switch`), `onSeconds` (solo `switch`) |
| `hiddenActuators` | | Nomi degli attuatori rilevati da nascondere |
| `relockSeconds` | `5` | Secondi prima che una serratura torni chiusa in Casa |
| `doorTarget` | automatico | ID della targa della porta principale: ci vanno i comandi degli attuatori senza `target` |
| `statusTarget` | automatico | ID a cui chiedere la rubrica |

Per tutta la piattaforma: `deviceName` (il nome con cui Homebridge si presenta all'impianto), `debug` (log dettagliato) e `ffmpegPath` (solo per il
videocitofono beta).

## Beta / Advanced — Videocitofono (solo expert user)

Aggiunge a Casa un campanello video per ogni targa: notifica con foto, video su richiesta, *Parla* e serratura della targa. È una funzione avanzata
e sperimentale: attivala solo se vuoi il videocitofono in Casa. Gli attuatori funzionano allo stesso modo con la beta accesa o spenta.

Per accenderla apri **Beta / Advanced — Videocitofono (solo expert user)** nelle impostazioni dell'impianto e attiva **Abilita videocitofono beta in
Casa**, oppure scrivi `"videoDoorbellBeta": true` nel `config.json`. Poi riavvia. La scelta vale per il singolo impianto. ffmpeg arriva con il plugin.

### Aggiungere i campanelli in Casa

- **`bridged` acceso**: il campanello principale compare nel bridge insieme a tutto il resto.
- **`bridged` spento (predefinito)**: è un accessorio **separato**. In Casa scegli **+ → Aggiungi accessorio → Altre opzioni**, seleziona il suo
  nome e usa il codice di configurazione di Homebridge. Se poi spegni la beta, rimuovilo tu da Casa: Homebridge non può farlo per un accessorio
  separato.

La prima targa della rubrica è il campanello principale, con il nome dell'impianto. Le altre compaiono da sole nel bridge con il nome che hanno in
rubrica. Le notifiche si attivano in Casa, nelle impostazioni di ogni campanello.

### Come si comporta

- **Squillo**: aprendo la notifica vedi l'anteprima senza rispondere. Rispondi premendo *Parla* e parlando, oppure subito con `answerOnView`.
- **Una sola linea**: si vede una targa per volta. Uno squillo ha la precedenza su una vista; tra due viste vince l'ultima aperta.
- **Durata**: la decide la targa. Sul 40517 una vista dura circa 11 secondi. Con `resumeView` il plugin la richiama dopo una pausa di circa 8
  secondi, in cui resta l'ultima immagine.
- **Impianto condiviso**: mentre guardi, la targa è occupata anche per gli altri appartamenti e per l'app View.
- **Anteprima in Casa**: è quella dell'ultima chiamata. Il plugin non chiama mai la targa da solo.
- **Serratura**: Casa la mostra come riquadro sotto l'immagine, non come pulsante sul video. Se non la vedi, attiva **Mostra come riquadri
  separati** nelle impostazioni della targa e tieni pochi altri accessori nella sua stanza.
- **Qualità**: 256 kbit/s è il valore consigliato. Più è alta, più è facile che un pacchetto perso dal cloud rovini l'immagine per qualche secondo.

| Opzione dell'impianto | Predefinito | |
|---|---|---|
| `videoDoorbellBeta` | `false` | Accende il videocitofono. Le opzioni che seguono valgono solo con `true` |
| `bridged` | `false` | Mette il campanello principale dentro il bridge |
| `lock`, `doorName` | `true`, `Porta` | Serratura nel campanello, e il suo nome per la targa principale |
| `doorCommand` | automatico | Comando della serratura della targa principale |
| `openCurrent` | `false` | Durante uno squillo la serratura apre l'ingresso che chiama (`OPEN_CURRENT`), per i condomini con più ingressi |
| `answerOnView` | `false` | Risponde appena apri il video durante uno squillo |
| `resumeView` | `true` | Richiama la targa che chiude mentre stai guardando |
| `videoKbps` | `256` | Banda chiesta alla targa: 256, 512, 1024 o 2048 kbit/s |
| `highQuality` | `false` | Equivale a `videoKbps` 2048, se `videoKbps` non è indicato |
| `cameraTarget` | automatico | ID della targa da chiamare per il video |
| `maxViewSeconds`, `maxCallSeconds` | `120`, `300` | Durata massima di una vista senza parlare (riprese comprese) e di una chiamata |

## Se qualcosa non va

| Sintomo | Cosa fare |
|---|---|
| `il cloud Vimar rifiuta le credenziali del QR` | L'abbinamento è stato rimosso dal Tab: genera un nuovo QR. |
| Non compare nessun attuatore, o ne manca uno | L'impianto non ha fornito la rubrica (lo dice il log) o è il QR dell'altro impianto. Puoi aggiungerlo in `actuators`. |
| Il comando va a buon fine ma non succede niente | Controlla `command` e `target` dell'attuatore. |
| `accodato dal cloud, nessun dispositivo lo ha confermato` | Il comando è arrivato al cloud ma non alla targa: l'ID di destinazione è sbagliato. |

Con il videocitofono beta:

| Sintomo | Cosa fare |
|---|---|
| Registrato, ma non suona mai | Probabilmente è il QR dell'altro impianto: serve quello su cui suona il campanello. |
| `la targa ha rifiutato la chiamata (404 …)` | Aspetta uno squillo: il plugin impara la targa da lì. Oppure imposta `cameraTarget`. |
| Suona e si vede, ma la porta non apre | Se il condominio ha più ingressi, prova `openCurrent` mentre squilla. Altrimenti imposta `doorTarget` e `doorCommand`. |
| Casa resta ferma sull'ultima immagine | Chiudi e riapri la videocamera. |
| Video senza audio | Il log dice `manca libfdk_aac`: togli `ffmpegPath` e reinstalla il plugin. |

Con *Log dettagliato* il plugin scrive ogni passo di viste (`v…`), chiamate (`c…`) e squilli (`q…`) con i tempi in millisecondi. A fine chiamata la
riga `fine chiamata` riassume pacchetti persi e immagini danneggiate.

Per una segnalazione apri una [issue](https://github.com/promehh/homebridge-vimar-elvox/issues). **Non allegare mai il QR né il `config.json`.**

## Sicurezza e privacy

- Il plugin parla **solo con il cloud Vimar**. Nessun altro server e nessuna statistica. (L'installazione scarica ffmpeg da GitHub, dal
  progetto Homebridge.)
- La connessione è TLS con certificato **sempre verificato**. Con il videocitofono beta, se la targa negozia SRTP, audio e video sono cifrati.
- Password, utente, dominio, token e chiavi non vengono scritti nei log, nemmeno in quello dettagliato.
- Il QR resta nel `config.json` di Homebridge: trattalo, backup compresi, come una password.
- La rubrica contiene i nomi dei condòmini: il plugin ne legge solo targhe e attuatori e cancella subito il file.

## Sviluppo

```bash
npm ci
npm test
node test/smoke.ts
```

`dist/` è nel repository perché il plugin si installa direttamente da GitHub: dopo ogni modifica esegui `npm run build` e includila nel commit (la CI
lo controlla). I test richiedono `openssl` e `ffmpeg`. `test/cloud.ts` simula il cloud Vimar e le targhe, `test/phone.ts` un iPhone.
`test/actuators.test.ts` e `test/hap.test.ts` provano cosa compare in Casa con la beta spenta e accesa; `test/flow.ts`, `test/panels.ts` e
`test/media.ts` il videocitofono; `test/smoke.ts` avvia Homebridge vero.

## Riconoscimenti

Questo plugin esiste grazie a **[ha-vimar-intercom](https://github.com/ha-vimar/ha-vimar-intercom)** di **lollox80** e collaboratori, e a
**[Noise Heroes](https://github.com/noiseheroes-lab)**, autori del progetto originale. Il protocollo, le prove sugli impianti veri e
molte soluzioni sono loro; qui sono riscritti in TypeScript per Homebridge. Dettagli in [NOTICE.md](NOTICE.md). Se ti è utile,
[metti una stella anche al loro](https://github.com/ha-vimar/ha-vimar-intercom).

## Licenza

[MIT](LICENSE), come il progetto originale. Progetto indipendente, non affiliato a Vimar S.p.A. né ad Apple.
