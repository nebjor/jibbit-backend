# Abholung im Laden

jibbit hat ein Ladenlokal: **Unterwegli 1, 8404 Winterthur**, Mo–Fr 09:00–17:00 (identisch mit dem
Google-Unternehmensprofil). Onlinebestellungen können dort gratis abgeholt werden. Entscheid des Inhabers vom
2026-10-05.

## Wie es in Medusa aussieht

Die Abholung ist eine gewöhnliche **Shipping Option** auf derselben Service-Zone («Schweiz») wie der Versand, mit
demselben Provider (`swiss-shipping_swiss-shipping`) und demselben Versandprofil:

| Feld | Wert |
|---|---|
| Name | `Abholung im Laden` |
| `price_type` | `flat`, Preis 0 (CHF und Region Schweiz) |
| `type` | `{ label: "Abholung", code: "pickup" }` |
| `data` | `{ id: "swiss-pickup", pickup: true, address: "Unterwegli 1, 8404 Winterthur" }` |
| `metadata` | `{ pickup: true, address: "Unterwegli 1, 8404 Winterthur" }` |
| Regeln | `enabled_in_store = true`, `is_return = false` (wie der Versand) |

Auf Staging (`api-test.jibbit.ch`, Datenbank wird Produktion) ist sie angelegt: `so_01M45H9J4SFSZ6WMABCR0BBNER`.
Der Seed (`backend/src/scripts/seed.ts`) legt sie auf einer frischen Installation an und holt sie auf einer
bestehenden beim nächsten Lauf nach (Prüfung über `type.code`/`data.pickup`, nicht über den Namen).

**Bewusst kein Fulfillment-Set vom Typ `pickup`.** Medusa kennt an einem Lager Fulfillment-Sets vom Typ `shipping`
und `pickup`. Ein eigenes Pickup-Set brächte eine zweite Service-Zone und einen anderen Reiter im Admin, sonst nichts
(ausser dass das Dashboard dann selbst «Als abgeholt markieren» statt «Als versendet markieren» zeigen würde — das
erledigt bei uns das Widget «Abholung», siehe unten):
Die Store-API liefert die Option so oder so in derselben Liste (`GET /store/shipping-options?cart_id=…`), der Preis
ist so oder so 0, und Storefront wie Mails lesen die Marker an der Option. Sollte das Lager einmal nicht der Laden
sein (zwei Standorte), ist der Umzug in ein Pickup-Set am zweiten Lager der richtige Schritt — dann trägt die Option
dieselben Marker und nichts im Code muss sich ändern.

## Woran die Abholung erkannt wird — nie am Namen

Drei Marker, alle in `backend/src/lib/pickup.ts`:

1. **`shipping_method.data.pickup === true`.** Der Provider stempelt ihn beim Hinzufügen zum Warenkorb
   (`validateFulfillmentData` in `src/modules/swiss-shipping/service.ts`, Medusa ruft das für jede Option), die
   Storefront schickt ihn zusätzlich mit. Medusa kopiert `data` beim Abschluss auf die Bestellung, die Store-API gibt
   es mit `GET /store/orders/:id` zurück. Das ist der Weg, den die Bestellseite der Storefront nimmt.
2. **`order.metadata.pickup === true`.** Setzt die Storefront als Cart-Metadatum, Medusa kopiert es auf die Bestellung.
3. **Die Option selbst:** `type.code === "pickup"` oder `metadata.pickup === true` oder `data.id === "swiss-pickup"`.
   Dafür lädt `resolvePickup()` die Shipping Options der Versandmethoden nach — der Rückfall, falls jemand die Option im
   Admin ohne `data` neu anlegt.

Scheitert das Nachladen, gilt die Bestellung als Versand; eine Mail fällt deshalb nie aus.

## Was im Admin zu tun ist (Ablauf für das Team)

1. Bestellung kommt rein: Die Betreiber-Mail trägt «– Abholung im Laden» im Betreff und den Hinweis «nicht versenden».
   Die Kundin bekommt die Bestellbestätigung mit «wir melden uns, sobald die Bestellung
   abholbereit ist», Ladenadresse und Abholzeiten.
2. Ware bereitlegen.
3. **Als abholbereit melden** = Bestellung → **Fulfillment anlegen** («Artikel erfüllen» → «Erfüllung erstellen»),
   «Benachrichtigung senden» eingeschaltet lassen. Ein Klick genügt: Medusa löst `order.fulfillment_created` aus, der
   Subscriber (`backend/src/subscribers/order-fulfillment-created.ts`) erkennt die Abholung und schickt die
   **Abholbereit-Mail** (`pickup-ready`): Artikel, Laden, Abholzeiten, «Bestellbestätigung mitnehmen», keine
   Sendungsnummer. Bei Versandbestellungen schickt dieser Schritt nichts; dort kommt die Versandbestätigung erst mit
   «Als versendet markieren».
4. **Kundin holt ab → «Wurde abgeholt».** Bei Abholbestellungen steht in der rechten Spalte der Bestellung die Karte
   **«Abholung»** mit einem Knopf «Wurde abgeholt» pro offenem Fulfillment (mit Rückfrage). Das Fulfillment steht danach
   im Dashboard auf «Geliefert», ebenso der Erfüllungsstatus der Bestellung. Die Kundin bekommt dabei keine Mail. Ohne Fulfillment
   sagt die Karte «Zuerst Fulfillment anlegen – das schickt die Abholbereit-Mail.»

