# Roteiro

Marcos incrementais: ao fim de cada um, a aplicação continua funcionando (seção 19 da spec). As referências RN e RNF apontam para `spec/vttRpg.pdf`; as mudanças propostas à spec estão em `docs/spec-review.md`.

| Marco                                | Status       | Foco                                                           |
| ------------------------------------ | ------------ | -------------------------------------------------------------- |
| M0 Fundação                          | ✅ concluído | Monorepo, infra de dev, CI local, motor de dados e de fórmulas |
| M1 Mesa jogável                      | ✅ concluído | Jogar uma sessão com mapa, tokens, chat e dados                |
| M2 Atores e fichas                   | ✅ concluído | Fase 1 da spec                                                 |
| M3 Sistemas plugáveis                | ✅ concluído | Fase 2 da spec                                                 |
| M4 Visão e luz                       |              | Portar o motor de visão do PlanarAlly                          |
| M5 Combate e inventário              |              | Fase 3 da spec                                                 |
| M6 Compêndios, diário, import/export |              | Fases 4, 12 e 15 da spec                                       |
| M7 Módulos e SDK                     |              | Fase 5 da spec                                                 |
| M8 Ecossistema                       |              | Fase 6 da spec                                                 |

## M0 — Fundação ✅

- Monorepo com npm workspaces (`apps/server`, `apps/web`, `packages/*`).
- `docker-compose.yml` de dev com MySQL 8.4, Redis, MinIO e Mailpit, sem política de restart.
- `Makefile` com infra, dev, testes, lint, typecheck, migrações e seed.
- **Servidor:** Fastify 5, config validada por Zod, Drizzle ORM em MySQL, migração inicial (`users`, `campaigns`, `campaign_members`) e `/health` verificando MySQL e Redis.
- **Web:** Vue 3, Pinia, vue-router e vue-i18n (pt-BR e en, RNF-007), com uma página de status.
- **`@vttrpg/dice`:** parser e roller completos (RN-050, RN-051, RN-054), com RNG criptográfico e limites anti-abuso.
- **`@vttrpg/formula`:** avaliador seguro sem `eval` (RN-023), dependências e campos derivados com detecção de ciclo (RN-034, RN-035).
- **`@vttrpg/shared`:** níveis de posse e papéis (RN-001…005), schemas do protocolo.
- Testes unitários e de integração (MySQL e Redis reais) via Vitest (RNF-008).

## M1 — Mesa jogável ✅

**Critério de pronto:** quatro pessoas jogam uma sessão com mapa, tokens, chat e dados, cada uma no seu navegador.

- **Contas:** cadastro, login com argon2, sessão em cookie guardada no Redis e logout.
- **Campanhas:** criar, editar, arquivar e bloquear (RN-010, RN-013, RN-014). Papéis por campanha (RN-001, RN-002).
- **Convites:** por link ou código, com validade e limite de usos (RN-012).
- **Tempo real:** Socket.IO com `@socket.io/redis-adapter`, uma sala por campanha, autorização em todo evento (RN-006) e escrita otimista por `version` (RNF-005).
- **Assets:** upload de imagens para S3 (MinIO em dev) ou disco local (self-host).
- **Cenas:** mapa em imagem, grade configurável, tokens arrastáveis, camadas básicas (mapa, tokens, GM) e névoa manual (o mestre revela e esconde áreas). Renderização com PixiJS v8.
- **Chat:** mensagens e sussurros. Rolagens **executadas no servidor** (RN-056) com visibilidade pública, privada, oculta ou direcionada (RN-055).
- **Mapa:** régua e ping.
- **Testes:** Playwright e2e com dois navegadores na mesma cena.

### O que foi entregue

- **Telas:** login e cadastro, lista de campanhas, página da campanha com participantes, convites e configurações, aceite de convite em `/join/:código` e a mesa em `/play/:id`.
- **Mesa:**
  - mapa PixiJS com zoom na roda do mouse e pan com botão direito ou do meio, ou arrastando o fundo;
  - tokens arrastáveis com encaixe na grade (Shift solta livre);
  - camada do mestre semitransparente para ele e invisível para jogadores;
  - névoa por retângulos, que o mestre vê a 50%;
  - régua com distância em unidades da cena, ping (P ou Alt+clique) e atalhos V, R, P, Esc e Delete.
