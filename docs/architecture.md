# Arquitetura

> Diretriz da spec: _o núcleo fornece as ferramentas; cada sistema de RPG define as regras; os módulos expandem as funcionalidades; a comunidade desenvolve o ecossistema._

## Visão geral

```
┌──────────────── navegador ────────────────┐        ┌──────────── servidor (Node 24) ─────────────┐
│ apps/web  (Vue 3 + Pinia + vue-i18n)      │  HTTP  │ apps/server (Fastify 5)                     │
│  ├─ UI: fichas, chat, painéis             │◄──────►│  ├─ REST: contas, campanhas, assets          │
│  ├─ mapa: PixiJS (M1)                     │  WS    │  ├─ tempo real: Socket.IO + Redis adapter    │
│  └─ prévia de dados/fórmulas              │◄──────►│  ├─ regras autoritativas: dados, fórmulas,   │
│        (mesmo código do servidor)         │        │  │   permissões, projeção por espectador     │
└───────────────────────────────────────────┘        │  └─ persistência: Drizzle ORM                │
                                                     └───────┬──────────────┬─────────────┬────────┘
                                                             │              │             │
                                                         MariaDB 10.11   Redis        S3 / disco
                                                       (fonte da     (pub/sub,       (mapas,
                                                        verdade)      sessões)        imagens)
```

O **servidor é autoritativo**. O cliente envia _intenções_ (mover token, rolar 1d20+5, alterar campo), e o servidor valida a permissão (RN-006), aplica, persiste e distribui o resultado. Para cada destinatário, os dados passam por uma _projeção_ que remove o que ele não pode ver (RN-005).

## Camadas da spec (seção 18) → pacotes

| Camada (spec) | Responsabilidade                                                                                      | Onde fica                                                |
| ------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 18.1 Núcleo   | Usuários, autenticação, campanhas, participantes, permissões, cenas, tokens, tempo real, persistência | `apps/server`, `packages/shared`                         |
| 18.2 Sistemas | Modelos de ator e item, atributos, fórmulas, regras, ações, fichas                                    | `packages/formula`, `packages/dice`, `systems/*` (M2–M3) |
| 18.3 Conteúdo | Compêndios, pacotes, import/export, versionamento                                                     | `apps/server` (módulo `content`, M6)                     |
| 18.4 Extensão | Eventos, hooks, UI adicional, automações, integrações                                                 | `packages/sdk` (M7)                                      |
| 18.5 Visual   | Fichas, painéis, inventários, combate, mapa                                                           | `apps/web`                                               |

O núcleo **não conhece** nenhum sistema de RPG específico. Ele trabalha com schemas, fórmulas e ações fornecidos pelo sistema ativo da campanha.

## Pacotes

| Pacote            | Conteúdo                                                                                                                                                           | Roda em                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| `@vttrpg/dice`    | Parser e roller de expressões (`4d6kh3+2`, `2d20kl1`, `3d6!`, `2d6r1`), com RNG criptográfico e limites anti-abuso                                                 | servidor (oficial) e cliente (prévia) |
| `@vttrpg/formula` | Parser Pratt sem `eval`, funções em lista fechada, dependências e campos derivados com detecção de ciclo; modificadores de itens e efeitos entram no mesmo grafo   | servidor e cliente                    |
| `@vttrpg/shared`  | Schemas Zod do protocolo HTTP/WS, papéis e níveis de posse                                                                                                         | servidor e cliente                    |
| `@vttrpg/vision`  | Paredes, linha de visão, luz e colisão (CDT portado do PlanarAlly/CGAL; ver ADR 0002). O servidor decide o que cada um recebe; o cliente desenha com a mesma regra | servidor e cliente                    |
| `@vttrpg/server`  | API, tempo real, persistência e migrações                                                                                                                          | Node                                  |
| `@vttrpg/web`     | Cliente Vue                                                                                                                                                        | navegador                             |

Os pacotes de `packages/*` exportam o código TypeScript direto (`"exports": "./src/index.ts"`), sem etapa de build própria:

- no dev, o `tsx` (servidor) e o Vite (web) consomem esse código diretamente;
- no build de produção, o servidor é empacotado com esbuild (`apps/server/scripts/build.mjs`), embutindo os `@vttrpg/*` e deixando as dependências de terceiros externas.

