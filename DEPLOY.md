# DEPLOY — push-api (blue-green)

Correr desde la raíz del repo (`/home/adrian_synergialabs/code/push`).

```
OFI ──► :3338 api-push-proxy (nginx) ──► api-push-blue  ┐ uno activo,
                                    └─► api-push-green ┘ el otro detenido (rollback)
```

- La OFI sigue llamando a `:3338`; no cambia nada de su lado.
- `deploy/nginx/upstream/active.conf` dice qué color está activo (no va a git).
- No usar `docker compose --profile api up -d` a secas: levanta los dos colores. Usar siempre el script.

## Atajos (`make`)

| Comando | Hace |
|---------|------|
| `make release` | `git pull --ff-only` de la rama actual (o `BRANCH=…`) + deploy + status + health |
| `make deploy` | Solo deploy (p. ej. tras editar `.env`) |
| `make rollback` | Vuelve al color anterior |
| `make status` / `make ps` / `make health` | Color activo / contenedores con puertos / `/health` vía proxy |
| `make logs` / `make logs-f` | Logs del color activo (`TAIL=300` para más líneas) |
| `make logs-proxy` | Logs de nginx |
| `make env` | Variables clave del `.env` (no muestra el valor de `PUSH_API_KEY`) |
| `make test` | Tests locales |

## Deploy (sin downtime)

```bash
make release        # = git pull + deploy/deploy.sh + status + health
```

1. Construye y levanta el color inactivo.
2. Espera `healthy` (healthcheck de `/health`).
3. Cambia nginx al nuevo color con `nginx -s reload` (no corta conexiones).
4. Detiene el color viejo con hasta 130 s para que terminen los envíos en curso. Queda detenido para rollback.

Si algo falla antes del paso 3, el tráfico sigue en el color anterior.

## Rollback

```bash
deploy/deploy.sh rollback
```

Arranca el color anterior (con su imagen anterior), espera `healthy` y le devuelve el tráfico.

## Estado

```bash
deploy/deploy.sh status
curl -si http://localhost:3338/health | grep -i x-push-upstream   # contenedor que respondió
```

## Primera vez (migración desde el contenedor único `api-push`)

Hacerlo en horario de poco tráfico: hay un corte de pocos segundos, una sola vez.

```bash
git pull
# Revisar .env: CONCURRENCY=50, BODY_LIMIT=10mb (PUSH_API_KEY recién cuando la OFI mande x-api-key)
deploy/deploy.sh
```

El script levanta `api-push-blue`, espera `healthy`, detiene el `api-push` viejo (esperando envíos en curso), libera el puerto 3338 y arranca el proxy. Desde ahí todos los deploys son sin corte.

## Logs

```bash
docker logs --tail 100 -f api-push-blue     # o api-push-green, según status
docker logs --tail 100 -f api-push-proxy
```

## Cambios en `.env`

El `.env` se lee al crear el contenedor: después de editarlo, `deploy/deploy.sh` (recrea el color inactivo con el `.env` nuevo).

## Cambios en `deploy/nginx/default.conf`

```bash
docker exec api-push-proxy nginx -t && docker exec api-push-proxy nginx -s reload
```

## Si el build baja pnpm equivocada

```bash
docker builder prune -f
deploy/deploy.sh
```
