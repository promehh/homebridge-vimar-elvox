# Attribuzione

`homebridge-vimar-elvox` è una riscrittura in TypeScript, per Homebridge, dell'integrazione Home Assistant
**[ha-vimar-intercom](https://github.com/ha-vimar/ha-vimar-intercom)** (licenza MIT, versione studiata 1.0.34, commit `b2f3167`).

Il lavoro difficile è loro: aver capito e documentato il protocollo dell'app Vimar VIEW, e averlo provato su impianti veri.

- **lollox80** e i collaboratori di ha-vimar-intercom, fra cui **APeiv**, **Federico Iezzi**, **Lorenzo Mattioli**, **Andrea Casarin**.
- **[Noise Heroes](https://github.com/noiseheroes-lab)**, autori del progetto da cui ha-vimar-intercom deriva.
- Chi ha pubblicato nelle loro discussioni le prove su cui si basa il supporto al 40515 e al 40517, fra cui **m4r1k** e **CPietro**.

Da lì vengono: il formato del QR di abbinamento, la registrazione SIP sul cloud, la gestione di squillo biforcato, early media e
risposta, i comandi di apertura, la lettura della rubrica, i parametri di SDP/SRTP e il file `assets/vimar_rootca.pem`
(certificati pubblici delle CA di Vimar). Gli errori di questa versione sono invece di questa versione: segnalali qui, non a loro.

Vimar, Elvox e View sono marchi di Vimar S.p.A. Apple, Apple Home e HomeKit sono marchi di Apple Inc.
Questo progetto non è affiliato né approvato da nessuna delle due.
