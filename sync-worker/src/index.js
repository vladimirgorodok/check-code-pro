// Точка входа Worker синхронизации «Таблицы кодов».
//
//   GET  /v1/state  — прочитать снимок   (Authorization: Bearer <токен>)
//   PUT  /v1/state  — записать снимок    { baseRev, updatedAt, data }
//   GET  /          — служебная проверка живости (без данных)
//
// Секрет SYNC_TOKEN задаётся командой `wrangler secret put SYNC_TOKEN`.

import { corsHeaders, json, requireAuth } from './lib.js';

export { SyncStore } from './store.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname === '/' || url.pathname === '/health') {
      return json({ ok: true, service: 'tablica-kodov-sync', version: 1 });
    }

    if (url.pathname !== '/v1/state') {
      return json({ error: 'not_found' }, 404);
    }

    const denied = requireAuth(request, env.SYNC_TOKEN);
    if (denied) return denied;

    if (request.method !== 'GET' && request.method !== 'PUT') {
      return json({ error: 'method_not_allowed' }, 405);
    }

    const id = env.SYNC.idFromName('global');
    return env.SYNC.get(id).fetch(request);
  },
};
