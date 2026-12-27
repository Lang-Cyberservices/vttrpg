# Mesa de RPG

Mesa virtual de RPG (VTT) **modular**, **independente de sistema** e **auto-hospedável**, inspirada no Foundry VTT. Os planos são jogar com os amigos primeiro e depois oferecer a mais gente, tanto para hospedar por conta própria quanto num serviço central.

- Spec original: [`spec/vttRpg.pdf`](spec/vttRpg.pdf), com revisões propostas em [`docs/spec-review.md`](docs/spec-review.md)
- Por que não é um fork do PlanarAlly: [`docs/adr/0001-base-do-projeto.md`](docs/adr/0001-base-do-projeto.md)
- Arquitetura: [`docs/architecture.md`](docs/architecture.md)
- Roteiro (M0–M8): [`docs/roadmap.md`](docs/roadmap.md)
- Contribuir: [`CONTRIBUTING.md`](CONTRIBUTING.md); criar sistemas, módulos e conteúdo: [`docs/developers.md`](docs/developers.md); publicar: [`docs/publishing.md`](docs/publishing.md)
- Administrar uma instância (pacotes, catálogos): [`docs/admin.md`](docs/admin.md)

## Requisitos

- Node.js 24 (`.nvmrc`)
- Docker com Compose v2 (só para dev)
- GNU Make

## Começando

```bash
make install      # npm install + cria .env a partir de .env.example
make up           # sobe MariaDB, Redis, MinIO e Mailpit
make migrate      # cria as tabelas
make seed         # (opcional) dados de exemplo
make dev          # servidor (porta 3000) + web (porta 5180) em modo watch
```

Abra http://localhost:5180, crie uma conta e uma campanha, gere um convite e mande o link para os amigos. Depois entre em **Entrar na mesa**. O estado do servidor fica em `/status`.

### Na mesa

| Ação                  | Como                                                                      |
| --------------------- | ------------------------------------------------------------------------- |
| Mover o mapa / zoom   | arrastar com botão direito ou do meio (ou o fundo) / roda do mouse        |
| Mover token           | arrastar (encaixa na grade; com Shift fica livre)                         |
| Régua / ping          | `R` e arrastar / `P` e clicar, ou Alt+clique                              |
| Rolar dados           | `/r 1d20+5 # Ataque`; `/gr` só para o mestre, `/br` às cegas              |
| Sussurrar             | `/w Nome da pessoa texto`                                                 |
| Névoa (mestre)        | aba **Cenas** → ativar → ferramentas ☀ revelar / ☁ esconder no mapa       |
| Token oculto (mestre) | camada **Mestre (oculto)** no token: jogadores não recebem nem o dado     |
| Criar personagem      | aba **Atores** → Novo ator; quem cria é dono                              |
| Colocar token do ator | aba **Atores** → ⤓ (jogador: só atores próprios, na cena ativa)           |
| Abrir ficha           | duplo clique no token, ou clicar no ator na aba **Atores**                |
| Campos da ficha       | sistema Simples: aba **Atores** → Editar campos da ficha (mestre)         |
| Posse (mestre)        | ficha → aba **Ator**: posse padrão e por pessoa                           |
| Rolar pela ficha      | clicar no 🎲 do rótulo ou num botão de ação; `/r 1d20+@for_mod` no chat   |
| Sistema de RPG        | escolhido ao criar a campanha; troca na página da campanha (mestre)       |
| Mesa (modo teatro)    | toda campanha nova abre nela: sem grade, peças e imagens soltas           |
| Lugar à mesa          | aba **Atores** → 🪑 no seu personagem (padrão: o primeiro que você tem)   |
| Handout               | arrastar uma imagem do computador para a mesa, ou aba **Tokens** (mestre) |
| Mostrar a todos       | handout selecionado → 📣 (mestre); duplo clique só amplia para você       |
| Fundo e clima         | aba **Cenas** → Mesa / Clima (mestre)                                     |
| Voltar à mesa         | 🎭 na barra de ferramentas, quando o mestre está num mapa                 |

## Serviços de dev

> O Docker é **apenas para desenvolvimento**. As senhas são fixas e públicas, e em produção o banco não roda em Docker. Os containers não têm política de restart: depois de um reboot, rode `make up` de novo.

| Serviço       | Endereço no host                                    | Credenciais                                            |
| ------------- | --------------------------------------------------- | ------------------------------------------------------ |
| MariaDB 10.11 | `localhost:3307` (bancos `vttrpg` e `vttrpg_test`)  | `root` / `123root4`                                    |
| Redis         | `localhost:6380`                                    | —                                                      |
| MinIO (S3)    | API `localhost:9000`, console http://localhost:9001 | `vttrpg` / `vttrpg-dev-secret`, bucket `vttrpg-assets` |
| Mailpit       | SMTP `localhost:1025`, UI http://localhost:8025     | —                                                      |
| API           | http://localhost:3000 (`/health`), porta `API_PORT` | —                                                      |
| Web           | http://localhost:5180 (proxy `/api` → API)          | —                                                      |

Todas as portas escutam só em `127.0.0.1`, para que as senhas fixas não fiquem expostas na rede. As portas do host saem do `.env`. O MariaDB e o Redis usam 3307 e 6380 porque 3306 e 6379 costumam estar ocupadas por outros projetos.

## Comandos

Rode `make` (ou `make help`) para ver todos. Os principais:

