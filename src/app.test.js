import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app.js';

const body = { tokens: ['t1'], notification: { title: 'Hola', body: 'Cuerpo' } };
const okResult = { total: 1, unique: 1, duplicates: 0, sent: 1, failed: 0, failures: [], invalidTokens: [] };

async function withServer(options, fn) {
  const app = createApp({ env: { GOOGLE_PROJECT_ID: 'proj' }, sendToTokens: async () => okResult, ...options });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    server.close();
  }
}

const post = (base, payload, headers = {}) =>
  fetch(`${base}/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });

test('POST /send devuelve 200 con el resumen', async () => {
  await withServer({}, async (base) => {
    const res = await post(base, body);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.sent, 1);
    assert.deepEqual(json.invalidTokens, []);
    assert.equal(json.projectId, 'proj');
  });
});

test('PUSH_API_KEY definida exige x-api-key', async () => {
  const env = { GOOGLE_PROJECT_ID: 'proj', PUSH_API_KEY: 'secreto' };
  await withServer({ env }, async (base) => {
    assert.equal((await post(base, body)).status, 401);
    assert.equal((await post(base, body, { 'x-api-key': 'otro' })).status, 401);
    assert.equal((await post(base, body, { 'x-api-key': 'secreto' })).status, 200);
  });
});

test('JSON malformado responde 400 en JSON', async () => {
  await withServer({}, async (base) => {
    const res = await post(base, '{"tokens": [');
    assert.equal(res.status, 400);
    assert.match(res.headers.get('content-type'), /application\/json/);
    assert.equal((await res.json()).error, 'JSON inválido');
  });
});

test('body mayor al límite responde 413 en JSON', async () => {
  const env = { GOOGLE_PROJECT_ID: 'proj', BODY_LIMIT: '1kb' };
  await withServer({ env }, async (base) => {
    const res = await post(base, { ...body, tokens: Array.from({ length: 200 }, (_, i) => `token-${i}`) });
    assert.equal(res.status, 413);
    assert.match(res.headers.get('content-type'), /application\/json/);
  });
});

test('payload inválido responde 400 con detalles', async () => {
  await withServer({}, async (base) => {
    const res = await post(base, { tokens: ['t1'], notification: { title: '' } });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'Payload inválido');
  });
});

test('sin GOOGLE_PROJECT_ID responde 500', async () => {
  await withServer({ env: {} }, async (base) => {
    assert.equal((await post(base, body)).status, 500);
  });
});

test('error inesperado del envío responde 500 en JSON', async () => {
  const sendToTokens = async () => {
    throw new Error('boom');
  };
  await withServer({ sendToTokens }, async (base) => {
    const res = await post(base, body);
    assert.equal(res.status, 500);
    assert.equal((await res.json()).details, 'boom');
  });
});
