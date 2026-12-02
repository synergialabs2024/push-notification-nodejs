import { timingSafeEqual } from 'node:crypto';
import express from 'express';
import { SendSchema } from './validate.js';
import { sendToTokens as defaultSendToTokens } from './fcmClient.js';

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function createApp({
  logger,
  env = process.env,
  sendToTokens = defaultSendToTokens,
} = {}) {
  const app = express();
  const apiKey = env.PUSH_API_KEY;

  app.use(express.json({ limit: env.BODY_LIMIT || '10mb' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, uptime: process.uptime() });
  });

  /**
   * POST /send
   * body: { tokens: string[], notification: { title, body, image? }, data?: { [k]: string } }
   * headers: Content-Type: application/json, x-api-key (si PUSH_API_KEY está definida)
   */
  app.post('/send', async (req, res, next) => {
    try {
      if (apiKey && !safeEqual(req.get('x-api-key') || '', apiKey)) {
        return res.status(401).json({ error: 'No autorizado' });
      }

      const parsed = SendSchema.parse(req.body);

      // // ============ SOLO PARA PRUEBAS — COMENTAR / ELIMINAR EN PROD ============
      // Limita el envío a una allowlist fija de tokens de prueba: aunque el
      // request traiga muchos tokens (los que arma la OFI desde el ERP), solo se
      // enviará a los que estén en esta lista. Dejar comentado el bloque en prod.
      // const TEST_ALLOWED_TOKENS = [
      //   // 'REEMPLAZA_CON_TU_DEVICE_TOKEN_DE_PRUEBA',
      //   // 'otro_device_token_de_prueba',
      // ];
      // parsed.tokens = parsed.tokens.filter((t) => TEST_ALLOWED_TOKENS.includes(t));
      // // Alternativa: forzar SIEMPRE a estos tokens ignorando el request:
      // // parsed.tokens = TEST_ALLOWED_TOKENS;
      // logger.warn(
      //   { count: parsed.tokens.length },
      //   '[TEST] envío limitado a allowlist de prueba — COMENTAR EN PROD',
      // );
      // // ========================================================================

      const projectId = env.GOOGLE_PROJECT_ID || env.GCLOUD_PROJECT;
      if (!projectId) {
        return res
          .status(500)
          .json({ error: 'Falta GOOGLE_PROJECT_ID en variables de entorno' });
      }

      const concurrency = Number(env.CONCURRENCY) || 50;
      const startedAt = Date.now();

      const result = await sendToTokens({
        projectId,
        tokens: parsed.tokens,
        payload: { notification: parsed.notification, data: parsed.data },
        concurrency,
      });

      const durationMs = Date.now() - startedAt;
      logger?.info(
        {
          total: result.total,
          unique: result.unique,
          sent: result.sent,
          failed: result.failed,
          invalid: result.invalidTokens.length,
          durationMs,
        },
        'Envío procesado'
      );

      return res.status(200).json({
        message: 'Procesado',
        projectId,
        concurrency,
        durationMs,
        ...result,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'Ruta no encontrada' });
  });

  app.use((err, _req, res, _next) => {
    if (err?.issues) {
      return res.status(400).json({ error: 'Payload inválido', details: err.issues });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Payload demasiado grande', limit: err.limit });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'JSON inválido' });
    }
    logger?.error({ err }, 'Error en /send');
    return res
      .status(500)
      .json({ error: 'Error interno', details: String(err?.message || err) });
  });

  return app;
}
