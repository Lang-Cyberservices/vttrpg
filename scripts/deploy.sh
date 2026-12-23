#!/usr/bin/env bash
# Deploy no servidor: atualiza o checkout, compila, migra o banco e reinicia o serviço.
# Chamado pelo GitHub Actions (.github/workflows/ci.yml) via SSH, mas pode ser rodado à mão:
#   ./scripts/deploy.sh [commit]
#
# Variáveis opcionais:
#   ENV_FILE     arquivo com as variáveis do servidor (padrão: .env na raiz do repositório)
#   RESTART_CMD  comando que reinicia o servidor; sem ele, tenta pm2 e depois systemd ("vttrpg")
#   HEALTH_URL   conferido depois do restart (padrão: http://127.0.0.1:$PORT/health)
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$PWD
TARGET=${1:-origin/main}
ENV_FILE=${ENV_FILE:-$ROOT/.env}

log() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

# Shells SSH não interativos não carregam o nvm: ativa a versão do .nvmrc se houver nvm.
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh"
  nvm use >/dev/null
fi
echo "node $(node --version), npm $(npm --version)"

log "Atualizando o código para $TARGET"
git fetch --quiet origin main
# Só avança (fast-forward): se o servidor tiver mudanças locais ou divergir, falha sem apagar nada.
git merge --ff-only "$TARGET"
git log -1 --format='%h %s'

log "Instalando dependências"
npm ci --no-audit --no-fund

log "Compilando"
npm run build

log "Aplicando migrações"
node --env-file-if-exists="$ENV_FILE" apps/server/dist/db/migrate.js

log "Reiniciando o servidor"
if [ -n "${RESTART_CMD:-}" ]; then
  bash -c "$RESTART_CMD"
elif command -v pm2 >/dev/null && pm2 describe vttrpg >/dev/null 2>&1; then
  pm2 reload vttrpg --update-env
elif systemctl --user cat vttrpg.service >/dev/null 2>&1; then
  systemctl --user restart vttrpg
elif systemctl cat vttrpg.service >/dev/null 2>&1; then
  sudo -n systemctl restart vttrpg
else
  echo "Não sei reiniciar o servidor: defina RESTART_CMD, ou crie o processo pm2/serviço systemd 'vttrpg'." >&2
  exit 1
fi

if [ -z "${HEALTH_URL:-}" ]; then
  port=$(sed -n 's/^PORT=//p' "$ENV_FILE" 2>/dev/null | tail -n1 | tr -d '"'"'"' ')
  HEALTH_URL="http://127.0.0.1:${port:-3000}/health"
fi
log "Conferindo $HEALTH_URL"
for _ in $(seq 1 30); do
  if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then
    echo "Servidor no ar."
    exit 0
  fi
  sleep 2
done
echo "O servidor não respondeu em $HEALTH_URL depois do restart." >&2
curl -sS --max-time 3 "$HEALTH_URL" >&2 || true
exit 1