## Ficha, itens e efeitos

A ficha guarda só valores **base**. O valor que se vê é calculado no servidor por `sheetFor` (`apps/server/src/services/actors.ts`): campos derivados do sistema mais os modificadores dos itens equipados (ou passivos) e dos efeitos ativos. Edições e ações gravam no base, e o histórico registra o base. Um token vinculado usa os efeitos do ator e os próprios; um não vinculado, só os próprios. Os itens são sempre do ator.

## Combate

Um combate por cena (`combats`, `combatants`). A ordem e o avanço de turno são funções puras (`apps/server/src/services/combat.ts`). Os efeitos em rodadas e turnos contam só quando o combate passa de uma marca d'água `(rodada, posição)`, para que voltar e avançar não conte duas vezes. Efeitos em segundos têm `expires_at` e são apagados por um varredor periódico (`effect-sweeper.ts`) com `DELETE … WHERE expires_at <= NOW()`, seguro com vários processos. Cada mudança emite `combat:updated` com o estado inteiro, projetado por espectador.

## Conteúdo: compêndios e diário

- **Fontes de compêndio** têm um id único: `pack:<id>` (pacote em disco, só leitura, lido por `PackRegistry` em `apps/server/src/packs/`) ou `compendium:<id>` (tabela `compendiums`, escopo `campaign` ou `user`). `apps/server/src/services/compendium.ts` resolve a fonte, autoriza a leitura e a escrita e importa.
- **Origem:** atores e itens importados guardam `source = { ref, hash, label, importedAt }`. O hash é sha256 do JSON canônico de `{ name, content }` (`contentHash` em `@vttrpg/shared`); comparar com o hash atual da fonte diz se há atualização. Nada é atualizado sem confirmação.
- **Diário:** `documents` com `document_shares` (visibilidade `users`), `document_links` (recalculado a cada gravação a partir dos links `vtt:`) e `document_versions` (coalescência de 10 min, teto de 50). `document:changed` é projetado por leitor; quem perde acesso recebe `document:removed`.
- **Markdown** é renderizado só no cliente (`apps/web/src/game/markdown.ts`): HTML cru escapado, `vtt:` vira link interno ou texto, imagens só da própria API, saída passada pelo DOMPurify.

## Export/import de campanha

- `apps/server/src/transfer/`: `format.ts` (schemas Zod de cada arquivo do zip), `export.ts` (coleta e zip em streaming com `fflate`) e `import.ts` (leitura com limites, verificação e aplicação).
- O import valida tudo antes de gravar (`checkImport`), grava as imagens, depois cria a campanha nova numa transação, trocando todos os ids; se o banco falhar, as imagens gravadas são apagadas.
- Participantes não viajam: o arquivo só guarda referências (nome e papel), e a posse vira vazia na campanha nova.

## Extensões: módulos, macros e API pública

- **Porta única:** toda operação de tempo real é registrada em `kit.ops` por `handle()`; `dispatch(kit, op, payload, { userId, campaignId })` (`apps/server/src/realtime/kit.ts`) relê o papel na campanha e aplica o mesmo schema, as mesmas regras e a mesma função. Módulos, macros e a API HTTP v1 só entram por aí, com a lista fechada `PUBLIC_API` (`packages/shared/src/modules.ts`).
- **Eventos:** `EventBus` (`apps/server/src/modules/events.ts`) entrega depois do commit, em `setImmediate`, com público (`all`, `gm` ou visibilidade de mensagem) e profundidade carregada por `AsyncLocalStorage` (`eventOrigin`); acima de 3 é descartado. Ouvintes: runtime dos módulos, automações dos sistemas e o canal Redis `vtt-ev:<env>:<campanha>` lido pelo SSE da API.
- **Runtime de módulos** (`apps/server/src/modules/`): `registry.ts` lê `MODULES_DIR`; `runtime.ts` mantém uma máquina QuickJS por (campanha, módulo) por processo, com fila por máquina, falhas contadas por módulo e varredura de ociosas; `sandbox.ts` isola (memória, CPU, pilha, prazos, chamadas pendentes) e só expõe `vtt` e `console`; `net.ts` faz a saída HTTP autorizada. O módulo age como o mestre que o ativou, limitado às capacidades aprovadas.
- **Painéis:** iframe `sandbox="allow-scripts"` (origem opaca) servido com CSP `sandbox`; a ponte `postMessage` (`apps/web/src/modules/bridge.ts`) é o único caminho até a mesa e chama como o usuário que vê o painel.
- **Macros:** passos viram operações comuns com a sessão de quem roda; scripts usam uma máquina descartável com a mesma API (RN-103).
- **API v1** (`apps/server/src/http/v1-routes.ts`): token Bearer só em `/v1`, escopo por nome, campanha do token, limite por minuto em Redis e SSE projetado por leitor.

