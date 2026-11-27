// Durable Object — единственное хранилище снимка.
// Один экземпляр на весь сервис, поэтому чтение-изменение-запись
// выполняется последовательно и ревизия проверяется точно.

import { json, validateData } from './lib.js';

const KEY = 'state';

export class SyncStore {
  constructor(state) {
    this.storage = state.storage;
  }

  async current() {
    const stored = await this.storage.get(KEY);
    return stored || null;
  }

  async fetch(request) {
    if (request.method === 'GET') {
      const stored = await this.current();
      return json({
        rev: stored?.rev ?? null,
        updatedAt: stored?.updatedAt ?? null,
        data: stored?.data ?? null,
      });
    }

    if (request.method !== 'PUT') {
      return json({ error: 'method_not_allowed' }, 405);
    }

    let body;
    try {
      body = await request.json();
    } catch (_) {
      return json({ error: 'bad_json' }, 400);
    }

    const problem = validateData(body?.data);
    if (problem) return json({ error: problem }, 400);

    const stored = await this.current();
    const currentRev = stored?.rev ?? null;
    const baseRev = body?.baseRev ?? null;

    if (currentRev !== baseRev) {
      return json({
        error: 'conflict',
        rev: currentRev,
        updatedAt: stored?.updatedAt ?? null,
        data: stored?.data ?? null,
      }, 409);
    }

    const rev = crypto.randomUUID();
    const updatedAt = typeof body?.updatedAt === 'string' && body.updatedAt
      ? body.updatedAt
      : new Date().toISOString();
    await this.storage.put(KEY, { rev, updatedAt, data: body.data });
    return json({ rev, updatedAt });
  }
}
