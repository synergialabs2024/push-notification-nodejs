import { GoogleAuth } from 'google-auth-library';

const SCOPES = ['https://www.googleapis.com/auth/firebase.messaging'];
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

let auth;

/**
 * Access token OAuth2 para FCM HTTP v1. El cliente se reutiliza: la librería
 * cachea el token y lo renueva antes de que expire.
 */
export async function getAccessToken() {
  auth ??= new GoogleAuth({ scopes: SCOPES });
  const client = await auth.getClient();
  const token = await client.getAccessToken();
  if (!token || !token.token) {
    throw new Error('No se pudo obtener el access token para FCM');
  }
  return token.token;
}

export function buildMessage(payload, token) {
  // La imagen va en notification, android y data (data.image la usa la app en foreground).
  const image = payload.notification?.image;
  const data = {
    ...(payload.data || {}),
    ...(image ? { image } : {}),
  };

  return {
    message: {
      token,
      notification: payload.notification,
      ...(Object.keys(data).length ? { data } : {}),
      android: {
        notification: {
          channelId: 'default_channel_id',
          sound: 'default',
          ...(image ? { image } : {}),
        },
      },
      apns: {
        payload: {
          aps: {
            sound: 'default',
            ...(image ? { 'mutable-content': 1 } : {}),
          },
        },
        ...(image ? { fcm_options: { image } } : {}),
      },
    },
  };
}

/**
 * Token que FCM nunca va a aceptar: hay que darlo de baja en el ERP.
 * INVALID_ARGUMENT solo cuenta si FCM culpa al token; si no, es un error del mensaje.
 */
export function isInvalidTokenError(status, error) {
  const fcmError = error?.error;
  const codes = (fcmError?.details || []).map((d) => d?.errorCode);
  if (codes.includes('UNREGISTERED') || codes.includes('SENDER_ID_MISMATCH')) {
    return true;
  }
  if (status === 404 && fcmError?.status === 'NOT_FOUND') return true;
  if (codes.includes('INVALID_ARGUMENT') || fcmError?.status === 'INVALID_ARGUMENT') {
    return /registration token/i.test(fcmError?.message || '');
  }
  return false;
}

function retryDelayMs(res, attempt, baseDelayMs) {
  const retryAfter = Number(res?.headers?.get('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1000, 30_000);
  }
  return baseDelayMs * 2 ** attempt + Math.floor(Math.random() * baseDelayMs);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Envía a UN token. Reintenta 429/5xx y errores de red con backoff.
 * @returns {Promise<{ok: boolean, status: number, response?: any, error?: any}>}
 */
export async function sendToOneToken(
  projectId,
  accessToken,
  payload,
  token,
  { maxRetries = 3, baseDelayMs = 500, fetchImpl = fetch } = {}
) {
  const url = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
  const body = JSON.stringify(buildMessage(payload, token));

  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      if (attempt < maxRetries) {
        await sleep(retryDelayMs(null, attempt, baseDelayMs));
        continue;
      }
      return { ok: false, status: 0, error: String(err?.message || err) };
    }

    if (res.ok) {
      return { ok: true, status: res.status, response: await readBody(res) };
    }
    if (RETRYABLE_STATUS.has(res.status) && attempt < maxRetries) {
      await res.body?.cancel().catch(() => {});
      await sleep(retryDelayMs(res, attempt, baseDelayMs));
      continue;
    }
    return { ok: false, status: res.status, error: await readBody(res) };
  }
}

async function readBody(res) {
  const isJson = res.headers.get('content-type')?.includes('application/json');
  return isJson ? res.json().catch(() => ({})) : res.text();
}

/**
 * Envía a todos los tokens (deduplicados) con un pool de `concurrency` requests.
 * @returns {Promise<{total, unique, duplicates, sent, failed, failures, invalidTokens}>}
 */
export async function sendToTokens({
  projectId,
  tokens,
  payload,
  concurrency = 50,
  accessToken,
  sendOptions,
}) {
  const unique = [...new Set(tokens)];
  const token = accessToken ?? (unique.length ? await getAccessToken() : null);

  const failures = [];
  const invalidTokens = [];
  let sent = 0;
  let idx = 0;

  async function worker() {
    while (idx < unique.length) {
      const current = unique[idx++];
      const res = await sendToOneToken(projectId, token, payload, current, sendOptions);
      if (res.ok) {
        sent += 1;
        continue;
      }
      failures.push({ token: current, status: res.status, error: res.error });
      if (isInvalidTokenError(res.status, res.error)) invalidTokens.push(current);
    }
  }

  const poolSize = Math.max(1, Math.min(concurrency, unique.length));
  await Promise.all(Array.from({ length: poolSize }, worker));

  return {
    total: tokens.length,
    unique: unique.length,
    duplicates: tokens.length - unique.length,
    sent,
    failed: failures.length,
    failures,
    invalidTokens,
  };
}
