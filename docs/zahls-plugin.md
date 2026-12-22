# Zahlung über zahls.ch

Einziger Zahlungsanbieter ist das offizielle Plugin `@zahls/medusa-plugin` (Provider `pp_zahls_zahls`, registriert in
`backend/medusa-config.ts`, Hilfsfunktionen in `backend/src/lib/zahls-plugin.ts`).

## Einrichten

1. In der `.env` drei Werte setzen, alle aus `<instanz>.zahls.ch` → API & Integrationen:

   ```
   ZAHLS_INSTANCE=<instanzname>          # "beispiel" für beispiel.zahls.ch
   ZAHLS_API_KEY=<api-schlüssel>
   ZAHLS_WEBHOOK_SECRET=<signatur-schlüssel>
   ```

   Steht das Konto auf **TEST MODUS**, sind das die Test-Schlüssel. Einen weiteren Schalter im Shop gibt es nicht.
   Neue Variablen müssen auch in `docker-compose.yml` unter `environment:` stehen, sonst erreichen sie den Container
   nicht.

2. Im zahls.ch-Backend unter **Webhooks** eintragen (Typ **JSON**): `https://<API_DOMAIN>/hooks/payment/zahls_zahls`.
   zahls.ch prüft die Adresse mit einem GET; den beantwortet `backend/src/api/hooks/payment/zahls_zahls/route.ts`.

3. `docker compose up -d medusa`.

4. Admin → Einstellungen → Regionen → Schweiz → Zahlungsanbieter: **zahls.ch** hinzufügen und `pp_system_default`
   entfernen (der autorisiert ohne Geldfluss). Der Seed macht das nur bei einer frischen Datenbank.

5. Zahlarten (TWINT, Karte, PostFinance) werden im **zahls.ch-Backend** aktiviert, nicht in Medusa. Powerpay und Kauf
   auf Rechnung bietet der Shop nicht an, also dort auch nicht freischalten.

## Wie es funktioniert

- **Weiterleitung:** `initiatePayment` legt bei zahls.ch einen Gateway an, die Storefront leitet auf
  `paymentSession.data.link` weiter. Kartendaten berühren den Shop nie.
- **Beträge:** Medusa rechnet in Franken, zahls.ch in Rappen. Das Plugin rechnet um, abgesichert in
  `backend/src/__tests__/zahls-plugin-amounts.unit.spec.ts`.
- **Webhook:** Medusas eingebaute Route. Signatur: HMAC-SHA256 über den rohen Body im Header `X-Webhook-Signature`.
  `preserveRawBody` für diesen Pfad in `backend/src/api/middlewares.ts` nie entfernen, sonst stimmt keine Signatur.
- **Status:** `confirmed` bei zahls.ch heisst in Medusa sofort «erfasst». Eine zweite Erfassung ist wirkungslos.
- **Zuverlässigkeit:** Die Route antwortet 200, bevor der Webhook verarbeitet ist, auch bei falscher Signatur. zahls.ch
  wiederholt darum nicht. Das Ereignis wartet in Redis und übersteht einen Neustart (`docs/redis.md`).
- **Startsperre:** Fehlt ein Wert, startet der Shop ohne zahls.ch und warnt im Log. Steht in Produktion noch ein
  alter Name in der `.env`, während der neue fehlt, bricht der Start ab.

| Alter Name | Heute |
|---|---|
| `ZAHLS_API_SECRET` | `ZAHLS_API_KEY`, gleicher Wert |
| `PAYREXX_INSTANCE`, `PAYREXX_API_SECRET`, `PAYREXX_WEBHOOK_SECRET` | `ZAHLS_INSTANCE`, `ZAHLS_API_KEY`, `ZAHLS_WEBHOOK_SECRET`, Werte aus dem zahls.ch-Backend |
| `ZAHLS_API_BASE_URL`, `ZAHLS_ENABLED_PSPS`, `PAYREXX_API_BASE_URL`, `PAYREXX_ENABLED_PSPS` | ohne Funktion, Zeile entfernen |

