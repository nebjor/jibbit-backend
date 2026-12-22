# jibbit-backend

Backend von [jibbit.ch](https://jibbit.ch): Medusa 2.22 mit eigenen Admin-Seiten, Mails, Versand und Zahlung über
zahls.ch. Die Storefront liegt im Repo `nebjor/jibbit-frontend`. Auf dem Server heisst der Ordner dieses Repos aus
historischen Gründen `medusa-ecom`.

## Was wo liegt

| Ort | Inhalt |
|---|---|
| `backend/medusa-config.ts` | Module, Zahlung, Versand, Mail, Startsperren für fehlende Werte |
| `backend/src/admin/` | Seiten (`routes/`) und Widgets im Admin |
| `backend/src/api/` | eigene Routen für Admin, Storefront und den zahls.ch-Webhook |
| `backend/src/lib/` | Logik und Regeln, möglichst ohne Medusa-Importe, darum einfach testbar |
| `backend/src/modules/` | Provider: Versand, Bildablage, SMTP |
| `backend/src/workflows/`, `subscribers/`, `jobs/` | Abläufe mit Rückabwicklung, Reaktionen auf Ereignisse, geplante Jobs |
| `backend/src/scripts/` | Skripte, die von Hand mit `medusa exec` laufen |
| `backend/src/__tests__/` | Unit-Tests |
| `data/` | Weiterleitungen aus Odoo und GTIN-Recherche, siehe `data/README.md` |
| `scripts/` | Deploy, Backup, Ersteinrichtung des Servers, Odoo-Export, Bildaufbereitung |
| `docker-compose.yml`, `.env.example` | der ganze Stack und seine Einstellungen |
| `Caddyfile`, `deploy/nginx/` | zwei Varianten für den Reverse-Proxy: Caddy (Profil `caddy`) oder ein vorhandenes nginx |

Medusa lädt `admin/`, `api/`, `jobs/`, `subscribers/` und `workflows/` über den Dateipfad. Eine Datei dort ist also in
Gebrauch, auch wenn nichts sie importiert.

## Entwickeln

```bash
npm install
cp .env.example .env                       # Pflichtwerte ausfüllen
cp backend/.env.template backend/.env      # DATABASE_URL auf das Postgres aus Compose setzen
docker compose up -d postgres redis
npm run db:migrate && npm run seed
npm run dev                                # Admin: http://localhost:9000/app
```

Prüfen: `npm run typecheck --workspace=backend` und `npm run test:unit --workspace=backend`. Beides läuft auch in der
CI, dazu der Bau des Docker-Images.

Das Repo ist ein npm-Workspace, das Image baut aber nur aus `backend/`. Nach jeder Änderung an Abhängigkeiten muss
darum auch `backend/package-lock.json` neu erzeugt werden (Anleitung im `backend/Dockerfile`).

## Deployen

GitHub baut das Image nach dem Merge auf `main`. Auf dem Server: `sudo scripts/deploy.sh backend` (oder `shop`). Das
Skript bricht ab, wenn die CI nicht grün ist oder eine Migration nötig sein könnte, sichert die Datenbank und kehrt bei
einem Fehlstart zum alten Stand zurück.

Skripte heissen im Container `.js`, lokal `.ts`:

```bash
docker compose exec medusa npx medusa exec ./src/scripts/check-payment-setup.js
```

## Dokumente

| Datei | Wofür |
|---|---|
| [docs/zahls-plugin.md](docs/zahls-plugin.md) | Zahlung: Einrichtung, Fehlersuche, Sortiment und Zahlungsanbieter |
| [docs/redis.md](docs/redis.md) | Redis: was darauf läuft, Kontrolle, Notausgang |
| [docs/e-mails.md](docs/e-mails.md) | alle Mails mit Auslöser |
| [docs/abholung-im-laden.md](docs/abholung-im-laden.md) | Ablauf bei Abholung |
| [docs/bestellungen-loeschen.md](docs/bestellungen-loeschen.md) | Testbestellungen löschen, Datenbankzugriff |
| [docs/kunden-email-aendern.md](docs/kunden-email-aendern.md) | falsche E-Mail-Adresse korrigieren |
| [docs/admin-dashboard.md](docs/admin-dashboard.md) | wie das Verkaufs-Dashboard rechnet |
| [docs/buchhaltung.md](docs/buchhaltung.md) | Berichte und Jahresroutine für die Steuern |
| [docs/produktbilder.md](docs/produktbilder.md) | Ablage und Upload der Bilder |
| [docs/shop-config.md](docs/shop-config.md) | Einstellungen pro Shop, Vorlage für weitere Shops |
| [docs/odoo-datenmigration.md](docs/odoo-datenmigration.md) | Kunden aus Odoo, Logins, Löschfristen |
| [docs/google-traffic.md](docs/google-traffic.md) | offene Ideen für mehr Besucher über Google |
| [Nachschub](backend/src/admin/NACHSCHUB-ABGESCHALTET.md) | abgeschaltete Nachschubsteuerung |