- **Chat:** `/r`, `/gr`, `/br`, `/w Nome texto` e seletor de visibilidade padrão das rolagens.
- **Segurança:**
  - o papel é relido do banco a cada evento;
  - quem não é membro recebe 404;
  - campanha arquivada vira somente leitura (423);
  - origem checada em toda escrita HTTP;
  - login limitado a 10 tentativas a cada 15 minutos;
  - upload valida o tipo pelo conteúdo e recusa SVG;
  - mudar papel ou remover alguém pela API ajusta na hora as salas de quem está conectado.
- **Testes:**
  - integração com servidor real, MySQL, Redis e MinIO, cobrindo HTTP e sockets com quatro clientes (mestre, duas jogadoras e um observador);
  - unitários do parser de comandos do chat.

### Pendências conhecidas (entram nos próximos marcos)

- **Playwright e2e:** ainda não existe. Exige baixar o Chromium (`npx playwright install chromium`). Hoje os fluxos multiusuário são cobertos por testes de integração com sockets reais.
- **Névoa só visual:** o jogador recebe os dados de tokens que estão sob a névoa; eles só não aparecem desenhados. A projeção por visão fica para o M4 (visão e luz).
- **Produção:** as rotas da API ficam na raiz do servidor. Na frente dele vai um proxy reverso que serve `apps/web/dist`, encaminha `/api/*` (removendo o prefixo) e `/socket.io` para a API (exemplo no README). Um modo “um processo só” para self-host fica para o M6.
- Recuperação de senha por e-mail (Mailpit já está de pé) e cota de upload por campanha.

## M2 — Atores e fichas (Fase 1 da spec) ✅

- `actors`, `actor_ownership` e `tokens` vinculados ou não vinculados com _delta_ (spec-review §1, §2).
- Sistema genérico **“Simples”**: atributos livres definidos pelo mestre.
- Campos derivados com `@vttrpg/formula` (RN-033…035), barras no token ligadas a atributos (RN-072, RN-075).
- Projeção por espectador e visibilidade por campo (RN-005).
- `change_log` (RN-036). Duplicação com seleção do que copiar (RN-038).
- **Critério:** um jogador cria um personagem, abre a ficha, move o token e vê os dados atualizados sem duplicação.

### O que foi entregue

- **Atores:** tabela `actors` com tipo (`pc` ou `npc`), imagem, valores da ficha e `version`. O jogador cria o próprio personagem e vira dono; o mestre cria qualquer ator. Duplicar (só o mestre) escolhe se copia valores, imagem e posse. Apagar mantém os tokens na cena, só sem vínculo (RN-037).
- **Posse:** posse padrão do ator mais exceções por pessoa (`actor_ownership`), nos níveis nenhum, limitada, observador e dono. Personagens começam com padrão "limitada" (o grupo vê nome e campos limitados); NPCs começam ocultos. Dono do ator move o token e edita a ficha; só o mestre muda tipo e posse.
- **Ficha do sistema "Simples":**
  - o mestre define os campos (número, recurso atual/máx., texto, sim/não), com grupo, valor inicial e quem vê;
  - um campo numérico pode ser calculado por fórmula (`floor((forca - 10) / 2)`), e o máximo de um recurso também;
  - fórmulas com erro, referência desconhecida ou ciclo são recusadas ao salvar, apontando o campo; em jogo, um erro afeta só o campo e quem depende dele;
  - valores ficam num mapa plano (`pv.value`, `forca`), e os derivados são calculados no servidor a cada leitura.
