# Changelog

## 1.0.21

- **Ogni campanello dichiara la propria serratura** come servizio collegato al campanello (la targa principale la sua, ogni altra targa quella
  del suo attuatore). Prima erano solo sullo stesso accessorio. Tolto un vecchio tentativo di rendere primaria la serratura, che non aveva effetto.
- **README corretto**: diceva che la serratura compare da sola nella schermata dello squillo. La mostra l'app Casa, come riquadro sotto il video,
  e può servire *Mostra come riquadri separati*. Vedi *Aprire mentre suona*.
- Log dettagliato: quando lo squillo è segnalato a HomeKit, quando Casa chiede l'istantanea e quando è pronta.

Dopo l'aggiornamento basta riavviare il child bridge: Casa rilegge gli accessori da sola. Non serve rimuovere niente; stanze, nomi e automazioni restano.

La posizione della serratura in Casa è da confermare sull'impianto reale.

## 1.0.20

Video che non partiva in alta qualità, o che si bloccava dopo circa 3 secondi. Il cloud perde qualche pacchetto su cento, e il plugin reagiva male.

- **Un keyframe con un pacchetto mancante non viene più buttato.** Senza, ffmpeg scartava tutto fino al keyframe successivo: 3 secondi di
  blocco, o nessuna immagine se mancava un pacchetto a ognuno. Ora si usa la parte arrivata, o il keyframe precedente al posto di quello perso.
- **I pacchetti persi non accumulano più ritardo.** Ognuno costava 300 ms di attesa, più di quanto dura il video che portava via in alta qualità.
- Il primo pacchetto arrivato non è più preso per il primo inviato; un keyframe arrivato prima di SPS e PPS viene tenuto; SPS e PPS sono
  ricordati per ogni qualità.
- **`resumeView` aspetta 6 secondi prima di richiamare**: subito dopo aver chiuso, la targa rifiuta (603). Nell'attesa Casa riceve l'ultima immagine
  e silenzio. Se la targa rifiuta ancora, la vista finisce subito.
- Nuova opzione `videoKbps` (256, 512, 1024, 2048). `highQuality` continua a valere 2048.
- RTCP verso la targa: rapporti di ricezione, richiesta di keyframe e di pacchetti mancanti. Un 40517 è noto per ignorare le richieste.
- "Parla" funziona anche dopo 20 secondi di silenzio del telefono; le istantanee non si fermano più se due immagini arrivano insieme.
- Log dettagliato: pacchetti persi, keyframe e formato del video a fine chiamata; avanzamento di ffmpeg ogni 2 secondi e quando si ferma.

Provato con un cloud simulato; da confermare sull'impianto reale.

## 1.0.19

Gestione della linea rifatta: con due targhe il video poteva non partire, o partire dopo 30 secondi.

- **Corretto il cambio targa.** La fine della vecchia chiamata chiudeva anche la sessione appena aperta sull'altra targa: il plugin la
  chiamava lo stesso, ma nessuno guardava più, e Casa riprovava da sola solo dopo 30 secondi.
- **Corretto il cambio mentre la prima targa sta ancora squillando.** La seconda non veniva mai chiamata; ora la prima chiamata viene annullata.
- **Uno squillo ha la precedenza su una vista.** Prima, mentre si guardava una targa, lo squillo veniva rifiutato come occupato.
- Aprire l'altra targa durante uno squillo non lo disturba più, e non può più far rispondere alla targa sbagliata.
- Se la targa chiude mentre Casa guarda, il video riprende nella stessa sessione (nuova opzione `resumeView`). La durata massima della
  vista ora conta tutte le riprese.
- L'annuncio della nostra stessa chiamata non viene più scambiato per un altro dispositivo in conversazione.
- Log dettagliato con la sequenza completa e i tempi di ogni vista e chiamata, e quanti pacchetti audio sono stati inviati alla targa.
- Nome visualizzato "Vimar Elvox"; README rivisto.

Provato con un cloud simulato a due targhe; da confermare sull'impianto reale.

## 1.0.1 – 1.0.18

- Un campanello per ogni targa della rubrica, con la sua serratura; video e istantanee separati per targa.
- Tutti gli attuatori della rubrica come tasti a sé, correggibili per nome; `onSeconds` per gli interruttori a tempo.
- Nome del campanello preso sempre dalla configurazione; attesa di 5 secondi prima di riagganciare dopo la chiusura di una vista.
- 1.0.15 e 1.0.16, ritirate nella 1.0.18: richiamo automatico e cambio targa veloce.

## 1.0.0

Prima versione.

- Campanello video in Apple Home, con anteprima mentre squilla e istantanea nella notifica.
- Video e audio nei due sensi, su richiesta, chiamando la targa.
- Serratura per la porta; attuatori letti dalla rubrica dell'impianto o aggiunti a mano.
- Più impianti (casa, condominio) nello stesso plugin.
- Connessione al solo cloud Vimar, con certificato sempre verificato; credenziali mai nei log.

Provata contro un cloud Vimar simulato, non ancora su un impianto reale.
