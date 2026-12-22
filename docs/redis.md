# Redis im Betrieb

Dienst `redis` im Compose, Volume `redis_data`. Medusa bekommt `REDIS_URL=redis://redis:6379`. Konfiguration:
`backend/src/lib/redis-modules.ts`.

## Was darauf läuft

| Teil | Wozu |
|---|---|
| Sessions | Die Anmeldung im Admin überlebt einen Neustart. |
| Event-Bus | Ereignisse wie `order.placed` warten als Job, bis ein Subscriber sie verarbeitet hat. |
| Workflow-Engine | Wiederholungen, Timeouts und geplante Jobs (`src/jobs/`). |
| Locking | Sperren beim Reservieren von Bestand und im Checkout. |

Ohne `REDIS_URL` (lokal, Tests, `medusa build`) nimmt Medusa seine In-Memory-Module. Ein Cache läuft bewusst nicht
darauf: Er gehört nicht in ein Redis mit `noeviction`.

## Gut zu wissen

- **Mail-Fehler werden nicht wiederholt.** Die Subscriber fangen Fehler ab (`backend/src/lib/notify.ts`), für den
  Event-Bus ist das Ereignis erledigt. Der Fehler steht im Log unter `[notify]`. Wer `attempts` setzen will, muss zuerst
  jeden Subscriber gegen Doppelversand sichern.
- **Ein Job kann doppelt laufen**, wenn der Prozess mittendrin stirbt. Mails ohne eigenen Schlüssel gehen dann ein
  zweites Mal raus (`docs/e-mails.md`).
- **Skripte (`medusa exec`) verarbeiten keine Ereignisse.** Löst ein Skript eines aus, verarbeitet es der laufende
  Server, samt Mails an Kunden. Läuft kein Server, wartet es, bis einer startet.
- **Erledigte Ereignisse werden sofort gelöscht**, weil `auth.password_reset` das Reset-Token enthält. Gescheiterte
  bleiben höchstens 7 Tage und höchstens 500 Stück.
- **`noeviction`:** Ist der Speicher voll, löscht Redis nichts, sondern lehnt Schreibzugriffe ab
  (`OOM command not allowed`). Jede andere Einstellung dürfte wartende Jobs löschen. Grenze: `REDIS_MAXMEMORY`,
  Vorgabe 128 MB.
- **AOF (`everysec`):** Bei einem Absturz geht höchstens die letzte Sekunde verloren.
- **Nicht im Backup**, das ist in Ordnung: Verloren gingen Sessions und gerade wartende Ereignisse.

## Prüfen

```bash
docker compose logs medusa | grep -i -E "redis|event bus|locking"
```

Erwartet sind Verbindungszeilen für `event-bus-redis`, `workflow-engine-redis` und `locking-redis`. Steht dort
`Local Event Bus installed` oder `Using "in-memory" as default`, ist `REDIS_URL` im Container leer
(`docker compose exec medusa printenv REDIS_URL`).

```bash
docker compose exec redis redis-cli config get maxmemory-policy    # noeviction
docker compose exec redis redis-cli info persistence | grep -E "aof_enabled|aof_last_write_status"
docker compose exec redis redis-cli info memory | grep -E "used_memory_human|maxmemory_human"

# Event-Bus: wartend, laufend, gescheitert. Im Ruhezustand 0, gescheiterte ausgenommen.
docker compose exec redis redis-cli llen  "RedisEventBusService:events-queue:wait"
docker compose exec redis redis-cli zcard "RedisEventBusService:events-queue:prioritized"
docker compose exec redis redis-cli llen  "RedisEventBusService:events-queue:active"
docker compose exec redis redis-cli zcard "RedisEventBusService:events-queue:failed"
```

Ereignisse stehen in der Regel in `prioritized`, nicht in `wait`. Verarbeitet der Bus eines, steht im Log
`Processing order.placed (priority: 100) which has 1 subscribers`.

## Neustart und Ausfall

| Fall | Folge |
|---|---|
| Medusa startet neu | Wartende Ereignisse laufen danach. Ein abgebrochener Job wird nach rund 30 Sekunden noch einmal gestartet. |
| Redis startet neu | Die Warteschlangen sind wieder da, Medusa verbindet sich selbst. In diesen Sekunden können Anfragen scheitern. |
| Volume gelöscht (`docker compose down -v`) | Sessions und wartende Ereignisse sind weg. Geplante Jobs legt Medusa beim Start neu an. |
| Redis nicht erreichbar | Medusa startet, aber alles mit Ereignis oder Sperre schlägt fehl, auch der Checkout. |

**Notausgang:** In `docker-compose.yml` beim Dienst `medusa` die Zeile `REDIS_URL` auskommentieren und
`docker compose up -d medusa`. Der Shop läuft dann mit den In-Memory-Modulen.