- **Tokens:** token vinculado usa a ficha do ator; não vinculado guarda um delta próprio (10 goblins, cada um com seus PVs). PJs são vinculados por padrão e NPCs não. Barras 1 e 2 ligadas a recursos, desenhadas no mapa. Jogador coloca na cena ativa tokens dos atores de que é dono.
- **Projeção por espectador:** ator, ficha, token não vinculado e histórico saem recortados para cada pessoa; quem não vê um campo não recebe o valor. Quem perde a posse recebe `actor:removed`. Jogadores nem recebem a definição de campos só do mestre.
- **Concorrência:** valores da ficha são mesclados campo a campo numa transação (duas pessoas editando campos diferentes não se atrapalham). Nome, tipo e posse usam escrita otimista por `version`.
- **Histórico (RN-036):** `change_log` com quem, quando, campo, antes e depois; cada pessoa vê só o que pode ver.
- **Interface:** aba **Atores**, fichas em janelas arrastáveis (abrem com duplo clique no token), abas Ficha, Ator (nome, imagem, tipo, posse) e Histórico, e o editor de campos do mestre.
- **Testes:** unitários das regras de ficha e fórmulas; integração com três clientes cobrindo o critério do M2, posse, visibilidade, tokens não vinculados, histórico, duplicação e exclusão.

### Pendências conhecidas

- Um campo derivado visível pode revelar parte de um campo oculto do qual depende (ex.: "Defesa" pública calculada de um atributo só do mestre). Hoje a regra é cuidado do mestre ao montar a ficha.
- Renomear a chave de um campo não migra os valores antigos: os atores voltam ao valor inicial nesse campo.
- Ficha do token não vinculado não indica quais valores são próprios do token e quais vêm do ator, nem tem botão para voltar ao valor do ator (o servidor já aceita `null` para isso).
- Rolar a partir da ficha (`/r 1d20+@forca`) fica para as ações declarativas do M3 (feito no M3).

## M3 — Sistemas plugáveis (Fase 2 da spec) ✅

- Manifest (RN-021), loader, versionamento e compatibilidade semver com o núcleo (RN-025).
- Vários sistemas instalados ao mesmo tempo (RN-026).
- Renderer de layout declarativo de ficha (RN-031, RN-032).
- Ações declarativas (rolar, dano, cura, consumo e condição).
- Segundo sistema: subset do **SRD 5.1** (CC-BY-4.0).
- Troca de sistema com validação de compatibilidade (RN-011).
- **Critério:** os dois sistemas rodam na mesma instalação sem mudar o núcleo.

### O que foi entregue

- **Sistema = pasta de dados** `systems/<id>/system.json`, validada por `SystemManifestSchema` (`packages/shared/src/systems.ts`): identificação, licença e atribuição, `minPlatformVersion`, dependências, catálogo de campos, tipos de ator (campos, layout, ações, vínculo e posse padrão, se jogador pode criar), tipos de item (só definição; itens no M5), ações e configurações. Textos podem ser por idioma (`{ "pt-BR": …, "en": … }`). Referências cruzadas (campos do layout, ações, `@campos`, fórmulas por tipo) são conferidas no carregamento.
- **Versões (RN-025):** semver próprio (`semver.ts`). Núcleo `CORE_VERSION = 0.3.0`; um sistema roda se exigir a mesma major e versão ≤ núcleo. A campanha guarda a versão do sistema com que foi criada; uma atualização fora da mesma major (ou minor, em 0.x) deixa as fichas só para leitura até o mestre confirmar.
- **Registro no servidor:** lê `SYSTEMS_DIR` (padrão `systems/` do repositório) na subida. `GET /systems` lista cada um com estado `ok`, `invalid`, `incompatible` ou `missing-dependency` e os motivos.
- **Por campanha:** o mestre escolhe o sistema ao criar. A personalização (campos do "Simples" e configurações) fica em `system_configs` por (campanha, sistema): trocar e voltar não perde nada.
- **Troca de sistema (RN-011):** `POST /campaigns/:id/system/check` devolve um relatório (atores por tipo, tipos que não existem no novo, campos que ficam guardados); `POST /campaigns/:id/system` aplica com um mapa de tipos. Valores que o sistema novo não usa continuam no banco.
- **Ações declarativas (RN-102):** passos `roll` (expressão com `@campo`, total em `_roll`), `modify` (soma, subtrai ou define um número da ficha com fórmula e limites, inclusive `_cfg.<configuração>`) e `message` (texto com `{campo}`). Rodam no servidor, só para donos, gravam como uma edição normal (histórico, visibilidade por campo) e publicam no chat.
- **`/r` com `@campo`:** `roll` aceita `actorId`/`tokenId`; no chat vale o token selecionado ou o primeiro personagem próprio. Só entram valores que quem rola pode ver.
- **Sistemas incluídos:** `simple` (campos livres por campanha, como no M2) e `srd5`: atributos e modificadores, proficiência por nível, resistências e 18 perícias com proficiência, CA, iniciativa, PV, dados de vida, descanso longo, ataques e uma ficha de criatura com ND só para o mestre. Configuração "usar média do dado de vida".
- **Web:** ficha desenhada pelo layout do sistema (abas, grupos em colunas, atributo com modificador, caixa de proficiência, 🎲 no rótulo para rolar, botões de ação); tipos de ator, barras e editor de campos vêm do sistema; escolha de sistema ao criar a campanha; seção **Sistema de RPG** na página da campanha (licença, atribuição, conferir e trocar, confirmar atualização); configurações do sistema na aba Atores; aviso na mesa quando o sistema falta ou precisa de confirmação.

