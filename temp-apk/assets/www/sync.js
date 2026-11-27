// Обмен данными между устройствами через собственный сервер (Cloudflare Worker).
// Модуль без обращений к DOM: та же логика используется в браузере, в APK и в Node-тестах.
//
// Данные хранятся одним снимком. Клиент читает облако, сливает его со своими
// записями по id (побеждает более поздняя метка updatedAt), а затем выгружает
// результат обратно — с проверкой ревизии, чтобы не затереть чужие правки.

import {
  APP_VERSION,
  DEFAULT_SETTINGS,
  SYNCED_SETTING_KEYS,
  normalizeTimestamp,
  nowISO,
  sanitizeDeleted,
  sanitizeRow,
  sanitizeSettings,
} from './core.js';

/** Наибольшее число хранимых отметок удаления. */
export const MAX_TOMBSTONES = 500;

/** Время изменения записи; отсутствие метки считается «очень давно». */
export function rowTime(row) {
  return Date.parse(row?.updatedAt || '') || 0;
}

/** Выбирает из настроек только те ключи, которые участвуют в обмене. */
export function pickSyncedSettings(settings) {
  const out = {};
  for (const key of SYNCED_SETTING_KEYS) {
    if (settings && settings[key] !== undefined) out[key] = settings[key];
  }
  return out;
}

/** Оставляет самые свежие отметки удаления, чтобы карта не росла бесконечно. */
export function pruneDeleted(deleted, limit = MAX_TOMBSTONES) {
  const entries = Object.entries(deleted || {});
  if (entries.length <= limit) return { ...(deleted || {}) };
  entries.sort((a, b) => (a[1] < b[1] ? 1 : -1));
  return Object.fromEntries(entries.slice(0, limit));
}

/** Текущий снимок приложения для отправки на сервер. */
export function buildCloud(state, now = new Date()) {
  return {
    app: 'Таблица кодов',
    version: APP_VERSION,
    updatedAt: nowISO(now),
    settings: pickSyncedSettings(state?.settings),
    rows: (state?.rows || []).map(sanitizeRow).filter(Boolean),
    deleted: pruneDeleted(sanitizeDeleted(state?.deleted)),
  };
}

/** Приводит снимок с сервера к рабочему виду. Возвращает null для мусора. */
export function sanitizeCloud(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    version: value.version,
    rows: Array.isArray(value.rows) ? value.rows.map(sanitizeRow).filter(Boolean) : [],
    deleted: sanitizeDeleted(value.deleted),
    settings: pickSyncedSettings(value.settings),
    updatedAt: normalizeTimestamp(value.updatedAt),
  };
}

function newerEnvelope(a, b) {
  return (Date.parse(b?.updatedAt || '') || 0) > (Date.parse(a?.updatedAt || '') || 0);
}

function mergeSettings(localSettings, cloudSettings, cloudNewer) {
  const localSafe = sanitizeSettings({ ...DEFAULT_SETTINGS, ...(localSettings || {}) });
  const cloudPart = pickSyncedSettings(cloudSettings);
  if (!Object.keys(cloudPart).length) return localSafe;
  const cloudSafe = sanitizeSettings({ ...localSafe, ...cloudPart });
  const base = cloudNewer ? cloudSafe : localSafe;
  const other = cloudNewer ? localSafe : cloudSafe;
  const places = [...new Set(
    [...(base.places || []), ...(other.places || [])]
      .map((place) => String(place ?? '').trim().replace(/\s+/g, ' '))
      .filter(Boolean),
  )];
  return { ...base, places: places.length ? places : [...localSafe.places] };
}

/**
 * Сливает локальные данные со снимком из облака.
 * Записи объединяются по id: при совпадении берётся запись с более поздней
 * меткой updatedAt. Удаления учитываются через карту `deleted`.
 */
export function mergeStates(local, cloud, now = new Date()) {
  const localRows = Array.isArray(local?.rows) ? local.rows : [];
  const cloudRows = Array.isArray(cloud?.rows) ? cloud.rows : [];

  const deleted = { ...sanitizeDeleted(local?.deleted) };
  for (const [id, at] of Object.entries(sanitizeDeleted(cloud?.deleted))) {
    if (!deleted[id] || at > deleted[id]) deleted[id] = at;
  }

  const byId = new Map();
  const order = [];
  for (const row of localRows) {
    if (byId.has(row.id)) continue;
    byId.set(row.id, row);
    order.push(row.id);
  }
  for (const row of cloudRows) {
    const current = byId.get(row.id);
    if (!current) {
      byId.set(row.id, row);
      order.push(row.id);
    } else if (rowTime(row) > rowTime(current)) {
      byId.set(row.id, row);
    }
  }

  const rows = order
    .map((id) => byId.get(id))
    .filter((row) => {
      const tomb = deleted[row.id];
      return !tomb || rowTime(row) > (Date.parse(tomb) || 0);
    });

  return {
    version: local?.version || APP_VERSION,
    rows,
    deleted: pruneDeleted(deleted),
    settings: mergeSettings(local?.settings, cloud?.settings, newerEnvelope(local, cloud)),
    updatedAt: nowISO(now),
  };
}

