# Nachbestellung beim Grosshändler

Im Admin an der Produktseite (Seitenspalte, Abschnitt **«Nachbestellen»**):
Menge eingeben, prüfen, zweimal bestätigen — die Bestellung geht direkt an
den Grosshändler, ohne Login in dessen Shop.

Unterstützt: **Hemag Nova** (shop.hemagnova.ch, CHF) und **Knistermann**
(shop.knistermann.de, EUR).

## Ablauf

1. **Menge eingeben** — in der Bestelleinheit des Lieferanten (Box, Display,
   Beutel), nicht in Einzelstücken.
2. **«Beim Lieferanten prüfen»** — das Backend loggt sich beim Lieferanten
   ein, legt die Ware in den dortigen Warenkorb, liest den **echten
   Gesamtbetrag inkl. Versand** und leert den Warenkorb wieder. Bestellt wird
   dabei nichts.
3. **Häkchen** «Ich bestelle … verbindlich und akzeptiere die AGB von …» und
   **«Verbindlich bestellen»**.
4. **Rückfrage** «Wirklich bestellen?» bestätigen → die Bestellnummer des
   Lieferanten erscheint im Widget und im Protokoll.

## Sicherungen

| Sicherung | Wirkung |
| --- | --- |
| Probelauf als Standard | Ohne `NACHBESTELLUNG_MODUS=live` endet jeder Vorgang unmittelbar vor dem Absenden. |
| Fremder Warenkorb | Liegt beim Lieferanten schon etwas im Warenkorb (von Hand gesammelt), wird **abgebrochen** — nichts wird mitbestellt oder gelöscht. |
| Signierter Einmal-Beleg | Bestellt wird genau, was in der Vorschau stand; der Beleg gilt 15 Minuten und nur einmal (auch nach Neustart, über das Protokoll). |
| Betragsvergleich | Unmittelbar vor dem Absenden wird der Betrag erneut gelesen. Weicht er auch nur um 1 Rappen/Cent ab: nichts bestellt. |
| Mengenprüfung | Ändert der Lieferant die Menge still (Mindestmenge, Staffel, Lager): Abbruch. |
| Obergrenzen | `NACHBESTELLUNG_MAX_BETRAG` (Standard 1500) und `NACHBESTELLUNG_MAX_MENGE` (Standard 500). |
| Ein Vorgang je Lieferant | Zwei gleichzeitige Klicks laufen nicht parallel. |
| «Unklar» | Kommt nach dem Absenden keine eindeutige Antwort, wird **nie automatisch wiederholt**. Das Widget zeigt einen roten Hinweis: im Lieferantenkonto nachsehen. |

## Einrichtung (Server)

In der `.env` neben `docker-compose.yml` (siehe `.env.example`):

```sh
HEMAGNOVA_EMAIL=…
HEMAGNOVA_PASSWORT=…
KNISTERMANN_EMAIL=…
KNISTERMANN_PASSWORT=…
NACHBESTELLUNG_MODUS=probelauf
```

Dann `docker compose up -d medusa`. **Nie** Zugangsdaten ins Repository —
es ist öffentlich.

Am Produkt muss ein Lieferant mit Artikelnummer hinterlegt sein
(`product.metadata.suppliers`, dieselben Daten wie die abgeschaltete
Nachschub-Ansicht). Fehlt er, bietet das Widget ein kleines Formular an.
Artikelnummer = die Nummer im Lieferantenshop (Hemag z.B. `RB7321`,
Knistermann z.B. `PURIZE-098`).

### Erster Einsatz: Probelauf je Lieferant

Pro Lieferant einmal an einem Produkt mit kleiner Menge durchspielen. Ein
erfolgreicher Probelauf heisst: Login, Artikel finden, Warenkorb, Kasse und
Betrag lesen funktionieren — nur das Absenden fehlt noch.

- **Hemag Nova**: Bietet Hemag mehrere Versand- oder Zahlarten an, bricht
  der Probelauf ab und nennt die Codes. Den gewünschten in
  `HEMAGNOVA_VERSANDART` (`carrier_code/method_code`) bzw.
  `HEMAGNOVA_ZAHLART` eintragen.
- **Knistermann**: Versand- und Zahlart sind die im Knistermann-Konto
  voreingestellten — im Konto prüfen.

Erst danach `NACHBESTELLUNG_MODUS=live` setzen und neu starten. Die erste
echte Bestellung am besten klein halten und im Lieferantenkonto kontrollieren.

## Technik

Code: `backend/src/lib/nachbestellung/`, Admin-API
`backend/src/api/admin/nachbestellung/`, Widget
`backend/src/admin/widgets/nachbestellen-widget.tsx`.

- **Hemag Nova** läuft über die **offizielle GraphQL-Schnittstelle** des
  Magento-Shops (`/graphql`): `generateCustomerToken`, `customerCart`,
  `addProductsToCart`, `placeOrder`. Stabil — dieselbe Schnittstelle nutzen
  Magentos eigene Apps. Der Login-Token wird nach jedem Vorgang widerrufen.
- **Knistermann** (Shopware 6) gibt seine Store-API nicht frei. Der Adapter
  nutzt deshalb die festen Storefront-Routen (`/account/login`,
  `/checkout/line-item/add`, `/checkout/confirm`, `/checkout/order`) und liest
  die Seiten. Das ist **weniger stabil**: ändert Knistermann sein Theme,
  bricht der Adapter mit einer klaren Meldung ab (er rät nie und schickt kein
  unerkanntes Formular ab) und muss angepasst werden.

Beide Adapter melden sich mit dem User-Agent
`jibbit-nachbestellung/1.0 (+https://jibbit.ch)`. Captchas oder
Zusatzcodes beim Login werden **nicht** umgangen — kommt so etwas dazu, geht
es nur noch von Hand.

Prüfen Sie die AGB der Lieferanten zu automatisierten Bestellungen; im
Zweifel kurz Bescheid geben — Hemag Nova bietet über die Magento-Schnittstelle
womöglich auch einen offiziellen Zugang an.

## Protokoll

`/app/buchhaltung/nachbestellungen/protokoll.jsonl` (Volume
`medusa_buchhaltung`, also in den Backups) — eine Zeile je Versuch mit
Lieferant, Positionen, Betrag, Status (`bestellt`, `probelauf`, `fehler`,
`unklar`), Bestellnummer und Admin-Benutzer. Nie Zugangsdaten.
Abruf: `GET /admin/nachbestellung/protokoll?artikelnummer=…`.
