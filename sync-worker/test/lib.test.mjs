import assert from 'node:assert/strict';
import { bearerToken, requireAuth, timingSafeEqual, validateData, json, corsHeaders } from '../src/lib.js';
import { SyncStore } from '../src/store.js';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}`);
    console.error(error);
  }
}

function memStorage() {
  const map = new Map();
  return {
    async get(key) { return map.get(key); },
    async put(key, value) { map.set(key, value); },
  };
}

function request(method, { token = 'secret', url = 'https://sync.test/v1/state', body } = {}) {
  const headers = {};
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const sample = { rows: [{ id: 'a', name: 'Код', codes: ['123 456 789'] }], settings: { iof: 'И', dr: 'Д' }, deleted: {} };

console.log('\nWorker: вспомогательные функции');

await test('timingSafeEqual сравнивает по значению', () => {
  assert.equal(timingSafeEqual('abc', 'abc'), true);
  assert.equal(timingSafeEqual('abc', 'abd'), false);
  assert.equal(timingSafeEqual('abc', 'abcd'), false);
});

await test('bearerToken разбирает заголовок', () => {
  assert.equal(bearerToken(request('GET')), 'secret');
  assert.equal(bearerToken(request('GET', { token: null })), '');
});

await test('requireAuth пропускает верный токен и отклоняет чужой', async () => {
  assert.equal(requireAuth(request('GET'), 'secret'), null);
  const bad = requireAuth(request('GET', { token: 'other' }), 'secret');
  assert.equal(bad.status, 401);
  const none = requireAuth(request('GET'), '');
  assert.equal(none.status, 500);
});

await test('validateData принимает снимок и отклоняет мусор', () => {
  assert.equal(validateData(sample), null);
  assert.equal(validateData(null), 'no_data');
  assert.equal(validateData({}), 'no_rows');
  assert.equal(validateData({ rows: 'нет' }), 'no_rows');
  assert.equal(validateData({ rows: [], settings: 5 }), 'bad_settings');
  assert.equal(validateData({ rows: [], deleted: 5 }), 'bad_deleted');
});

await test('json и corsHeaders дают корректный ответ', async () => {
  const res = json({ ok: true }, 201);
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(corsHeaders()['Access-Control-Allow-Methods'], 'GET, PUT, OPTIONS');
  assert.deepEqual(await res.json(), { ok: true });
});

console.log('\nWorker: хранилище');

await test('пустое хранилище отвечает rev: null', async () => {
  const store = new SyncStore({ storage: memStorage() });
  const res = await store.fetch(request('GET'));
  assert.deepEqual(await res.json(), { rev: null, updatedAt: null, data: null });
});

await test('PUT сохраняет и выдаёт ревизию, GET возвращает снимок', async () => {
  const store = new SyncStore({ storage: memStorage() });
  const put = await store.fetch(request('PUT', { body: { baseRev: null, updatedAt: '2026-11-21T10:00:00.000Z', data: sample } }));
  assert.equal(put.status, 200);
  const saved = await put.json();
  assert.equal(typeof saved.rev, 'string');
  const get = await store.fetch(request('GET'));
  const got = await get.json();
  assert.equal(got.rev, saved.rev);
  assert.deepEqual(got.data, sample);
  assert.equal(got.updatedAt, '2026-11-21T10:00:00.000Z');
});

await test('PUT с устаревшей ревизией отвечает 409 и отдаёт текущее', async () => {
  const store = new SyncStore({ storage: memStorage() });
  const first = await (await store.fetch(request('PUT', { body: { baseRev: null, data: sample } }))).json();
  const conflict = await store.fetch(request('PUT', { body: { baseRev: 'other', data: sample } }));
  assert.equal(conflict.status, 409);
  const body = await conflict.json();
  assert.equal(body.rev, first.rev);
  assert.deepEqual(body.data, sample);
});

await test('PUT с корректной ревизией обновляет снимок', async () => {
  const store = new SyncStore({ storage: memStorage() });
  const first = await (await store.fetch(request('PUT', { body: { baseRev: null, data: sample } }))).json();
  const next = { ...sample, rows: [...sample.rows, { id: 'b', name: 'Второй', codes: [] }] };
  const res = await store.fetch(request('PUT', { body: { baseRev: first.rev, data: next } }));
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.notEqual(saved.rev, first.rev);
  const got = await (await store.fetch(request('GET'))).json();
  assert.equal(got.data.rows.length, 2);
});

await test('PUT с некорректным телом отвечает 400', async () => {
  const store = new SyncStore({ storage: memStorage() });
  const res = await store.fetch(request('PUT', { body: { baseRev: null, data: { rows: 'нет' } } }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'no_rows');
});

console.log('\nWorker: маршрутизация');

import worker from '../src/index.js';

function makeEnv(token = 'secret') {
  const storage = memStorage();
  return {
    SYNC_TOKEN: token,
    SYNC: {
      idFromName: () => 'global',
      get: () => ({ fetch: (req) => new SyncStore({ storage }).fetch(req) }),
    },
  };
}

await test('служебный корень отвечает без авторизации', async () => {
  const res = await worker.fetch(request('GET', { url: 'https://sync.test/' }), makeEnv());
  assert.equal(res.status, 200);
  assert.equal((await res.json()).service, 'tablica-kodov-sync');
});

await test('preflight OPTIONS отдаёт CORS', async () => {
  const res = await worker.fetch(request('OPTIONS', { token: null }), makeEnv());
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(res.headers.get('Access-Control-Allow-Headers'), 'authorization, content-type');
});

await test('без токена обмен закрыт', async () => {
  const res = await worker.fetch(request('GET', { token: null }), makeEnv());
  assert.equal(res.status, 401);
});

await test('неизвестный путь — 404', async () => {
  const res = await worker.fetch(request('GET', { url: 'https://sync.test/nope' }), makeEnv());
  assert.equal(res.status, 404);
});

await test('полный цикл обмена через worker.fetch', async () => {
  const env = makeEnv();
  const empty = await (await worker.fetch(request('GET'), env)).json();
  assert.equal(empty.rev, null);

  const put = await worker.fetch(request('PUT', { body: { baseRev: null, data: sample } }), env);
  assert.equal(put.status, 200);
  const saved = await put.json();

  const got = await (await worker.fetch(request('GET'), env)).json();
  assert.equal(got.rev, saved.rev);
  assert.deepEqual(got.data.rows, sample.rows);
});

console.log(`\nИтого: ${passed} успешно, ${failed} с ошибкой`);
if (failed) process.exit(1);