### Pendências conhecidas

- Ações ainda não têm condições, alvos, dano em outro token nem consumo de item (M5, com itens e condições).
- Rolagem de dano a partir de um campo de texto (`dano_npc: 1d6+2`) ainda não existe: `@campo` só aceita números.
- Trocar o tipo de um ator mantém os valores, mas campos com o mesmo nome e sentido diferente entre sistemas não são convertidos.
- Sistemas são lidos só na subida do servidor; instalar ou atualizar exige reiniciar.

## M4 — Visão e luz

- Paredes, portas, luzes, visão dinâmica e andares (RN-073, RN-074).
- Porte do algoritmo de triangulação do PlanarAlly, com aviso MIT.
- Visibilidade configurável de nome, barras e condições (RN-075).
- Restrições de movimento (RN-076).

## M5 — Combate e inventário (Fase 3 da spec)

- **Iniciativa:** regras do sistema, turnos, rodadas e participante ativo (RN-060…063, RN-067).
- **Condições e efeitos:** efeitos com duração em rodadas, turnos, tempo real ou ilimitada (RN-064, RN-065).
- **Dano:** aplicação definida pelo sistema (RN-066).
- **Inventário:** inventário, equipamento por slot, quantidade e consumo, modificadores automáticos (RN-040…045).
- **Critério:** uma sessão de combate completa com fichas e regras do sistema selecionado.

## M6 — Compêndios, diário e import/export (Fases 4, 12 e 15 da spec)

- **Compêndios:** pacotes de conteúdo com licença, autoria e dependências (RN-080…084). A importação guarda a origem e não sobrescreve edições locais.
- **Diário:** diário com visibilidade e associações (RN-090…092), histórico de versões (RN-093) e registro de sessões (RN-094).
- **Import/export:** export e import de campanha em zip com JSON versionado e assets (RN-120…122).
- **Backup:** backup e restore documentados (RN-123).
- **Critério:** o mestre importa uma criatura do compêndio e a usa na cena na hora.

## M7 — Módulos e SDK (Fase 5 da spec)

- API pública versionada (RN-110, RN-115).
- Eventos do núcleo (RN-112, RN-104).
- Manifest com dependências e capacidades, autorizadas pelo admin ou mestre (RN-113, RN-114).
- Módulos de servidor em sandbox (RN-116).
- Macros (RN-100…103).
- **Critério:** um desenvolvedor cria uma extensão sem mudar o núcleo.

## M8 — Ecossistema (Fase 6 da spec)

Catálogo de sistemas, módulos e conteúdo, documentação para desenvolvedores, guia de contribuição, processo de publicação e testes de compatibilidade.