## Pacotes e catálogos

- **Registries com várias raízes:** `SystemRegistry`, `ModuleRegistry` e `PackRegistry` leem uma lista de pastas (`scanRoots`, `apps/server/src/lib/roots.ts`); uma raiz posterior substitui um pacote de mesmo id. A primeira é a embutida (`SYSTEMS_DIR`, `MODULES_DIR`, `PACKS_DIR`); as outras são os pacotes instalados.
- **`PackageManager`** (`apps/server/src/packages/manager.ts`): a tabela `installed_packages` e os zips no armazenamento são a fonte da verdade; cada processo descompacta num cache por sha256 (`PACKAGES_CACHE_DIR`), monta registries novos e os troca no `ctx` de uma vez (todo o código lê `ctx.systems`, `ctx.modules` e `ctx.packs` na hora). O canal Redis `vtt-pkg:<env>` avisa os outros processos; a recarga descarta as máquinas de módulo e emite `packages:changed`.
- **Catálogo** (`packages/catalog.ts`): índices em `CATALOG_URLS`, cache no Redis, download por `safeDownload` (`modules/net.ts`) com sha256 conferido; compatibilidade calculada contra o núcleo, a API e os registries atuais.
- **Verificação** (`packages/check.ts`): o mesmo teste da CLI `vttrpg` e do `compat.test.ts`, sem banco.

## Persistência

- MariaDB 10.11 é a fonte da verdade (RNF-003). Os dados de ficha ficam em colunas `JSON`, validadas contra o schema do sistema. O acesso usa o driver `mysql2` com o dialeto mysql do Drizzle; as colunas JSON usam o tipo próprio de `apps/server/src/db/json.ts` (ver ADR 0003). O app fixa `time_zone = +00:00` em cada conexão, então o fuso global do servidor não importa.
- As migrações são versionadas com drizzle-kit (`apps/server/drizzle/`) e aplicadas por `make migrate` (RNF-010). **Nunca edite uma migração já aplicada**: gere uma nova com `make migrate-generate name=...`.
- Os agregados editáveis têm uma coluna `version` para escrita otimista (RNF-005).
- Em dev, o banco roda em Docker. **Em produção não**: aponte `DATABASE_URL` para um MariaDB (10.11 ou mais novo) gerenciado ou instalado no host. O servidor pode ser compartilhado com outros schemas: crie só o banco (`utf8mb4`, collation `utf8mb4_unicode_520_ci`) e um usuário com acesso a ele.

## Hospedagem

- **Self-host:** uma imagem (servidor e web estático) mais MariaDB. O Redis é opcional com um processo só e obrigatório para escalar. Os assets podem ficar em disco local.
- **Serviço central:** vários processos atrás de um balanceador, com Redis (adapter do Socket.IO e sessões) e S3 ou R2 para os assets.

## Segurança (RNF-006)

- Toda leitura e escrita é autorizada no servidor; a UI só esconde, nunca protege.
- As fórmulas não executam código: só o parser próprio, com funções em lista fechada.
- Os dados usam `crypto.getRandomValues` com amostragem por rejeição. O resultado oficial vem sempre do servidor.
- Os limites de tamanho de expressão, quantidade de dados e profundidade de fórmula protegem contra DoS.
- O código de terceiros (módulos de servidor) roda em QuickJS/WASM com capacidades aprovadas pelo mestre, limites de memória, CPU e tempo, e saída de rede só para hosts declarados, conferida contra endereços internos depois do DNS.
- Painéis de módulos rodam em iframe de origem opaca, sem cookie nem rede (CSP `connect-src 'none'`); tokens de API guardam só o hash e não valem fora de `/v1`.
