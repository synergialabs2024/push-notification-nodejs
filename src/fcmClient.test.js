import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMessage, isInvalidTokenError, sendToOneToken, sendToTokens } from './fcmClient.js';

const payload = { notification: { title: 'Hola', body: 'Cuerpo' } };
const fast = { baseDelayMs: 1 };

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const fcmError = (status, httpStatus, errorCode, message = '') => ({
  error: {
    code: httpStatus,
    status,
    message,
    details: errorCode ? [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }] : [],
  },
});

test('buildMessage manda la imagen por notification, android, apns y data', () => {
  const msg = buildMessage(
    { notification: { ...payload.notification, image: 'https://x.com/a.png' }, data: { a: '1' } },
    'tok'
  ).message;
  assert.equal(msg.notification.image, 'https://x.com/a.png');
  assert.equal(msg.android.notification.image, 'https://x.com/a.png');
  assert.equal(msg.apns.fcm_options.image, 'https://x.com/a.png');
  assert.equal(msg.apns.payload.aps['mutable-content'], 1);
  assert.deepEqual(msg.data, { a: '1', image: 'https://x.com/a.png' });
});

test('buildMessage sin imagen ni data no agrega campos vacíos', () => {
  const msg = buildMessage(payload, 'tok').message;
  assert.equal(msg.data, undefined);
  assert.equal(msg.apns.fcm_options, undefined);
  assert.equal(msg.apns.payload.aps['mutable-content'], undefined);
});

test('isInvalidTokenError distingue token muerto de error del mensaje', () => {
  assert.equal(isInvalidTokenError(404, fcmError('NOT_FOUND', 404, 'UNREGISTERED')), true);
  assert.equal(isInvalidTokenError(403, fcmError('PERMISSION_DENIED', 403, 'SENDER_ID_MISMATCH')), true);
  assert.equal(
    isInvalidTokenError(
      400,
      fcmError('INVALID_ARGUMENT', 400, 'INVALID_ARGUMENT', 'The registration token is not a valid FCM registration token')
    ),
    true
  );
  assert.equal(
    isInvalidTokenError(400, fcmError('INVALID_ARGUMENT', 400, 'INVALID_ARGUMENT', 'Invalid value at message.notification.image')),
    false
  );
  assert.equal(isInvalidTokenError(503, fcmError('UNAVAILABLE', 503, 'UNAVAILABLE')), false);
  assert.equal(isInvalidTokenError(0, 'fetch failed'), false);
});

test('sendToOneToken reintenta 503 y luego tiene éxito', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return calls < 3 ? jsonResponse(503, fcmError('UNAVAILABLE', 503)) : jsonResponse(200, { name: 'ok' });
  };
  const res = await sendToOneToken('p', 'at', payload, 'tok', { ...fast, fetchImpl });
  assert.equal(res.ok, true);
  assert.equal(calls, 3);
});

test('sendToOneToken no reintenta UNREGISTERED', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(404, fcmError('NOT_FOUND', 404, 'UNREGISTERED'));
  };
  const res = await sendToOneToken('p', 'at', payload, 'tok', { ...fast, fetchImpl });
  assert.equal(res.ok, false);
  assert.equal(res.status, 404);
  assert.equal(calls, 1);
});

test('sendToOneToken agota reintentos ante error de red y devuelve status 0', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    throw new TypeError('fetch failed');
  };
  const res = await sendToOneToken('p', 'at', payload, 'tok', { ...fast, maxRetries: 2, fetchImpl });
  assert.equal(res.ok, false);
  assert.equal(res.status, 0);
  assert.equal(calls, 3);
});

test('sendToTokens deduplica, agrega fallos y separa tokens inválidos', async () => {
  const seen = [];
  const fetchImpl = async (_url, init) => {
    const { token } = JSON.parse(init.body).message;
    seen.push(token);
    if (token === 'dead') return jsonResponse(404, fcmError('NOT_FOUND', 404, 'UNREGISTERED'));
    if (token === 'quota') return jsonResponse(429, fcmError('RESOURCE_EXHAUSTED', 429, 'QUOTA_EXCEEDED'));
    return jsonResponse(200, { name: 'ok' });
  };
  const result = await sendToTokens({
    projectId: 'p',
    tokens: ['a', 'b', 'a', 'dead', 'quota'],
    payload,
    concurrency: 2,
    accessToken: 'at',
    sendOptions: { ...fast, maxRetries: 1, fetchImpl },
  });
  assert.equal(result.total, 5);
  assert.equal(result.unique, 4);
  assert.equal(result.duplicates, 1);
  assert.equal(result.sent, 2);
  assert.equal(result.failed, 2);
  assert.deepEqual(result.invalidTokens, ['dead']);
  assert.equal(seen.filter((t) => t === 'a').length, 1);
  assert.equal(seen.filter((t) => t === 'quota').length, 2);
});

test('sendToTokens respeta el límite de concurrencia', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchImpl = async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight -= 1;
    return jsonResponse(200, { name: 'ok' });
  };
  const tokens = Array.from({ length: 40 }, (_, i) => `t${i}`);
  const result = await sendToTokens({
    projectId: 'p',
    tokens,
    payload,
    concurrency: 7,
    accessToken: 'at',
    sendOptions: { fetchImpl },
  });
  assert.equal(result.sent, 40);
  assert.equal(maxInFlight, 7);
});

test('sendToTokens con lista vacía no pide access token', async () => {
  const result = await sendToTokens({ projectId: 'p', tokens: [], payload });
  assert.equal(result.total, 0);
  assert.equal(result.sent, 0);
  assert.deepEqual(result.invalidTokens, []);
});
