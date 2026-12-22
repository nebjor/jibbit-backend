# Kunden aus Odoo übernehmen

Der Weg vom alten Shop zu Medusa: Kunden werden übernommen, Bestellungen bleiben in Odoo, Produkte und Preise werden im
Admin gepflegt. Alles hier betrifft **Personendaten**, die Löschfristen stehen unter [Datenschutz](#datenschutz-dsg).

| Schritt | Skript | Ergebnis |
|---|---|---|
| Kunden aus Odoo holen | `scripts/odoo-export-customers.mjs` | `partners.json` |
| Bestellungen aus Odoo holen | `scripts/odoo-export-orders.mjs` | `orders.json`, nur Sicherung und Auswertung |
| Kunden nach Medusa spielen | `backend/src/scripts/import-customers.ts` | Kunden und Adressen |
| Anmeldung vorbereiten (Pflicht) | `backend/src/scripts/prepare-odoo-logins.ts` | «Passwort vergessen» funktioniert |

## 1. Zugang

In Odoo unter **Mein Profil → Konto-Sicherheit → Neuer API-Schlüssel**. Der Schlüssel wird einmal angezeigt; das
normale Passwort geht bei Odoo Online nicht. Der Benutzer braucht Leserechte auf *Verkauf* und *Kontakte*.

## 2. Export

Die Dateien gehören **nicht** ins Repository. `.gitignore` fängt sie nur im Wurzelverzeichnis ab.

```bash
OUT=~/odoo-export-$(date +%F)
mkdir -p "$OUT" && chmod 700 "$OUT"

export ODOO_URL=https://jibbit.ch
export ODOO_DB=<datenbankname>        # nicht die Domain
export ODOO_USER=<odoo-login>
export ODOO_API_KEY=<api-schlüssel>

node scripts/odoo-export-customers.mjs "$OUT"
node scripts/odoo-export-orders.mjs    "$OUT"
```

| Option | Wirkung |
|---|---|
| Kunden: *(keine)* | Partner mit `customer_rank > 0` und ihre Unterkontakte |
| Kunden: `all-partners` | alle Partner, auch Lieferanten und Mitarbeiter; meist unerwünscht |
| Kunden: `skip-archived` | archivierte Partner nicht holen |
| Bestellungen: `confirmed-only` | nur `sale` und `done` |
| Bestellungen: `states=sale,done,cancel` | gewählte Zustände |
| Bestellungen: `from=2020-01-01` | ab diesem Bestelldatum |

Bewusst **nicht gelesen** werden interne Notizen, Kundenbemerkungen, Portal-Token, Bilder, Bankverbindungen und
Anhänge. Fehlt ein Feld in der Odoo-Version, warnt das Skript und macht ohne das Feld weiter.

## 3. Prüfen

`partners-summary.json` und `orders-summary.json` enthalten nur Zahlen und Odoo-IDs:

- **`without_email`**: Diese Partner lassen sich nicht anlegen, Medusa erkennt Kunden an der E-Mail.
- **`duplicate_email_groups`**: Der Import führt sie zusammen. Bei vielen vorher in Odoo aufräumen.
- **`without_country`**: Ohne Land kein Versand. `country=ch` beim Import nimmt die Schweiz an.
- **`by_state`**, **`confirmed_revenue`**: Nur `sale` und `done` sind Umsatz, Angebote nicht.

## 4. Import

Auf der Zielinstanz, mit der Datenbank, die produktiv ist. **Ohne das Wort `schreiben` ist jeder Lauf ein Probelauf.**
`schreiben` steht als erstes Argument nach dem Skriptpfad, Argumente haben keine Bindestriche, unbekannte brechen ab.
Im Container heissen die Skripte `.js`.

```bash
cd backend
npx medusa exec ./src/scripts/import-customers.ts "$OUT/partners.json" country=ch
npx medusa exec ./src/scripts/import-customers.ts schreiben "$OUT/partners.json" country=ch

# Pflicht. Konflikte zuerst im Admin zusammenführen.
npx medusa exec ./src/scripts/prepare-odoo-logins.ts
npx medusa exec ./src/scripts/prepare-odoo-logins.ts schreiben

# Optional: alle per Mail einladen, ihr Passwort zu setzen
npx medusa exec ./src/scripts/prepare-odoo-logins.ts schreiben invite
```

| Option von `import-customers.ts` | Wirkung |
|---|---|
| `country=ch` | Land für Adressen ohne Land |
| `limit=25` | nur die ersten 25 Kunden |
| `include-inactive` | archivierte Partner ebenfalls |
| `include-non-customers` | auch Partner mit `customer_rank = 0` |

Ein zweiter Lauf legt nichts doppelt an und überschreibt keine bestehenden Kunden. Nur wer gar keine Adresse hat,
bekommt sie nachgetragen.

### Wie aus Partnern Kunden werden

1. Nur Partner mit brauchbarer E-Mail werden Kunden.
2. Unterkontakte sind Adressen, ausser `type = contact` mit eigener E-Mail: Die werden ein eigener Kunde mit dem
   Firmennamen des Elternteils.
3. Hat die Firma keine E-Mail, ihre Ansprechperson aber schon, erbt diese die Firmenadressen.
4. Gleiche E-Mail heisst ein Kunde. Die Reihenfolge steht in `backend/src/scripts/odoo-customer-mapping.ts`.
5. `invoice` wird die Standard-Rechnungsadresse, `delivery` die Standard-Lieferadresse.
6. Adressen ohne Land werden verworfen.

In `metadata` stehen danach `odoo_partner_id`, `odoo_partner_ids`, `odoo_commercial_partner_id`, `odoo_pricelist`,
`odoo_vat`, `odoo_lang` und `odoo_ref`.

## 5. Passwörter

Passwörter lassen sich nicht übernehmen: Odoo hasht mit PBKDF2, Medusa mit scrypt. Importierte Kunden haben deshalb
keine Anmeldung, und «Passwort vergessen» antwortet für sie mit 201, **ohne eine Mail zu schicken**.

`prepare-odoo-logins.ts` legt darum für jede importierte Adresse eine Anmeldung mit einem zufälligen Passwort an, das
niemand kennt, verknüpft mit dem bestehenden Kunden (`app_metadata.customer_id`). Danach funktioniert «Passwort
vergessen».

**Doppelte Kunden:** Der Unique-Index von Medusa geht über E-Mail **und** `has_account`. Registriert sich ein
importierter Kunde ohne vorbereitete Anmeldung neu, entsteht ein zweiter Datensatz, und Adressen und Bestellungen hängen
am ersten. Das Skript zählt solche Fälle als «Konflikte», ein Subscriber warnt bei `customer.created` im Log.
Zusammengeführt wird von Hand im Admin.

## Warum Bestellungen in Odoo bleiben

Odoo ist das Archiv für Buchhaltung (OR 958f: **zehn Jahre**) und Gewährleistung. Medusa legt Bestellungen über
Workflows an; ein Massenimport würde Bestand verschieben, Zahlungen anlegen und Mails auslösen, und direktes Schreiben
in die Tabellen ergäbe Bestellungen, mit denen im Admin nichts mehr geht.

## Datenschutz (DSG)

Die Exportdateien sind eine vollständige Kopie der Kundendatenbank.

| Datei | Frist |
|---|---|
| `partners.json` | löschen, sobald der Import geprüft ist, **spätestens 30 Tage** nach dem Umzug |
| `orders.json` | löschen, sobald die Auswertungen gemacht sind, **spätestens 90 Tage** nach dem Umzug |
| `*-summary.json` | dürfen bleiben |

```bash
shred -u ~/odoo-export-*/partners.json ~/odoo-export-*/orders.json   # falls vorhanden
rm -rf ~/odoo-export-*
```

Dazu:

- Kopien in Downloads, Laptop-Backups, Cloud-Ordnern und auf USB-Sticks löschen.
- `~/.bash_history` enthält den API-Schlüssel, wenn er per `export` gesetzt wurde.
- Den API-Schlüssel in Odoo zurückziehen.
- Nie ins Repository. Testdaten hier sind erfunden.

## Fehlerbilder

| Meldung | Ursache |
|---|---|
| `Login abgelehnt` | Passwort statt API-Schlüssel, falscher `ODOO_DB`, oder kein RPC-Zugriff |
| `odoo.exceptions.AccessError` | Leserechte auf *Verkauf* oder *Kontakte* fehlen |
| `Feld customer_rank fehlt — es werden ALLE Partner exportiert` | sehr alte Odoo-Version, Ausgabe vor dem Import durchsehen |
| `Keine Bestellungen gefunden` | `states=` oder `from=` zu eng |
| `error: Unknown arguments` | Bindestriche am Argument |
| `ABBRUCH — Argumente nicht verstanden` | Tippfehler, nichts wurde geändert |
| `MODUS: PROBELAUF`, obwohl geschrieben werden sollte | `schreiben` fehlt |
