# Worker синхронизации «Таблицы кодов»

Небольшой Cloudflare Worker, который хранит один снимок данных (записи + настройки)
и отдаёт его по токену. Приложение читает снимок, сливает со своими записями по `id`
и выгружает результат обратно.

## API

| Метод | Путь        | Тело                          | Ответ |
|-------|-------------|-------------------------------|-------|
| GET   | `/v1/state` | —                             | `{ rev, updatedAt, data }` |
| PUT   | `/v1/state` | `{ baseRev, updatedAt, data }`| `{ rev, updatedAt }` или `409` с текущими данными |
| GET   | `/`         | —                             | `{ ok: true, service }` (проверка живости) |

Авторизация: заголовок `Authorization: Bearer <SYNC_TOKEN>`.

`data` — снимок вида `{ version, rows: [...], settings: {...}, deleted: {...} }`.
Ревизия `rev` меняется при каждой записи; клиент передаёт её как `baseRev`, чтобы
не затереть правки с другого устройства.

## Хранилище

Один Durable Object (`SyncStore`) с SQLite-хранилищем. Ревизия проверяется
последовательно, поэтому конкурентные записи не теряются.

## Деплой

```bash
cd sync-worker
npm install
npx wrangler login          # один раз, откроется браузер
npx wrangler secret put SYNC_TOKEN   # вставить длинную строку
npx wrangler deploy
```

Автоматически, из корня проекта:

```bash
scripts/deploy-sync.sh
```

Скрипт берёт `SYNC_TOKEN` и, при наличии, `CLOUDFLARE_API_TOKEN` /
`CLOUDFLARE_ACCOUNT_ID` из `.cloudflare.env`.

## Локальная проверка

```bash
cd sync-worker
npm test                     # тесты логики и маршрутизации
echo 'SYNC_TOKEN="dev-secret"' > .dev.vars
npx wrangler dev             # поднимает сервер на http://localhost:8787
```

Проверка обмена:

```bash
curl -s http://localhost:8787/v1/state -H 'Authorization: Bearer dev-secret'
curl -s -X PUT http://localhost:8787/v1/state \
  -H 'Authorization: Bearer dev-secret' -H 'Content-Type: application/json' \
  -d '{"baseRev":null,"data":{"rows":[],"settings":{},"deleted":{}}}'
```
