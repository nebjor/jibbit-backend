# Beleg-Inbox

Admin → **Belege**: Rechnungen, Lieferscheine, Zoll-, Porto- und
Verpackungsrechnungen als PDF oder Foto hineinziehen. Der Server füllt die
Felder vor, du prüfst sie in der Vorschau und bestätigst.

## Ablauf

1. **Hochladen** (PDF, JPEG, PNG, WebP; max. 15 MB). Mehrere Dateien auf
   einmal gehen. Der Dateityp wird am Inhalt erkannt, nicht an der Endung.
   HEIC-Fotos vom iPhone werden abgelehnt (Kamera auf «Maximale
   Kompatibilität» stellen oder als JPEG teilen).
2. **Erkennen** — lokal auf dem Server, ohne externen Dienst:

   | Quelle | Was | Verlässlichkeit |
   |---|---|---|
   | QR-Code der QR-Rechnung | Betrag, Währung, IBAN, Referenz, Gläubiger; mit Swico-«S1»-Infos auch Rechnungsnummer, -datum, UID, MWST-Sätze, Zahlungsfrist | exakt |
   | E-Rechnung im PDF (ZUGFeRD/Factur-X/XRechnung-CII) | alle Kopffelder und Positionen | exakt |
   | Textebene des PDFs | Absender (bekannte), Nummer, Datum, Total, MWST-Nummer, Zahlteil-Text | Vorschlag |

   Höhere Quelle überschreibt tiefere. In der Vorschau zeigt ein Badge,
   woher ein Feld stammt (verschwindet, sobald du es änderst).
   Fotos und Scans: lokal wird nur der QR-Code gelesen. Für den Rest ist
   eine KI-Auslese geplant (siehe unten).
3. **Prüfen** (`src/lib/belege/pruefungen.ts`, läuft live im Formular und
   nochmals im Server):
   - Pflichtfelder je Belegart (Lieferschein ohne Betrag erlaubt)
   - Netto + MWST = Total (Toleranz 5 Rappen bei CHF, 2 Cent sonst)
   - MWST-Betrag = Basis × Satz; Satz üblich für Land und Datum
     (CH ab 2024: 8.1 / 2.6 / 3.8 %, davor 7.7 / 2.5 / 3.7 %; DE 19 / 7 %)
   - Summe der Positionen passt zu Netto oder Total; Menge × Preis je Zeile
   - Prüfziffern: UID/MWST-Nummer, IBAN, QR-Referenz, RF-Referenz;
     QR-IBAN nur mit QR-Referenz
   - Datum nicht in der Zukunft, nicht älter als 2 Jahre; Fälligkeit nach Datum
   - Abweichung von Betrag/Währung/IBAN des QR-Codes
   - Fremdwährung braucht einen Kurs; Auslandsrechnung → Hinweis auf
     separate Zoll-/Einfuhrsteuer-Rechnung
   - **Duplikate**: gleiche Datei (Upload wird abgelehnt), gleicher Absender
     mit gleicher Belegnummer, gleiche Zahlungsreferenz (Fehler);
     gleicher Absender + Datum + Betrag (Warnung)
4. **Bestätigen**: nur ohne Fehler. Bestehende Warnungen müssen per
   Häkchen akzeptiert werden; sie werden am Beleg gespeichert.
   Bestätigte Belege sind unveränderlich und nicht löschbar.
   **Verwerfen** geht nur für Entwürfe (löscht auch die Datei).

## Ablage

Im Buchhaltungs-Volume (`BUCHHALTUNG_DIR`, docker-compose:
`medusa_buchhaltung` → `/app/buchhaltung`), **nicht** unter `/app/static`
(öffentlich):

```
belege/dateien/<sha256>.<pdf|jpg|png|webp>   Original, nie überschrieben
belege/daten/<beleg-id>.json                 erkannte + bestätigte Daten
```

Das Original bleibt unverändert (Aufbewahrungspflicht 10 Jahre, Art. 958f
OR). Das Volume muss in die Backups.

## API

Alle unter `/admin` (Admin-Login nötig):

| Methode | Pfad | Zweck |
|---|---|---|
| GET | `/admin/belege` | Liste |
| POST | `/admin/belege` | `{ dateiname, inhalt_base64 }` → Entwurf |
| GET | `/admin/belege/:id` | Beleg + Prüfungen |
| POST | `/admin/belege/:id` | Entwurf speichern `{ daten }` |
| POST | `/admin/belege/:id/bestaetigen` | `{ daten, akzeptierte_warnungen }` |
| DELETE | `/admin/belege/:id` | Entwurf verwerfen |
| GET | `/admin/belege/:id/datei` | Originaldatei |

Die Vorschau lädt die Datei über das SDK und zeigt sie als `blob:`-Adresse,
weil Caddy auf der API-Domain `X-Frame-Options: DENY` setzt.

## Geplant

- **KI-Auslese** für Fotos, Scans und Positionen als weitere Quelle (Rang
  unter QR-Code und E-Rechnung). Kandidaten: Infomaniak AI (Verarbeitung in
  der Schweiz) gegen Claude Haiku 5.5, Test mit 15–20 echten Belegen.
- Wareneingang aus Lieferschein/Rechnung (Positionen → Produkte → Bestand).
- Export für die Buchhaltung.
