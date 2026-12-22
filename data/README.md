# Referenzdaten

Produkte, Preise, Bestand, EAN, Gewicht und Marke werden im Admin gepflegt, nicht hier.

- **`odoo-redirects.json`**: alte `/shop/…`-Adressen von jibbit.ch und ihre Ziele. Die Storefront liest ihre eigene
  Fassung (`lib/seo/legacy-redirects.data.json` in `jibbit-frontend`).
- **`gtin-scan-sheet.csv`**: Arbeitsliste, eine Zeile je Variante, mit den Vorschlägen aller Quellen. Gescannte Nummern
  in die Spalte «GESCANNT», danach ins Admin (Variante → EAN).
- **`gtin-candidates.json`, `gtin-knistermann.json`, `gtin-hemagnova.json`, `gtin-sunvi.json`**: die Vorschläge mit
  Fundstelle und Begründung.

Die GTIN sind **ungeprüfte Vorschläge** aus fremden Shops (September 2026). Ins Admin gehört nur, was an der Ware
gescannt ist:

- Einzelpackung und Display oder Box haben verschiedene Nummern. Hemag Nova und Sunvi nennen meist nur die Nummer des
  Gebindes, auch wo der Vorschlag bei «Einzeln» steht.
- Kailar weiss, schwarz und pink teilen sich in den Quellen eine Nummer; höchstens eine stimmt.
- PURIZE 9 mm und Super Slim: Die Quellen widersprechen sich, bei 9 mm hängt die Nummer an der Farbe.

Dieses Repo ist öffentlich: keine Einkaufspreise, Bestellnummern oder Kundendaten ablegen.
