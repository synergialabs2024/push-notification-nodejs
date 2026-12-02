# API
- Create file in prod
```sh
# secrets/serviceAccountKey.json
```

- Health
```sh
http://192.168.92.33:3338/health
```


POST:
```sh
curl -X POST http://localhost:3338/send \
  -H "Content-Type: application/json" \
  -H "x-api-key: $PUSH_API_KEY" \
  -d '{
    "tokens": ["token1","token2","token3"],
    "notification": { "title": "Hola!", "body": "Mensaje de prueba" },
    "data": { "foo": "bar" }
  }'
```

RESPONSE:
```jsonc
{
  "message": "Procesado",
  "projectId": "yiga5-24enlinea",
  "concurrency": 50,
  "durationMs": 412,
  "total": 3,
  "unique": 3,
  "duplicates": 0,
  "sent": 2,
  "failed": 1,
  "invalidTokens": ["token3"],
  "failures": [
    { "token": "token3", "status": 404, "error": { "error": { "status": "NOT_FOUND", "message": "Requested entity was not found.", "details": [{ "errorCode": "UNREGISTERED" }] } } }
  ]
}
```

- `invalidTokens`: tokens que FCM no va a aceptar nunca (UNREGISTERED, SENDER_ID_MISMATCH, token inválido). Darlos de baja en el ERP.
- Errores siempre en JSON: 400 payload/JSON inválido, 401 sin `x-api-key`, 413 body > `BODY_LIMIT`, 500 error interno.
- `tokens: []` responde 200 con `total: 0`.

Deploy (blue-green, sin downtime): ver `DEPLOY.md`.
```sh
make release    # git pull + deploy + status + health
make rollback   # volver a la versión anterior
make logs-f     # logs del color activo
```

## Flujo

```
App ──login──► OFI settings/create ──► ERP mobile-app-settings (token por cliente)

ERP ──send (lotes)──► OFI send-push ──log PENDING──► push-api :3338
                                                      │
                                              api-push-proxy (nginx)
                                                      │
                                     api-push-blue | api-push-green (activo)
                                                      │
                                              FCM HTTP v1 ──► dispositivos
                                                      │
OFI ◄── {sent, failed, invalidTokens} ◄───────────────┘
 └─► marca SENT/FAILED, devuelve invalid_token_device_epr_uuids ──► ERP desactiva tokens

App ──GET notifications/my──► OFI (histórico por usuario, desde su alta)
```