**«Als versendet markieren» gibt es bei Abholbestellungen nicht.** Das Widget blendet den Knopf aus, und der Server
lehnt `POST /admin/orders/:id/fulfillments/:fulfillment_id/shipments` für Abholbestellungen mit 403 ab («Abholbestellung:
bitte «Wurde abgeholt» benutzen.»). Versandbestellungen sind davon nicht betroffen. Lässt sich die Abholung wegen eines
Datenbankfehlers nicht feststellen, lässt der Server durch (Log `[abholung]`): Ein blockierter Versand wäre schlimmer
als eine Abholbestellung, die «versendet» heisst — eine zweite Abholbereit-Mail gibt es dabei nicht (Schlüssel
`shipping-confirmation:<Fulfillment-ID>`).

Es gibt in Medusa keinen Knopf «abholbereit» — bei einer Abholbestellung ist «Fulfillment anlegen» dieser Knopf. Laden,
Rendern und Senden der Mail teilen sich beide Subscriber in `backend/src/lib/shipment-mail.ts`.

### Technik von «Wurde abgeholt»

- Widget: `backend/src/admin/widgets/abholung-widget.tsx` (Zone `order.details.side.before`). Ob es eine
  Abholbestellung ist, fragt es den Server (`GET /admin/orders/:id/abholung`, entscheidet mit `resolvePickup()`, also
  mit allen drei Markern). Den Knopf «Als versendet markieren» findet es über die übersetzte Beschriftung
  (`orders.fulfillment.markAsShipped`), wie `zugestellt-ausblenden-widget.tsx`. Auf dieselbe Weise zeigt es am
  Fulfillment «Wartet auf Abholung» / «Awaiting pickup» statt «Wartet auf Versand» / «Awaiting shipping».
- Route: `POST /admin/orders/:id/abholung/:fulfillment_id/abgeholt` prüft Abholung, Zugehörigkeit des Fulfillments,
  storniert/schon abgeholt (`backend/src/lib/abholung.ts`) und ruft dann Medusas eigenen
  `markOrderFulfillmentAsDeliveredWorkflow` auf (`no_notification: true`). Der Workflow braucht kein vorheriges
  «versendet»; er setzt `delivered_at` und bucht die Menge als geliefert.
- Medusas eigene Route `…/mark-as-delivered` bleibt gesperrt (`backend/src/lib/zugestellt-schutz.ts`), «Als geliefert
  markieren» bleibt ausgeblendet. Unsere Route ruft den Workflow direkt auf und geht nicht über diese Sperre.
- Sperre «versendet»: `backend/src/lib/abholung-schutz.ts`, eingehängt in `backend/src/api/middlewares.ts`.

### Abholbereit-Mail verpasst

Früher holte «Als versendet markieren» eine verpasste Abholbereit-Mail nach. Diesen Weg gibt es nicht mehr. Wenn die
Mail nicht rausging (beim Fulfillment «Benachrichtigung senden» aus, oder der Versand ist gescheitert — Log
`[order.fulfillment_created]` / `[notify]`), und die Ware noch nicht abgeholt ist:

1. Fulfillment stornieren: in der Karte «Erfüllung #…» das Menü (⋯) → **«Abbrechen»** (geht, solange es weder
   versendet noch abgeholt ist). Medusa bucht Bestand und Reservierung zurück.
2. **Fulfillment neu anlegen**, «Benachrichtigung senden» eingeschaltet. Das neue Fulfillment hat eine neue ID und damit
   einen neuen Schlüssel — die Abholbereit-Mail geht raus.

Einen Knopf «Mail erneut senden» gibt es nicht. Ist die Ware schon abgeholt, braucht es die Mail nicht mehr. Ist das
Fulfillment schon als versendet markiert (ältere Bestellungen von vor der Sperre), lässt Medusa es nicht mehr
stornieren — dann bleibt nur, die Kundin direkt zu informieren.

## Lieferadresse einer Abholbestellung

Medusa verlangt für jede Shipping Option eine Lieferadresse im Liefergebiet der Service-Zone. Die Storefront füllt
sie bei Abholung mit Name und Telefon der Kundin und der Ladenadresse. Folge: Im Admin steht als Lieferadresse der
Laden. Die Kundenmails zeigen diese Adresse deshalb **nicht** als «Lieferadresse», sondern den Block «Abholung im
Laden» mit Adresse und Abholzeiten (`deliveryBlock()` in `order-notification.ts`).

## Adresse und Zeiten ändern

Adresse und Abholzeiten stehen an drei Orten, alle müssen mit:

- `backend/src/lib/pickup.ts` (`PICKUP_ADDRESS_LINES`, `PICKUP_HOURS`) — die Mails,
- die Shipping Option im Admin (`data.address`, `type.description`) — nur Freitext, nirgends ausgewertet,
- `jibbit-frontend/lib/config.ts` (`BUSINESS`, `PICKUP`) — Kasse, Bestellseite, /service/versand, FAQ, Kontakt,
  JSON-LD (`Store` mit `openingHoursSpecification`).

Und das Google-Unternehmensprofil, von dem die Zeiten stammen.

## Offen / bekannt

- Die zweite Option «Free Shipping» (`so_01M206SVAWJGGGGXNYB97VFTSS`, flat 0 mit `item_total >= 69`-Regel) ist ein
  Überbleibsel vom 2026-09-08 — die Regel wertet in 2.13.6 falsch aus (Kommentar im Seed). Sie wurde hier nicht
  angefasst (kein Löschen über die Admin-API aus dem Agenten). Prüfen und im Admin löschen.
- Die Lageradresse im Admin heisst «Wintethur» (Tippfehler), Lager «Jibbit Headquarter». Nur kosmetisch; die
  Storefront liest die Adresse aus `lib/config.ts`.
