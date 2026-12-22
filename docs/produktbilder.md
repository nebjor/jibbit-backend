# Produktbilder

Neue Bilder im Admin beim Produkt hochladen. Der Server legt sie als WebP mit höchstens 2000 px ab
(`backend/src/modules/optimized-file/`).

## Wo die Bilder liegen

| | |
|---|---|
| Ablage und Auslieferung | `/app/static` im Container, Docker-Volume `medusa_data` |
| Umgebungsvariable | `MEDUSA_UPLOAD_DIR=/app/static` |
| Adresse in der Datenbank | `${MEDUSA_BACKEND_URL}/static/<key>` |

- Medusa liefert `/static` fest verdrahtet aus `<Verzeichnis der medusa-config>/static` aus. Volume und
  `MEDUSA_UPLOAD_DIR` müssen darauf zeigen, sonst sind die Bilder nach dem nächsten Deploy weg, ohne Fehlermeldung.
- `MEDUSA_BACKEND_URL` wird beim Upload in die Datenbank geschrieben. Ein falscher Wert lässt sich später nicht über die
  Umgebung korrigieren, die Bilder müssen neu hochgeladen werden.
- Die Storefront lädt Bilder nicht direkt, sondern über ihre Route `/media/…` (`jibbit-frontend/lib/media.ts`).

```bash
docker compose exec medusa ls /app/static | head
curl -sI https://api.jibbit.ch/static/<key>
```

## Viele Bilder auf einmal

Für den ersten Import gebaut, geht auch später. Die Zuordnung Foto → Produkt steht in
`backend/media/product-images.json`; `product` muss dem Produkttitel **exakt** entsprechen, das erste Bild wird zum
Vorschaubild.

Auf dem eigenen Rechner aufbereiten und das Ergebnis committen:

```bash
npm install
node scripts/prepare-product-images.mjs "<Ordner mit den Originalfotos>" \
  backend/media/produktbilder backend/media/product-images.json
```

Auf dem Server hochladen (der Ordner ist nicht im Image, darum `cp`):

```bash
docker compose cp ./backend/media medusa:/app/media

# Probelauf
docker compose exec medusa npx medusa exec ./src/scripts/import-product-images.js /app/media/product-images.json

# schreiben
docker compose exec medusa npx medusa exec ./src/scripts/import-product-images.js schreiben /app/media/product-images.json
```

Ein zweiter Lauf lädt nichts doppelt hoch und ergänzt nur neue Fotos (`product.metadata.image_sources`). Das Skript
bricht ab, wenn `MEDUSA_BACKEND_URL` fehlt oder in Produktion auf eine interne Adresse zeigt; für Testboxen gibt es
`allow-internal-url`.

## Wechsel auf einen Objektspeicher

In `backend/medusa-config.ts` den S3-Provider eintragen. Die Adressen enthalten dann kein `/static/` mehr, die
Storefront liefert sie unverändert aus und braucht für `next/image` einen Eintrag in `images.remotePatterns`.
