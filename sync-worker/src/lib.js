// Общие вспомогательные функции Worker: ответы, CORS и проверка токена.
// Чистые функции без обращений к Durable Object — удобно тестировать в Node.

export function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Max-Age': '86400',
  };
}

export function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...corsHeaders() },
  });
}

/** Сравнение строк без утечки по времени. */
export function timingSafeEqual(a, b) {
  const left = String(a ?? '');
  const right = String(b ?? '');
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

/** Извлекает токен из заголовка Authorization: Bearer <token>. */
export function bearerToken(request) {
  const header = request.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : '';
}

/**
 * Проверяет токен. Возвращает null, если доступ разрешён,
 * иначе — готовый ответ с ошибкой.
 */
export function requireAuth(request, expected) {
  if (!expected) return json({ error: 'server_not_configured' }, 500);
  if (!timingSafeEqual(bearerToken(request), expected)) return json({ error: 'unauthorized' }, 401);
  return null;
}

const MAX_BYTES = 1024 * 1024; // 1 МБ — с большим запасом для таблицы кодов
const MAX_ROWS = 20000;

/** Проверяет форму снимка. Возвращает код ошибки или null. */
export function validateData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'no_data';
  if (!Array.isArray(data.rows)) return 'no_rows';
  if (data.rows.length > MAX_ROWS) return 'too_many_rows';
  if (data.settings !== undefined && (typeof data.settings !== 'object' || Array.isArray(data.settings))) {
    return 'bad_settings';
  }
  if (data.deleted !== undefined && (typeof data.deleted !== 'object' || Array.isArray(data.deleted))) {
    return 'bad_deleted';
  }
  try {
    if (JSON.stringify(data).length > MAX_BYTES) return 'too_large';
  } catch (_) {
    return 'unserializable';
  }
  return null;
}
