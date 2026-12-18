# VTT RPG

Mesa virtual de RPG (VTT) **modular**, **independente de sistema** e **auto-hospedável**, inspirada no Foundry VTT. Os planos são jogar com os amigos primeiro e depois oferecer a mais gente, tanto para hospedar por conta própria quanto num serviço central.

- Spec original: [`spec/vttRpg.pdf`](spec/vttRpg.pdf), com revisões propostas em [`docs/spec-review.md`](docs/spec-review.md)
- Por que não é um fork do PlanarAlly: [`docs/adr/0001-base-do-projeto.md`](docs/adr/0001-base-do-projeto.md)
- Arquitetura: [`docs/architecture.md`](docs/architecture.md)
- Roteiro (M0–M8): [`docs/roadmap.md`](docs/roadmap.md)

## Requisitos

- Node.js 24 (`.nvmrc`)
- Docker com Compose v2 (só para dev)
- GNU Make

## Começando

```bash
make install      # npm install + cria .env a partir de .env.example
make up           # sobe MySQL, Redis, MinIO e Mailpit
make migrate      # cria as tabelas
make seed         # (opcional) dados de exemplo
make dev          # servidor (porta 3000) + web (porta 5180) em modo watch
```

Abra http://localhost:5180. A página mostra o estado do servidor e tem uma rolagem de teste.

## Serviços de dev

> O Docker é **apenas para desenvolvimento**. As senhas são fixas e públicas, e em produção o banco não roda em Docker. Os containers não têm política de restart: depois de um reboot, rode `make up` de novo.

| Serviço    | Endereço no host                                    | Credenciais                                            |
| ---------- | --------------------------------------------------- | ------------------------------------------------------ |
| MySQL 8.4  | `localhost:3307` (bancos `vttrpg` e `vttrpg_test`)  | `root` / `123root4`                                    |
| Redis      | `localhost:6380`                                    | —                                                      |
| MinIO (S3) | API `localhost:9000`, console http://localhost:9001 | `vttrpg` / `vttrpg-dev-secret`, bucket `vttrpg-assets` |
| Mailpit    | SMTP `localhost:1025`, UI http://localhost:8025     | —                                                      |
| API        | http://localhost:3000 (`/health`)                   | —                                                      |
| Web        | http://localhost:5180 (proxy `/api` → API)          | —                                                      |

Todas as portas escutam só em `127.0.0.1`, para que as senhas fixas não fiquem expostas na rede. As portas do host saem do `.env`. O MySQL e o Redis usam 3307 e 6380 porque 3306 e 6379 costumam estar ocupadas por outros projetos.

## Comandos

Rode `make` (ou `make help`) para ver todos. Os principais:

| Comando                                        | O que faz                                                    |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `make up` / `make down`                        | Sobe ou derruba a infra (os volumes são mantidos)            |
| `make db-up`                                   | Sobe só o MySQL                                              |
| `make db-shell`                                | Abre o cliente mysql como root                               |
| `make db-reset`                                | Apaga o volume do MySQL e recria (pede confirmação)          |
| `make dev`                                     | Servidor + web com hot reload                                |
| `make test`                                    | Testes unitários + integração (sobe MySQL e Redis)           |
| `make test-unit`                               | Só os unitários, sem precisar de Docker                      |
| `make test-integration`                        | Integração contra `vttrpg_test` e Redis                      |
| `make lint` / `make typecheck` / `make format` | Qualidade de código                                          |
| `make check`                                   | lint + typecheck + test                                      |
| `make build`                                   | Build de produção (servidor com esbuild, web com Vite)       |
| `make migrate`                                 | Aplica as migrações pendentes                                |
| `make migrate-generate name=x`                 | Gera uma migração a partir de `apps/server/src/db/schema.ts` |
| `make seed`                                    | Dados de exemplo (idempotente)                               |
| `make logs s=mysql`                            | Logs de um serviço                                           |

## Estrutura

```
apps/
  server/        API Fastify + persistência (Drizzle/MySQL) + migrações em drizzle/
  web/           Cliente Vue 3 (Pinia, vue-router, vue-i18n pt-BR/en)
packages/
  dice/          Motor de rolagem (servidor = oficial, cliente = prévia)
  formula/       Avaliador seguro de fórmulas e campos derivados
  shared/        Schemas do protocolo, papéis e níveis de posse
systems/         Sistemas de RPG como pacotes de dados (a partir do M2)
docker/          Scripts de init do MySQL de dev
docs/            Arquitetura, ADRs, roteiro e revisão da spec
```

## Licença

Ainda não definida (ver [`docs/spec-review.md` §7](docs/spec-review.md#7-licença-do-projeto)). Código de terceiros: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