| Comando                                        | O que faz                                                    |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `make up` / `make down`                        | Sobe ou derruba a infra (os volumes são mantidos)            |
| `make db-up`                                   | Sobe só o MariaDB                                            |
| `make db-shell`                                | Abre o cliente mariadb como root                             |
| `make db-reset`                                | Apaga o volume do MariaDB e recria (pede confirmação)        |
| `make dev`                                     | Servidor + web com hot reload                                |
| `make test`                                    | Testes unitários + integração (sobe MariaDB e Redis)         |
| `make test-unit`                               | Só os unitários, sem precisar de Docker                      |
| `make test-integration`                        | Integração contra `vttrpg_test` e Redis                      |
| `make lint` / `make typecheck` / `make format` | Qualidade de código                                          |
| `make check`                                   | lint + typecheck + test                                      |
| `make build`                                   | Build de produção (servidor com esbuild, web com Vite)       |
| `make migrate`                                 | Aplica as migrações pendentes                                |
| `make migrate-generate name=x`                 | Gera uma migração a partir de `apps/server/src/db/schema.ts` |
| `make seed`                                    | Dados de exemplo (idempotente)                               |
| `make admin email=x`                           | Torna uma conta administradora da instância                  |
| `make catalog`                                 | Monta o catálogo de exemplo em `catalog/dist/`               |
| `npm run -s vttrpg -- check <pasta>`           | Teste de compatibilidade de um pacote (CLI de publicação)    |
| `make logs s=mariadb`                          | Logs de um serviço                                           |

## Estrutura

```
apps/
  server/        API Fastify + persistência (Drizzle/MariaDB) + migrações em drizzle/
  web/           Cliente Vue 3 (Pinia, vue-router, vue-i18n pt-BR/en)
packages/
  dice/          Motor de rolagem (servidor = oficial, cliente = prévia)
  formula/       Avaliador seguro de fórmulas e campos derivados
  shared/        Schemas do protocolo, papéis e níveis de posse
systems/         Sistemas de RPG como pacotes de dados (a partir do M2)
modules/         Módulos de exemplo (M7)
packs/           Pacotes de conteúdo embutidos (M6)
catalog/         Pacotes só do catálogo e o catálogo de dev (M8)
docker/          Scripts de init do MariaDB de dev
docs/            Arquitetura, ADRs, roteiro e revisão da spec
```

## Produção (rascunho)

A API responde na raiz (`/auth`, `/campaigns`, `/socket.io`…) e o front é estático (`apps/web/dist`). Um proxy reverso junta os dois no mesmo domínio, que é o que o cookie de sessão (`SameSite=Lax`) e a checagem de origem esperam. Exemplo com Caddy:

```
rpg.lang.dev.br {
  handle_path /api/* {
    reverse_proxy 127.0.0.1:3000
  }
  handle /socket.io/* {
    reverse_proxy 127.0.0.1:3000
  }
  handle {
    root * /srv/vttrpg/apps/web/dist
    try_files {path} /index.html
    file_server
  }
}
```

Variáveis essenciais: `NODE_ENV=production`, `WEB_ORIGIN=https://rpg.lang.dev.br`, `DATABASE_URL`, `REDIS_URL` e `STORAGE_DRIVER` (`s3` ou `local` com `LOCAL_STORAGE_DIR`). Rode `node apps/server/dist/db/migrate.js` antes de subir `node apps/server/dist/index.js`.

### Deploy automático

O workflow [`.github/workflows/ci.yml`](.github/workflows/ci.yml) roda lint, tipos, testes e build em todo push e PR. Num push na `main` que passa, ele entra no servidor por SSH, avança o checkout em `/home/lang/projetos/vttrpg` (só fast-forward) e roda [`scripts/deploy.sh`](scripts/deploy.sh): `npm ci`, build, migrações (com as variáveis do `.env` do checkout) e restart, conferindo o `/health` no fim. O mesmo script roda à mão no servidor.

Configuração no GitHub (Settings → Secrets and variables → Actions):

| Nome                 | Tipo     | Valor                                                                           |
| -------------------- | -------- | ------------------------------------------------------------------------------- |
| `DEPLOY_HOST`        | secret   | endereço do servidor                                                            |
| `DEPLOY_USER`        | secret   | `lang`                                                                          |
| `DEPLOY_SSH_KEY`     | secret   | chave privada só para o deploy (a pública vai no `authorized_keys` do servidor) |
| `DEPLOY_KNOWN_HOSTS` | secret   | saída de `ssh-keyscan -p <porta> <host>`                                        |
| `DEPLOY_PORT`        | secret   | porta SSH, se não for 22                                                        |
| `DEPLOY_RESTART_CMD` | variable | outro comando de restart (padrão: `sudo -n systemctl restart mesa-rpg`)         |

No servidor, o script usa o Node de `/opt/node24/bin` (o mesmo do `ExecStart` do serviço `mesa-rpg`), reinicia o serviço com `sudo` sem senha, confere que a API reiniciada responde em `https://rpg.lang.dev.br/api/health` e só então troca o `apps/web/dist`, que o nginx serve direto (`root /home/lang/projetos/vttrpg/apps/web/dist;`). Libere só esse comando para o usuário do deploy com `sudo visudo -f /etc/sudoers.d/mesa-rpg`:

```
lang ALL=(root) NOPASSWD: /usr/bin/systemctl restart mesa-rpg
```

## Licença

[GNU Affero General Public License v3.0 ou posterior](LICENSE) (AGPL-3.0-or-later). Quem hospedar uma versão modificada como serviço precisa oferecer o código-fonte dela aos usuários.

O motor de visão é portado do PlanarAlly (MIT) e deriva do CGAL (GPL-3.0-or-later); detalhes em [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) e no [ADR 0002](docs/adr/0002-licenca-e-motor-de-visao.md).
