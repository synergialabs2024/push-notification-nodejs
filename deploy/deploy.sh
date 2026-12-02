#!/usr/bin/env bash
# Blue-green de push-api. Uso: deploy/deploy.sh [deploy|rollback|status]
set -euo pipefail

cd "$(dirname "$0")/.."

COMPOSE=(docker compose --profile api)
UPSTREAM_DIR=deploy/nginx/upstream
UPSTREAM_FILE=$UPSTREAM_DIR/active.conf
PROXY=api-push-proxy
LEGACY=api-push
DRAIN_SECONDS=130

log() { echo "[deploy] $*"; }
die() { echo "[deploy] ERROR: $*" >&2; exit 1; }

active_color() {
  [[ -f $UPSTREAM_FILE ]] && grep -oE 'api-push-(blue|green)' "$UPSTREAM_FILE" | head -1 | sed 's/api-push-//' || echo none
}

other_color() { [[ $1 == blue ]] && echo green || echo blue; }

container_running() { [[ $(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null) == true ]]; }

wait_healthy() {
  local name=$1
  for _ in $(seq 1 60); do
    case $(docker inspect -f '{{.State.Health.Status}}' "$name" 2>/dev/null || echo missing) in
      healthy) return 0 ;;
      unhealthy) docker logs --tail 50 "$name"; die "$name quedó unhealthy" ;;
    esac
    sleep 2
  done
  docker logs --tail 50 "$name"
  die "$name no llegó a healthy en 120 s"
}

write_upstream() {
  mkdir -p "$UPSTREAM_DIR"
  printf 'upstream api_push_active {\n    server api-push-%s:3338;\n}\n' "$1" > "$UPSTREAM_FILE.tmp"
  mv "$UPSTREAM_FILE.tmp" "$UPSTREAM_FILE"
}

switch_to() {
  local color=$1 previous
  previous=$(active_color)
  write_upstream "$color"

  if container_running "$PROXY"; then
    if ! docker exec "$PROXY" nginx -t -q; then
      [[ $previous != none ]] && write_upstream "$previous"
      die "configuración de nginx inválida; se mantiene $previous"
    fi
    docker exec "$PROXY" nginx -s reload
  else
    if container_running "$LEGACY"; then
      log "Migración: deteniendo contenedor viejo '$LEGACY' (libera el puerto 3338, corte de segundos)"
      docker stop -t "$DRAIN_SECONDS" "$LEGACY" >/dev/null
      docker rm "$LEGACY" >/dev/null
    fi
    "${COMPOSE[@]}" up -d "$PROXY"
  fi

  local expected upstream=""
  expected=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "api-push-$color")
  for _ in $(seq 1 15); do
    upstream=$(curl -fsS -D - -o /dev/null http://127.0.0.1:3338/health 2>/dev/null | grep -i '^x-push-upstream' | tr -d '\r' || true)
    [[ $upstream == *"$expected:"* ]] && break
    sleep 1
  done
  [[ -n $upstream ]] || die "el proxy no responde en :3338"
  [[ $upstream == *"$expected:"* ]] || die "el proxy sigue respondiendo desde otro contenedor ($upstream, esperado $expected)"
  log "Tráfico ahora en $color ($upstream)"
}

cmd_deploy() {
  local current target
  current=$(active_color)
  target=$([[ $current == none ]] && echo blue || other_color "$current")
  log "Activo: $current → desplegando $target"

  "${COMPOSE[@]}" build "api-push-$target"
  "${COMPOSE[@]}" up -d --no-deps --force-recreate "api-push-$target"
  wait_healthy "api-push-$target"

  switch_to "$target"

  if [[ $current != none ]] && container_running "api-push-$current"; then
    log "Drenando api-push-$current (hasta ${DRAIN_SECONDS}s para envíos en curso)"
    docker stop -t "$DRAIN_SECONDS" "api-push-$current" >/dev/null
    log "api-push-$current detenido (queda para rollback)"
  fi
  log "Deploy OK: activo $target"
}

cmd_rollback() {
  local current previous
  current=$(active_color)
  [[ $current == none ]] && die "no hay deploy activo"
  previous=$(other_color "$current")
  docker inspect "api-push-$previous" >/dev/null 2>&1 || die "no existe api-push-$previous para volver"

  log "Rollback: $current → $previous"
  docker start "api-push-$previous" >/dev/null
  wait_healthy "api-push-$previous"
  switch_to "$previous"
  docker stop -t "$DRAIN_SECONDS" "api-push-$current" >/dev/null
  log "Rollback OK: activo $previous"
}

cmd_status() {
  echo "Activo: $(active_color)"
  docker ps -a --filter name=api-push --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}'
}

case ${1:-deploy} in
  deploy) cmd_deploy ;;
  rollback) cmd_rollback ;;
  status) cmd_status ;;
  *) die "uso: $0 [deploy|rollback|status]" ;;
esac