**Plugin und Medusa-Version:** Das Plugin verlangt exakt Medusa 2.18.0, der Shop läuft auf 2.22.2. Darum steht
`legacy-peer-deps` in beiden `.npmrc`; `overrides` helfen bei Peer-Konflikten nicht. Der Schalter kann weg, sobald das
Plugin die eingesetzte Version zulässt.

## Fehlersuche: «Die Zahlung liess sich nicht vorbereiten»

`POST /store/payment-collections/:id/payment-sessions` ist gescheitert. Den Grund sieht nur das Log der Storefront:

```bash
docker compose logs storefront | grep '\[checkout\]'   # der genaue Fehler
docker compose logs medusa | grep -i zahls             # Warnung beim Start
# Abgleich Umgebung, Datenbank und Region:
docker compose exec medusa npx medusa exec ./src/scripts/check-payment-setup.js
```

| | 500 `unknown_error` | 4xx mit Meldung |
|---|---|---|
| Wer antwortet | Medusa | zahls.ch |
| Bedeutung | Provider nicht registriert, ein `ZAHLS_*`-Wert fehlt («Unable to retrieve the payment provider …») | zahls.ch lehnt ab |
| Beheben | `.env` auf dem Server, dann `docker compose up -d medusa` | im zahls.ch-Backend, kein Deploy |
| `check-payment-setup.js` | nennt den fehlenden Wert | meldet «✓», es prüft das Konto nicht |

Bekannte Ablehnungen:

- **«API is not included in your license»**: Testphase abgelaufen oder Plan ohne API-Zugang. Im zahls.ch-Backend unter
  Abo/Lizenz einen Plan mit API wählen. Die nächste Zahlung geht danach durch.
- **401/403 oder Meldung zu Schlüssel oder Instanz**: `ZAHLS_API_KEY` und `ZAHLS_INSTANCE` mit dem Backend vergleichen.

Die Region bietet einen Provider auch dann an, wenn der laufende Prozess ihn nicht registriert hat. Die Storefront kann
das nicht erkennen, darum gibt es das Prüfskript.

## Sortiment und Zahlungsanbieter

Recherche vom August 2026. zahls.ch ist ein White-Label von Payrexx; massgebend ist deren
[Liste nicht unterstützter Geschäftsmodelle](https://docs.payrexx.com/merchant/konto-verifizierung/nicht-unterstuetzte-geschaeftsmodelle).

- **Verboten:** Tabak, E-Zigaretten und Liquids, CBD und THC, Bongs, Wasserpfeifen, Vaporizer. Solche Artikel nie ins
  Sortiment nehmen: Eine Kündigung friert Auszahlungen und Kasse gleichzeitig ein.
- **Grauzone:** Papers, Filter und Grinder sind nicht genannt. Heikel ist die Formulierung «and related businesses» bei
  Cannabis-Shops.
- **Sortiment immer vollständig und genau angeben**, nie beschönigen. Falsche Angaben sind ein Kündigungsgrund.
  Schriftliche Zusagen aufbewahren.
- **Auftritt:** keine Cannabis-Bilder und kein solches Vokabular, sachliche Produkttexte. «Raucherzubehör» wird anders
  beurteilt als «Headshop».
- **MCC:** 5993 (Tabakläden) gilt als Hochrisiko, 5999 (übriger Detailhandel) nicht. Bei Fragen zum Konto nachfragen,
  welcher Code gilt.
- **Unterlagen für eine Prüfung:** Registerauszug, farbige Ausweiskopie, Adressnachweis höchstens 6 Monate alt,
  Sortimentsliste als PDF.

Fällt zahls.ch aus oder kündigt:

1. Vorauskasse per Banküberweisung einschalten. Das kostet nichts und hält den Shop offen.
2. Payrexx nur als Gateway mit eigenen Verträgen (Datatrans, Worldline/Saferpay, eigener TWINT-Vertrag): Diese Anbieter
   prüfen einzeln.
3. Wallee oder Mollie anfragen, sonst ein Acquirer, der MCC 5993 ausdrücklich annimmt.
4. Stripe eher nicht: gleiche Grauzone, bekannt für plötzliche Sperren.
