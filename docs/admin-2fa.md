# Zwei-Faktor-Anmeldung (2FA) im Admin

Jeder Admin meldet sich mit Passwort und einem 6-stelligen Code aus einer Authenticator-App an (Google Authenticator,
1Password, …). Das ist Pflicht: ohne 2FA beantwortet der Server unter `/admin` nichts. Kunden im Shop betrifft es nicht.

Einrichtung, Codes und Verschlüsselung bringt Medusa mit. Von uns kommt die Pflicht: `backend/src/lib/admin-mfa.ts`
(Regeln), eingehängt in `backend/src/api/middlewares.ts`, dazu zwei Admin-Widgets `admin-2fa-*.tsx`.

## Regeln

- Offen ist der Admin nur mit aktivem Faktor **und** einer Prüfung, die höchstens 4 Stunden alt ist. Danach neu anmelden.
- Passwort geändert, 2FA neu eingerichtet oder Admin gelöscht: alle älteren Sitzungen und Token sind sofort ungültig.
  Nur wer das Passwort im Profil ändert, bleibt dort angemeldet, höchstens bis zum Ablauf der 4 Stunden.
- 10 Codes pro Konto in 15 Minuten, danach Pause. Der Zähler liegt im Arbeitsspeicher und beginnt nach einem Neustart neu.
- Jeder Code aus der App gilt einmal. Für die nächste Anmeldung den nächsten Code abwarten.
- Abschalten braucht einen Code. Danach kann nur die laufende Sitzung eine neue 2FA setzen, das Passwort allein nicht.

Ausnahmen, genau in dieser Schreibweise:

| Aufruf | Für wen | Warum |
|---|---|---|
| `GET /admin/users/me` (ohne Parameter) | angemeldet, Konto ohne 2FA | Ohne ihn zeigt das Dashboard die Profilseite nicht an. |
| `GET /admin/modules` (ohne Parameter) | angemeldet, Konto ohne 2FA | Ebenso, seit Medusa 2.25. Liefert nur die Namen der Module. |
| `POST /admin/invites/accept` | alle | Eingeladene haben noch kein Konto. Medusa prüft den Einladungslink. |
| `GET /admin/feature-flags` | alle | Braucht schon die Anmeldeseite, in Medusa öffentlich. |

Geheime API-Schlüssel gelten ohne 2FA. Anlegen kann sie nur, wer mit 2FA angemeldet ist.

## Einrichten

1. Im Admin anmelden. Ohne 2FA landet man automatisch im Profil.
2. Bei «Zwei-Faktor-Authentifizierung» auf «Aktivieren», QR-Code scannen, Code eingeben.
3. Die 10 Wiederherstellungscodes ausserhalb des Handys aufbewahren. Jeder ersetzt einmal den Code aus der App.

Neue Codes gibt es im Profil unter «Wiederherstellungscodes», mit einem frischen Code aus der App.

## Passwort ändern

Im Profil unter «Passwort ändern»: aktuelles Passwort, zweimal das neue (mindestens 8 Zeichen). Die 2FA und die
Wiederherstellungscodes bleiben. Nach 10 Versuchen in 15 Minuten ist Pause. Aktuelles Passwort vergessen: auf der
Anmeldeseite «Passwort vergessen», der Link kommt per E-Mail.

## Handy gewechselt

- **Altes Handy noch da:** in Google Authenticator «Konten übertragen». Im Admin ist nichts zu tun.
- **Altes Handy weg:** mit einem Wiederherstellungscode anmelden, im Profil mit einem zweiten Code «Alte App entfernen»
  und **sofort** neu aktivieren. Wer sich dazwischen abmeldet, braucht den Notfall-Weg.

## Notfall: Handy und Codes weg

Auf dem Server, im Ordner mit `docker-compose.yml`. Zuerst der Probelauf, dann mit `schreiben`:

```bash
docker compose exec medusa npx medusa exec ./src/scripts/admin-2fa-zuruecksetzen.js email=<adresse>
docker compose exec medusa npx medusa exec ./src/scripts/admin-2fa-zuruecksetzen.js schreiben email=<adresse>
```

Danach sofort anmelden und neu einrichten: bis dahin genügt das Passwort, um eine neue 2FA zu setzen. Wurde das Handy
gestohlen, vorher das Passwort über «Passwort vergessen» ändern.

## Inbetriebnahme auf dem Server

Reihenfolge einhalten. Schritte 3 bis 6 direkt nacheinander.

1. **Schlüssel** erzeugen, ohne ihn anzuzeigen (im Ordner mit der `.env`):

   ```bash
   sudo sh -c 'grep -q "^AUTH_MFA_ENCRYPTION_KEY=." .env || printf "\nAUTH_MFA_ENCRYPTION_KEY=%s\n" "$(openssl rand -base64 32)" >> .env'
   sudo grep -c '^AUTH_MFA_ENCRYPTION_KEY=.' .env   # muss 1 ausgeben
   ```

   Die `.env` gehört ins Backup. Ohne diesen Schlüssel passt kein Code mehr, dann hilft nur der Notfall-Weg.

2. **nginx**: im `server`-Block der API neben `/auth/token/` ergänzen. Sonst sind keine Pfade nötig.

   ```nginx
   location /auth/mfa/ {
       limit_req zone=jibbit_api_post burst=20 nodelay;
       include /etc/nginx/snippets/jibbit-medusa-proxy.conf;
   }
   ```

   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   ```

3. **Deploy**: `sudo scripts/deploy.sh backend`. Die 2FA selbst braucht keine Migration, das Upgrade auf Medusa 2.25 schon.
   Die Schritte stehen im PR «Medusa 2.22.2 → 2.25.1».
4. **Alte Sitzungen löschen** (betrifft nur den Admin, Kunden bleiben angemeldet):

   ```bash
   docker compose exec redis sh -c "redis-cli --scan --pattern 'sess:*' | xargs -r redis-cli del"
   ```

5. **Anmelden** und 2FA einrichten, siehe oben.
6. **Prüfen**: abmelden, neu anmelden. Es muss nach dem Code gefragt werden.

**Zurück auf einen älteren Stand**: der kennt den Schlüssel nicht und lässt Konten mit 2FA nicht mehr hinein. Vorher den
Notfall-Weg laufen lassen.

Die Uhr des Servers muss stimmen (`timedatectl`), sonst werden richtige Codes abgelehnt.