/** Приводит адрес сервера к конечной точке обмена. */
export function normalizeSyncUrl(url) {
  const raw = String(url ?? '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.pathname === '/' || parsed.pathname === '') parsed.pathname = '/v1/state';
    return parsed.toString().replace(/\/+$/, '');
  } catch (_) {
    return raw;
  }
}

/** Настроен ли обмен (есть адрес и токен). */
export function syncConfigured(config) {
  return Boolean(config && String(config.url ?? '').trim() && String(config.token ?? '').trim());
}

function authHeaders(token) {
  return { Authorization: `Bearer ${String(token ?? '')}` };
}

function networkError() {
  return 'Нет связи с сервером. Проверьте интернет и адрес.';
}

/** Читает снимок с сервера. */
export async function fetchCloud({ url, token, fetchImpl = fetch, keepalive = false }) {
  const endpoint = normalizeSyncUrl(url);
  if (!endpoint) return { ok: false, error: 'Не задан адрес сервера.' };
  try {
    const res = await fetchImpl(endpoint, {
      method: 'GET',
      headers: authHeaders(token),
      cache: 'no-store',
      keepalive,
    });
    if (res.status === 401) return { ok: false, error: 'Неверный токен доступа.' };
    if (res.status === 500) return { ok: false, error: 'На сервере не задан токен доступа.' };
    if (!res.ok) return { ok: false, error: `Сервер ответил ${res.status}.` };
    const body = await res.json();
    return {
      ok: true,
      rev: typeof body.rev === 'string' ? body.rev : null,
      updatedAt: normalizeTimestamp(body.updatedAt),
      data: sanitizeCloud(body.data),
    };
  } catch (_) {
    return { ok: false, error: networkError() };
  }
}

/** Загружает снимок на сервер. При чужой ревизии возвращает 409 и текущие данные. */
export async function putCloud({ url, token, baseRev, data, fetchImpl = fetch, keepalive = false }) {
  const endpoint = normalizeSyncUrl(url);
  if (!endpoint) return { ok: false, error: 'Не задан адрес сервера.' };
  try {
    const res = await fetchImpl(endpoint, {
      method: 'PUT',
      headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseRev: baseRev ?? null, updatedAt: data?.updatedAt, data }),
      cache: 'no-store',
      keepalive,
    });
    if (res.status === 401) return { ok: false, status: 401, error: 'Неверный токен доступа.' };
    if (res.status === 409) {
      let body = null;
      try { body = await res.json(); } catch (_) { body = null; }
      return { ok: false, status: 409, rev: body?.rev ?? null, data: sanitizeCloud(body?.data), error: 'Данные изменились на другом устройстве.' };
    }
    if (!res.ok) return { ok: false, status: res.status, error: `Сервер ответил ${res.status}.` };
    const body = await res.json();
    return { ok: true, rev: typeof body.rev === 'string' ? body.rev : null, updatedAt: normalizeTimestamp(body.updatedAt) };
  } catch (_) {
    return { ok: false, error: networkError() };
  }
}

/** Проверка подключения: только чтение. */
export async function checkConnection({ url, token, fetchImpl = fetch }) {
  const result = await fetchCloud({ url, token, fetchImpl });
  if (!result.ok) return result;
  return { ok: true, rev: result.rev, updatedAt: result.updatedAt, empty: result.rev === null };
}

/**
 * Полный цикл обмена: чтение → слияние → запись.
 * При конфликте (409) слияние повторяется с актуальными данными сервера.
 * Возвращает слитые данные, которые нужно применить локально, и новую ревизию.
 */
export async function syncWithServer({ url, token, local, fetchImpl = fetch, keepalive = false }) {
  if (!String(url ?? '').trim()) return { ok: false, error: 'Не задан адрес сервера.' };
  if (!String(token ?? '').trim()) return { ok: false, error: 'Не задан токен доступа.' };

  const first = await fetchCloud({ url, token, fetchImpl, keepalive });
  if (!first.ok) return first;

  let baseRev = first.rev;
  let merged = mergeStates(local, first.data);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const put = await putCloud({ url, token, baseRev, data: merged, fetchImpl, keepalive });
    if (put.ok) return { ok: true, data: merged, rev: put.rev, updatedAt: put.updatedAt };
    if (put.status !== 409) return { ok: false, error: put.error };
    baseRev = put.rev;
    merged = mergeStates(merged, put.data);
  }
  return { ok: false, error: 'Не удалось согласовать изменения. Повторите обмен.' };
}
