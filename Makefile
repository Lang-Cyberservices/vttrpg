SHELL := /bin/bash
.DEFAULT_GOAL := help

# Carrega .env (se existir) para os comandos do make
-include .env
export

COMPOSE := docker compose
DB_ROOT_PASSWORD := 123root4
NPM := npm

.PHONY: help
help: ## Lista os comandos disponíveis
	@awk 'BEGIN {FS = ":.*?## "; printf "\nUso: make \033[36m<alvo>\033[0m\n"} \
		/^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5) } \
		/^[a-zA-Z0-9_-]+:.*?## / { printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

##@ Infraestrutura (Docker, só dev)

.PHONY: up
up: .env ## Sobe MariaDB, Redis, MinIO e Mailpit
	$(COMPOSE) up -d --wait mariadb redis minio mailpit
	$(COMPOSE) up minio-init

.PHONY: down
down: ## Para e remove os containers (mantém os volumes)
	$(COMPOSE) down

.PHONY: db-up
db-up: .env ## Sobe só o MariaDB e espera ficar saudável
	$(COMPOSE) up -d --wait mariadb

.PHONY: test-infra
test-infra: .env ## Sobe o que os testes de integração usam (MariaDB, Redis, MinIO)
	$(COMPOSE) up -d --wait mariadb redis minio

.PHONY: db-shell
db-shell: ## Abre o cliente mariadb como root no banco vttrpg
	$(COMPOSE) exec mariadb mariadb -uroot -p$(DB_ROOT_PASSWORD) vttrpg

.PHONY: backup
backup: ## Backup do ambiente de dev (banco + assets do MinIO) em backups/<data>/
	@set -euo pipefail; dir="backups/$$(date +%Y%m%d-%H%M%S)"; mkdir -p "$$dir/assets"; \
	$(COMPOSE) exec -T mariadb mariadb-dump -uroot -p$(DB_ROOT_PASSWORD) --single-transaction --routines --triggers vttrpg > "$$dir/db.sql"; \
	$(COMPOSE) run --rm -T -v "$$PWD/$$dir/assets:/backup" --entrypoint sh minio-init -c \
		'mc alias set local http://minio:9000 vttrpg vttrpg-dev-secret >/dev/null && mc mirror --quiet local/vttrpg-assets /backup'; \
	echo "Backup em $$dir"

.PHONY: restore
restore: ## Restaura um backup de dev (ex.: make restore dir=backups/20261221-120000); substitui o banco atual
	@test -n "$(dir)" -a -f "$(dir)/db.sql" || { echo "Use: make restore dir=backups/<data>"; exit 1; }
	@read -p "Isto substitui o banco 'vttrpg' e os assets de dev. Digite 'sim' para continuar: " ans; \
		[ "$$ans" = "sim" ] || { echo "Cancelado."; exit 1; }
	$(COMPOSE) exec -T mariadb mariadb -uroot -p$(DB_ROOT_PASSWORD) -e 'DROP DATABASE IF EXISTS vttrpg; CREATE DATABASE vttrpg'
	$(COMPOSE) exec -T mariadb mariadb -uroot -p$(DB_ROOT_PASSWORD) vttrpg < "$(dir)/db.sql"
	$(COMPOSE) run --rm -T -v "$$PWD/$(dir)/assets:/backup:ro" --entrypoint sh minio-init -c \
		'mc alias set local http://minio:9000 vttrpg vttrpg-dev-secret >/dev/null && mc mirror --quiet --overwrite /backup local/vttrpg-assets'
	$(MAKE) migrate

.PHONY: db-reset
db-reset: ## APAGA o volume do MariaDB e recria do zero (pede confirmação)
	@read -p "Isso apaga TODOS os dados do MariaDB de dev. Digite 'sim' para continuar: " ans; \
	if [ "$$ans" != "sim" ]; then echo "Cancelado."; exit 1; fi
	$(COMPOSE) rm -sf mariadb
	docker volume rm -f vttrpg_mariadb-data
	$(COMPOSE) up -d --wait mariadb
	$(MAKE) migrate

.PHONY: logs
logs: ## Segue os logs dos containers (ex.: make logs s=mariadb)
	$(COMPOSE) logs -f $(s)

.PHONY: ps
ps: ## Mostra o estado dos containers
	$(COMPOSE) ps -a

##@ Desenvolvimento

.env:
	cp .env.example .env

.PHONY: install
install: .env ## Instala as dependências (npm workspaces)
	$(NPM) install

.PHONY: dev
dev: up ## Sobe a infra e roda servidor + web em modo watch
	$(NPM) run dev

.PHONY: build
build: ## Compila todos os pacotes e apps
	$(NPM) run build

##@ Qualidade

.PHONY: test
test: test-infra ## Roda todos os testes (unitários + integração)
	$(NPM) test

.PHONY: test-unit
test-unit: ## Roda só os testes unitários (não precisa de Docker)
	$(NPM) run test:unit

.PHONY: test-integration
test-integration: test-infra ## Roda os testes de integração (MariaDB vttrpg_test + Redis)
	$(NPM) run test:integration

.PHONY: test-e2e
test-e2e: ## Testes end-to-end (Playwright, a partir do M1)
	@echo "Ainda não há testes e2e: entram no M1 com Playwright."

.PHONY: lint
lint: ## Roda o ESLint
	$(NPM) run lint

.PHONY: typecheck
typecheck: ## Checa tipos em todos os workspaces
	$(NPM) run typecheck

.PHONY: format
format: ## Formata o código com Prettier
	$(NPM) run format

.PHONY: check
check: lint typecheck test ## lint + typecheck + test (o que o CI deve rodar)

##@ Banco de dados

.PHONY: migrate
migrate: db-up ## Aplica as migrações pendentes no banco de dev
	$(NPM) run db:migrate -w @vttrpg/server

.PHONY: migrate-generate
migrate-generate: ## Gera uma migração a partir do schema (ex.: make migrate-generate name=add_actors)
	$(NPM) run db:generate -w @vttrpg/server -- $(if $(name),--name $(name),)

.PHONY: seed
seed: migrate ## Popula o banco de dev com dados de exemplo
	$(NPM) run db:seed -w @vttrpg/server

.PHONY: catalog
catalog: ## Monta o catálogo de desenvolvimento em catalog/dist/ (pacotes de exemplo)
	./catalog/build-dev.sh

.PHONY: admin
admin: ## Torna uma conta administradora da instância (ex.: make admin email=voce@exemplo.com)
	@test -n "$(email)" || (echo "Informe email=..." && exit 2)
	$(NPM) run admin -w @vttrpg/server -- $(email)

##@ Limpeza

.PHONY: clean
clean: ## Remove node_modules, dist e coverage (não mexe no Docker)
	rm -rf node_modules apps/*/node_modules packages/*/node_modules \
		apps/*/dist packages/*/dist coverage
