# Vimar Elvox per Homebridge

I videocitofoni **Elvox/Vimar Due Fili Plus** in **Apple Home**, con [Homebridge](https://homebridge.io).
Scritto per il **Tab 7S Up 40517**, collegato al cloud Vimar come fa l'app **View**. Il pacchetto si chiama `homebridge-vimar-elvox`.

*English: Homebridge plugin for Elvox/Vimar Due Fili Plus video intercoms (Tab 40517 and similar) over the Vimar cloud: video doorbell
for each entrance panel, two-way audio, door, gate and stair lights. It is a TypeScript port of the Home Assistant integration
[ha-vimar-intercom](https://github.com/ha-vimar/ha-vimar-intercom).*

> **Stato della 1.0.21.** Su un impianto reale con Tab 40517 e due targhe il plugin registra, squilla, mostra il video in circa 3 secondi, passa
> da una targa all'altra e aziona gli attuatori. Resta da confermare lì la serratura nella schermata dello squillo.

## Cosa trovi in Casa

| | |
|---|---|
| **Un campanello per ogni targa** | Notifica con la foto di chi suona. Aprendola vedi l'anteprima **senza rispondere**; rispondi premendo *Parla* e parlando. |
| **Video su richiesta** | Apri la videocamera: il plugin chiama quella targa. Chiudi: riaggancia dopo 5 secondi. |
| **Serratura nel campanello** | Quella della targa: per esempio il cancello pedonale all'esterno e la porta scale all'interno. |
| **Attuatori** | Ogni attuatore della rubrica ha anche un suo tasto: serratura per porte e cancelli, interruttore per luci e altro. |

Il video non è continuo: esiste solo durante uno squillo o una chiamata, come nell'app View. Per questo l'immagine di anteprima in Casa
è quella dell'ultima chiamata: aggiornarla vorrebbe dire chiamare la targa, e il plugin non lo fa mai da solo.

## Requisiti

- Homebridge 1.8 o successivo (provato su 2.6), Node.js 22.20+, 24 o 26.
- Un Tab abbinabile all'app **View** con un QR. I kit che usano l'app *View Door* non sono supportati.
- ffmpeg non va installato: arriva con il plugin.

## Installazione

Nella Homebridge UI apri il menu **⋮ → Terminale** (oppure usa `sudo hb-shell` in SSH) e incolla:

```bash
npm --prefix /var/lib/homebridge install https://github.com/promehh/homebridge-vimar-elvox/archive/refs/heads/main.tar.gz
```

Poi riavvia Homebridge. Se il plugin gira in un child bridge, basta riavviare quello. Se Homebridge è installato con `npm install -g`, il comando è:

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

Homebridge UI → **Plugin** → *Vimar Elvox* → **Impostazioni**: nome (per esempio `Condominio`) e testo del QR. Salva e
riavvia. Nel log deve comparire `registrato sul cloud Vimar`.

### 4. Aggiungi il campanello in Casa

- **`bridged` spento (predefinito)**: il campanello principale è un accessorio **separato** dal bridge. In Casa scegli **+ → Aggiungi
  accessorio → Altre opzioni**, seleziona il suo nome e usa il codice di configurazione di Homebridge.
- **`bridged` acceso**: compare nel bridge insieme a tutto il resto, senza un secondo abbinamento.

Le targhe aggiuntive e gli attuatori compaiono sempre da soli nel bridge. Perché l'iPhone avvisi quando suonano, le **notifiche** del
campanello vanno attivate nelle sue impostazioni in Casa, per ogni targa.

## Due targhe, una sola linea

Il plugin legge le targhe dalla rubrica dell'impianto. La prima è il campanello principale, con il nome che dai all'impianto; ognuna
delle altre diventa un campanello in più, con il nome che ha in rubrica e la serratura del suo attuatore.

L'impianto dà a Homebridge **una sola linea**: si vede una targa per volta. Le regole sono queste.

1. **Uno squillo ha la precedenza**: se stai solo guardando una targa e suonano dall'altra, la vista si chiude e parte lo squillo. Una
   conversazione in corso invece non viene interrotta.
2. **Tra due viste vince l'ultima aperta**, anche se è di un altro telefono: il plugin riaggancia la prima targa, aspetta la conferma e
   chiama la seconda. Se due persone guardano la **stessa** targa, condividono la chiamata.
3. **Se la targa chiude mentre guardi**, il plugin aspetta 6 secondi e la richiama; intanto in Casa resta l'ultima immagine. L'attesa serve:
   il 40517 di riferimento chiude una vista dopo circa 11 secondi, anche dall'app View, e subito dopo rifiuta ogni nuova chiamata. Vale
   fino a `maxViewSeconds`, e non se stavi parlando. Se la targa rifiuta ancora, la vista finisce. Si spegne con `resumeView`.

## Aprire mentre suona

Ogni campanello dichiara a HomeKit la propria serratura, ma dove mostrarla lo decide l'app Casa: il plugin non può mettere un pulsante sul video.
Secondo chi l'ha provato con altri videocitofoni, la serratura compare come **riquadro sotto l'immagine**, nella notifica aperta e nella vista,
anche qualche secondo dopo il video. Se non la vedi:

1. In Casa apri le impostazioni della targa e attiva **Mostra come riquadri separati**. Finché serratura e video sono raggruppati in un solo
   riquadro, la vista può non mostrarla.
2. Sotto l'immagine Casa elenca gli accessori della **stessa stanza**: metti ogni targa in una stanza sua, con pochi altri accessori.

## Attuatori

Porte, cancelli e luci vengono letti dalla rubrica. Per correggerne uno basta il suo **nome**, senza comando: per esempio le luci scale come
interruttore che resta acceso 60 secondi, come il timer vero. Per aggiungerne uno che non viene rilevato servono anche `command` e `target`.
Le serrature tornano "chiuse" dopo `relockSeconds`: l'impianto non comunica lo stato reale.

### Esempio di `config.json`

```json
{
  "platform": "VimarElvox",
  "name": "Vimar Elvox",
  "plants": [
    {
      "name": "Targa Esterna",
      "pairingQr": "TESTO_DEL_QR",
      "doorName": "Cancello Pedonale",
      "videoKbps": 256,
      "actuators": [
        { "name": "Luci Scale", "type": "switch", "onSeconds": 60 }
      ]
    }
  ]
}
```


### Opzioni di ogni impianto

| Opzione | Predefinito | |
|---|---|---|
| `name` | `Videocitofono` | Nome del campanello principale |
| `pairingQr` / `pairingQrImage` | | Testo del QR, oppure percorso di una sua foto |
| `doorName`, `lock`, `relockSeconds` | `Porta`, `true`, `5` | Serratura nel campanello |
| `importPhonebook` | `true` | Rileva porta, targa e attuatori dalla rubrica dell'impianto |
| `actuators` | | Attuatori aggiuntivi o correzioni di quelli rilevati: `name`, `command`, `target`, `type` (`lock` o `switch`), `onSeconds` (per i pulsanti, quanto lo switch resta acceso in Casa: es. `60` per luci scale con timer di un minuto) |
| `hiddenActuators` | | Nomi degli attuatori rilevati da nascondere |
| `answerOnView` | `false` | Risponde appena apri il video durante uno squillo |
| `resumeView` | `true` | Richiama la targa che chiude mentre stai guardando |
| `openCurrent` | `false` | Durante uno squillo apre l'ingresso che chiama (`OPEN_CURRENT`), per i condomini con più targhe |
| `videoKbps` | `256` | Banda chiesta alla targa: 256, 512, 1024 o 2048 kbit/s. Vedi *Quale qualità scegliere* |
| `highQuality` | `false` | Vecchia impostazione: vale 2048, e solo senza `videoKbps` |
| `bridged` | `false` | Mette il campanello principale dentro il bridge |
| `cameraTarget`, `doorTarget`, `doorCommand`, `statusTarget` | automatico | ID e comandi dell'impianto, se il rilevamento non basta |
| `maxViewSeconds`, `maxCallSeconds` | `120`, `300` | Durata massima della vista senza parlare (riprese comprese) e di una chiamata |

Per tutta la piattaforma: `deviceName`, `ffmpegPath`, `debug`.

### Quale qualità scegliere

Il cloud Vimar perde qualche pacchetto su cento (2–4, misurati su un 40517 dal progetto Home Assistant). A 2048 kbit/s un'immagine completa
occupa decine di pacchetti e quasi sempre ne manca uno: il video parte e continua, ma con zone rovinate fino all'immagine completa successiva, 3
secondi dopo. A 256 succede molto meno. Casa chiede comunque circa 300 kbit/s, quindi oltre quel valore il guadagno è piccolo. I valori intermedi
sono una richiesta: la targa può ignorarli.

## Limiti noti

- Una vista dura quanto decide la targa: sul 40517 di riferimento circa 11 secondi, come nell'app View. Il plugin può solo richiamare, con una
  pausa di circa 8 secondi a immagine ferma.

- Mentre guardi, la targa è occupata anche per gli altri appartamenti e per l'app View. Per questo la vista ha una durata massima.
- Casa non ha un pulsante "Apri" dedicato sul video: la serratura è un riquadro sotto l'immagine, vedi *Aprire mentre suona*.
- Quando il plugin chiude una sessione, Casa non chiude la finestra: resta sull'ultima immagine e può riprovare da sola dopo circa
  30 secondi. Due telefoni aperti su targhe diverse possono quindi togliersi la linea a vicenda.
- Uno squillo dalla stessa targa che il plugin sta chiamando in quell'istante viene ignorato, perché non si distingue da un'eco della
  chiamata. Il Tab suona comunque.
- Un comando inviato non viene mai ripetuto da solo: una seconda copia potrebbe aprire due volte.

## Se qualcosa non va

| Sintomo | Cosa fare |
|---|---|
| `il cloud Vimar rifiuta le credenziali del QR` | L'abbinamento è stato rimosso dal Tab: genera un nuovo QR. |
| Registrato, ma non suona mai | Probabilmente è il QR dell'altro impianto: serve quello su cui suona il campanello. |
| `la targa ha rifiutato la chiamata (404 …)` | Aspetta uno squillo: il plugin impara la targa da lì. Oppure imposta `cameraTarget`. |
| Suona e si vede, ma la porta non apre | Se il condominio ha più ingressi, prova `openCurrent` mentre squilla. Altrimenti imposta `doorTarget` e `doorCommand`. |
| `accodato dal cloud, nessun dispositivo lo ha confermato` | Il comando è arrivato al cloud ma non alla targa: l'ID di destinazione è sbagliato. |
| Il video si interrompe ogni 10 secondi circa e poi riprende | È la targa che chiude, vedi *Limiti noti*. |
| Casa resta ferma sull'ultima immagine | Chiudi e riapri la videocamera. Se succede spesso, raccogli il log dettagliato. |
| Il cancello non compare | L'impianto non ha fornito la rubrica (lo dice il log): aggiungilo in `actuators`. |
| Video senza audio | Il log dice `manca libfdk_aac`: togli `ffmpegPath` e reinstalla il plugin. |

Con *Log dettagliato* ogni apertura lascia una traccia con tempi monotoni in millisecondi: `v…` è una vista di Casa, `c…` una chiamata, `q…`
uno squillo. Per capire dove va il tempo confronta queste righe della stessa vista:

| Da → a | Chi ci mette tempo |
|---|---|
| `HomeKit start` → `INVITE inviato` | il plugin, compreso il riaggancio dell'altra targa |
| `INVITE inviato` → `INVITE: 200` | cloud e targa |
| `INVITE: 200` → `primo fotogramma chiave` | la targa |
| `primo fotogramma chiave` → `primo video da ffmpeg` | ffmpeg |

Alla fine di ogni chiamata la riga `fine chiamata` dice com'è arrivato il video: pacchetti persi, keyframe interi, danneggiati (`!`) o senza inizio
(`?`) con il loro momento, formato dell'immagine. Se in Casa l'immagine è ferma, guarda le righe `ffmpeg`: se i `fotogrammi` continuano a
crescere il plugin sta inviando, se compare `ffmpeg fermo` no.

Per una segnalazione apri una [issue](https://github.com/promehh/homebridge-vimar-elvox/issues).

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
commit (la CI lo controlla). I test richiedono `openssl` e `ffmpeg`. `test/cloud.ts` simula il cloud Vimar e le targhe,
`test/phone.ts` un iPhone; `test/panels.ts` prova la linea unica con due targhe; `test/hap.test.ts` ciò che Casa legge
di due campanelli in un Homebridge vero; `test/media.ts` il video
con pacchetti persi, in ritardo e a raffiche; `test/smoke.ts` avvia Homebridge vero.

Chi può usare la linea lo decide solo `src/vimar/line.ts`: le sessioni di Casa chiedono una targa e ricevono immagini o una chiusura, ognuna
per nome.

## Riconoscimenti

Questo plugin esiste grazie a **[ha-vimar-intercom](https://github.com/ha-vimar/ha-vimar-intercom)** di **lollox80** e collaboratori, e a
**[Noise Heroes](https://github.com/noiseheroes-lab)**, autori del progetto originale. Il protocollo, le prove sugli impianti veri e
molte soluzioni sono loro; qui sono riscritti in TypeScript per Homebridge. Dettagli in [NOTICE.md](NOTICE.md). Se ti è utile,
[metti una stella anche al loro](https://github.com/ha-vimar/ha-vimar-intercom).

## Licenza

[MIT](LICENSE), come il progetto originale. Progetto indipendente, non affiliato a Vimar S.p.A. né ad Apple.
