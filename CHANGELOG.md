# Changelog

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
