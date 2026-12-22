#!/usr/bin/env bash
# Bringt den Stand von main live. Gebaut hat das Image GitHub (CI-Job
# «Docker-Image»); hier wird nur geladen und umgeschaltet.
#
#   sudo scripts/deploy.sh backend
#   sudo scripts/deploy.sh shop
#
# Bricht ab, bevor sich etwas ändert, wenn die CI nicht grün ist oder die
# Datenbank eine Migration brauchen könnte. Startet der neue Stand nicht,
# läuft danach wieder der alte.
set -euo pipefail

STACK="$(cd "$(dirname "$0")/.." && pwd)"
case "${1:-}" in
  backend) REPO=jibbit-backend; DIR="$STACK"; SERVICE=medusa; URL=http://127.0.0.1:${MEDUSA_HOST_PORT:-9000}/health ;;
  shop) REPO=jibbit-frontend; DIR="${STOREFRONT_DIR:-$STACK/../jibbit-frontend}"; SERVICE=storefront; URL= ;;
  *) echo "Aufruf: sudo $0 backend|shop [--migration-erledigt]" >&2; exit 2 ;;
esac
CONTAINER="jibbit-$SERVICE"
git_() { git -c safe.directory='*' -C "$DIR" "$@"; }
abbruch() { echo "ABBRUCH: $*" >&2; exit 1; }

git_ fetch -q origin main
SHA="$(git_ rev-parse origin/main)"
echo "== $REPO ${SHA:0:7}"

echo "-- CI"
curl -fsS "https://api.github.com/repos/nebjor/$REPO/commits/$SHA/check-runs?per_page=100" | python3 -c '
import json, sys
runs = json.load(sys.stdin)["check_runs"]
rot = [r["name"] + ": " + str(r["conclusion"] or r["status"]) for r in runs if r["conclusion"] != "success"]
print("\n".join(rot) if runs else "keine Prüfungen gefunden")
sys.exit(bool(rot) or not runs)' || abbruch "CI ist nicht grün."

if [ "$1" = backend ] && [ "${2:-}" != --migration-erledigt ]; then
  # Neue Medusa-Version, eigene Modelle oder Links: die Datenbank braucht zuerst
  # `medusa db:migrate`. Das entscheidet ein Mensch, nicht dieses Skript.
  # Verglichen wird mit dem Stand, der gerade läuft (HEAD = letzter Deploy).
  geaendert="$(git_ diff --name-only HEAD origin/main -- backend/package.json backend/src/modules backend/src/links)"
  [ -z "$geaendert" ] || abbruch "Migration prüfen, dann mit --migration-erledigt wiederholen: $geaendert"
fi

IMAGE="ghcr.io/nebjor/$REPO:$SHA"
LOKAL="medusa-ecom-$SERVICE"
echo "-- Image laden"
docker pull -q "$IMAGE"

ZEIT="$(date -u +%Y%m%d-%H%M%S)"
cd "$STACK"
if [ "$1" = backend ]; then
  echo "-- Backup"
  ZIEL="$STACK/../backups/vor-deploy-$ZEIT.dump"
  (umask 077; docker compose exec -T postgres pg_dump -U medusa -d medusa -Fc > "$ZIEL")
  docker compose exec -T postgres pg_restore -l < "$ZIEL" > /dev/null || abbruch "Backup ist nicht lesbar."
fi

ALTE="$(docker images --format '{{.Repository}}:{{.Tag}}' "$LOKAL" | grep ':vor-deploy-' || true)"
docker tag "$LOKAL:latest" "$LOKAL:vor-deploy-$ZEIT"

gesund() {
  for _ in $(seq 1 60); do
    if [ -n "$URL" ]; then curl -fsS -m 5 -o /dev/null "$URL" 2>/dev/null && return 0
    else [ "$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER")" = healthy ] && return 0; fi
    sleep 2
  done
  return 1
}
starten() { docker compose up -d --no-deps --no-build "$SERVICE" && gesund; }

echo "-- Umschalten"
ALT="$(git_ rev-parse HEAD)"
git_ merge -q --ff-only origin/main
docker tag "$IMAGE" "$LOKAL:latest"
if ! starten; then
  docker logs --tail 40 "$CONTAINER" >&2 || true
  docker tag "$LOKAL:vor-deploy-$ZEIT" "$LOKAL:latest"
  git_ reset -q --keep "$ALT"
  starten || abbruch "Neuer Stand startet nicht, und der alte auch nicht mehr."
  abbruch "Neuer Stand startet nicht. Der alte läuft wieder."
fi

# Nur der letzte Stand bleibt als Rückweg liegen, die Platte ist klein.
[ -z "$ALTE" ] || docker image rm $ALTE > /dev/null
docker image rm "$IMAGE" > /dev/null
echo "== live: ${SHA:0:7}   Rückweg: $LOKAL:vor-deploy-$ZEIT"
