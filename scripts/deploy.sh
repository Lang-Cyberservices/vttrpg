#!/usr/bin/env bash
# Deploy no servidor: atualiza o checkout, compila, migra o banco e reinicia o serviço.
# Chamado pelo GitHub Actions (.github/workflows/ci.yml) via SSH, mas pode ser rodado à mão:
#   ./scripts/deploy.sh [commit]
#
# Variáveis opcionais:
#   ENV_FILE     arquivo com as variáveis do servidor (padrão: .env na raiz do repositório)
#   NODE_DIR     pasta com node e npm, posta no PATH (padrão: /opt/node24/bin, se existir)
#   SERVICE      serviço systemd reiniciado com `sudo -n systemctl restart` (padrão: mesa-rpg)
#   RESTART_CMD  substitui o restart pelo systemd
#   HEALTH_URL   /health da API conferido depois do restart (padrão: https://rpg.lang.dev.br/api/health)
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$PWD
TARGET=${1:-origin/main}
ENV_FILE=${ENV_FILE:-$ROOT/.env}
NODE_DIR=${NODE_DIR:-/opt/node24/bin}
SERVICE=${SERVICE:-mesa-rpg}
HEALTH_URL=${HEALTH_URL:-https://rpg.lang.dev.br/api/health}

log() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

# Shells SSH não interativos não leem o perfil: põe no PATH o mesmo Node do serviço
# (ExecStart do systemd) ou, sem ele, a versão do .nvmrc pelo nvm.
if [ -x "$NODE_DIR/node" ]; then
  export PATH="$NODE_DIR:$PATH"
elif [ -s "$HOME/.nvm/nvm.sh" ]; then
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
npm run build -w @vttrpg/server
# O nginx serve apps/web/dist: o front compila ao lado e só entra no lugar depois que a API
# subir. Os assets da versão anterior vão junto por 30 dias (abas abertas ainda pedem chunks
# dela); os nomes têm hash, então um arquivo igual nas duas versões é o mesmo conteúdo.
WEB=apps/web
rm -rf "$WEB/dist.new" "$WEB/dist.next"
npm run build -w @vttrpg/web -- --outDir dist.new --emptyOutDir
mkdir -p "$WEB/dist.next/assets"
if [ -d "$WEB/dist/assets" ]; then
  cp -a "$WEB/dist/assets/." "$WEB/dist.next/assets/"
  find "$WEB/dist.next/assets" -type f -mtime +30 -delete
fi
cp -a "$WEB/dist.new/." "$WEB/dist.next/"
rm -rf "$WEB/dist.new"

log "Aplicando migrações"
node --env-file-if-exists="$ENV_FILE" apps/server/dist/db/migrate.js

log "Reiniciando o servidor"
restarted_at=$(date +%s)
if [ -n "${RESTART_CMD:-}" ]; then
  bash -c "$RESTART_CMD"
else
  # -n: sem senha. Exige a regra do sudoers descrita no README; sem ela, falha na hora.
  sudo -n systemctl restart "$SERVICE"
fi

# Pelo nginx, como o navegador chega. Só vale a resposta da API reiniciada agora: JSON do
# /health com status ok e uptime menor que o tempo desde o restart (outro serviço ou o
# processo antigo não passam).
log "Conferindo $HEALTH_URL"
fresh_api() {
  curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null | node -e '
    let s = "";
    process.stdin.on("data", (c) => (s += c)).on("end", () => {
      try {
        const h = JSON.parse(s);
        process.exit(h.status === "ok" && h.uptimeSeconds <= Number(process.argv[1]) ? 0 : 1);
      } catch {
        process.exit(1);
      }
    });' "$(($(date +%s) - restarted_at + 2))"
}
up=
for _ in $(seq 1 30); do
  if fresh_api; then
    up=1
    break
  fi
  sleep 2
done
if [ -z "$up" ]; then
  echo "A API reiniciada não respondeu em $HEALTH_URL." >&2
  curl -sS --max-time 3 "$HEALTH_URL" >&2 || true
  exit 1
fi
echo "API no ar."

log "Publicando o front"
rm -rf "$WEB/dist.old"
if [ -d "$WEB/dist" ]; then mv "$WEB/dist" "$WEB/dist.old"; fi
mv "$WEB/dist.next" "$WEB/dist"
rm -rf "$WEB/dist.old"
echo "Deploy concluído."
