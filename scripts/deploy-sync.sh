#!/usr/bin/env bash
# Деплой Worker синхронизации «Таблицы кодов» и установка секрета SYNC_TOKEN.
#
# Два способа доступа:
#   1) API-токен: заполните .cloudflare.env (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, SYNC_TOKEN)
#   2) интерактивно: один раз выполните `npx wrangler login` (откроется браузер)
#
# Запуск:  scripts/deploy-sync.sh

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$ROOT/.cloudflare.env"
WORKER="$ROOT/sync-worker"

if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi

if [ -z "${SYNC_TOKEN:-}" ]; then
  echo "Нет SYNC_TOKEN. Задайте его в $ENV_FILE или выполните: export SYNC_TOKEN=\$(openssl rand -hex 32)" >&2
  exit 1
fi

export CLOUDFLARE_API_TOKEN="${CLOUDFLARE_API_TOKEN:-}"
export CLOUDFLARE_ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-}"

cd "$WORKER"

if [ ! -d node_modules ]; then
  echo "Устанавливаем wrangler…"
  npm install --no-audit --no-fund >/dev/null 2>&1 || true
fi

echo "Проверяем доступ к Cloudflare…"
npx --yes wrangler whoami

echo "Деплоим Worker…"
npx --yes wrangler deploy

echo "Задаём секрет SYNC_TOKEN…"
printf '%s' "$SYNC_TOKEN" | npx --yes wrangler secret put SYNC_TOKEN

echo
echo "Готово. Адрес сервера — из строки wrangler deploy выше (вида https://tablica-kodov-sync.<аккаунт>.workers.dev)."
echo "Токен для приложения — значение SYNC_TOKEN из $ENV_FILE."
