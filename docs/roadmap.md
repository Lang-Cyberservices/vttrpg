# Roteiro

Marcos incrementais: ao fim de cada um, a aplicação continua funcionando (seção 19 da spec). As referências RN e RNF apontam para `spec/vttRpg.pdf`; as mudanças propostas à spec estão em `docs/spec-review.md`.

| Marco                                | Status       | Foco                                                           |
| ------------------------------------ | ------------ | -------------------------------------------------------------- |
| M0 Fundação                          | ✅ concluído | Monorepo, infra de dev, CI local, motor de dados e de fórmulas |
| M1 Mesa jogável                      | ✅ concluído | Jogar uma sessão com mapa, tokens, chat e dados                |
| M2 Atores e fichas                   | ✅ concluído | Fase 1 da spec                                                 |
| M3 Sistemas plugáveis                | ✅ concluído | Fase 2 da spec                                                 |
| M4 Visão e luz                       | ✅ concluído | Portar o motor de visão do PlanarAlly                          |
| M5 Combate e inventário              | ✅ concluído | Fase 3 da spec                                                 |
| M6 Compêndios, diário, import/export | ✅ concluído | Fases 4, 12 e 15 da spec                                       |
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
- ~~**Névoa só visual:**~~ resolvido no M4: com névoa ou visão ligada, o servidor só manda a cada jogador os tokens que ele vê.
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

- ~~Ações ainda não têm condições, alvos, dano em outro token nem consumo de item~~: dano em outro token, consumo e condições entraram no M5; alvos continuam pendentes.
- ~~Rolagem de dano a partir de um campo de texto (`dano_npc: 1d6+2`)~~: resolvido no M5.
- Trocar o tipo de um ator mantém os valores, mas campos com o mesmo nome e sentido diferente entre sistemas não são convertidos.
- Sistemas são lidos só na subida do servidor; instalar ou atualizar exige reiniciar.

## M4 — Visão e luz ✅

- Paredes, portas, luzes, visão dinâmica e andares (RN-073, RN-074).
- Porte do algoritmo de triangulação do PlanarAlly, com aviso MIT.
- Visibilidade configurável de nome, barras e condições (RN-075).
- Restrições de movimento (RN-076).

### O que foi entregue

- **Licença:** o projeto passa a ser **AGPL-3.0-or-later**. O motor portado do PlanarAlly deriva do CGAL `Triangulation_2` (GPL-3.0-or-later); ver [ADR 0002](adr/0002-licenca-e-motor-de-visao.md) e `THIRD_PARTY_NOTICES.md`.
- **Pacote `@vttrpg/vision`:** TS puro, usado pelo servidor (o que cada um recebe) e pelo cliente (o que se desenha).
  - `src/pa/`: triangulação de Delaunay com restrições e expansão triangular, portadas do PlanarAlly.
  - `VisionWorld`: monta o CDT de um andar com as paredes que bloqueiam visão, de forma preguiçosa, e guarda os polígonos de visibilidade em cache.
  - Regra de visibilidade (`sight.ts`):
    - um ponto é visível se alguma fonte do espectador no mesmo andar tem linha de visão até ele e ele está iluminado (ambiente, luz da cena ou tocha) ou dentro da visão no escuro;
    - com névoa manual, o ponto também precisa estar fora dela;
    - um token é visível se um de 5 pontos de amostra for;
    - os próprios tokens sempre são.
  - Colisão de movimento (`firstBlockingHit`) e recorte de polígono por círculo (alcance de luz e de visão no escuro).
- **Banco** (migrações `0004`/`0005`):
  - tabelas `scene_floors`, `walls` e `lights`;
  - a cena ganha `vision` (ligada, ambiente, exploração) e `movement` (livre ou travado);
  - o token ganha `floor_id`, `vision`, `light`, `display_name` e `display_bars`;
  - o mapa sai da cena e vai para o andar;
  - cenas existentes ganham um andar "Térreo" com o mapa delas, e os tokens vão para ele.
- **Projeção por espectador:** com visão ou névoa ligada, cada jogador só recebe o DTO dos tokens que vê.
  - A cada mudança relevante chega `tokens:visible { sceneId, ids }` com a lista completa: tokens, paredes, portas, luzes, névoa, configuração da cena, posse de ator e papel.
  - O cliente descarta o que saiu e busca o que falta com `token:fetch`.
  - Não há estado por socket, e funciona com vários processos atrás do Redis.
  - Observadores usam as fontes do grupo.
- **Portas:**
  - o mestre abre, fecha e tranca;
  - o jogador abre e fecha uma porta não trancada se alguma fonte dele enxerga o meio dela;
  - uma porta secreta fechada chega aos jogadores como parede comum.
  - Presets de parede: parede, janela (só bloqueia movimento), cortina (só bloqueia visão), porta e porta secreta.
- **Luzes:**
  - luzes da cena com luz plena, penumbra, cor e intensidade;
  - luz própria no token (tocha);
  - luz desligada só chega ao mestre.
  - Os raios ficam em unidades da cena, como a régua.
- **Andares (RN-074):**
  - até 10 por cena, cada um com o próprio mapa;
  - tokens, paredes e luzes pertencem a um andar;
  - a visão não atravessa andares;
  - o jogador segue o andar do próprio token;
  - o mestre troca pelo seletor da barra de ferramentas.
- **Movimento (RN-076):**
  - cena travada recusa movimento de jogadores (`movement_locked`);
  - atravessar parede de movimento é recusado (`blocked`) com o estado atual, e o cliente checa antes e devolve o token;
  - o mestre ignora as duas restrições.
- **Nome e barras (RN-075):** `always`, `hover`, `owner` ou `gm` por token. O servidor esvazia o nome e as barras para quem não pode ver.
- **Sistemas:** tipo de ator pode declarar `tokenVision`; os PJs do `simple` e do `srd5` nascem com visão. `CORE_VERSION = 0.4.0`.
- **Web:**
  - `VisionRenderer`:
    - escuridão em texturas de baixa resolução com `erase`;
    - luz colorida somada;
    - memória de exploração salva no `localStorage` por usuário, cena e andar;
    - o mestre vê a escuridão mais leve e tem **ver como** um token.
  - `WallsRenderer`:
    - ferramenta de parede (polilinha com encaixe na grade e nas pontas; duplo clique, Enter ou Esc termina);
    - ferramenta de luz (clique cria, arraste move);
    - ícones de porta clicáveis.
  - Aba **Cenário** (mestre) com o tipo de parede, a parede ou luz selecionada e "apagar paredes do andar".
  - Na aba Cenas: visão, ambiente, exploração, trava de movimento e lista de andares.
  - No painel de tokens: andar, visão, luz própria e exibição de nome e barras.
- **Testes:**
  - 15 unitários do motor e 13 de integração (`vision.int.test.ts`);
  - os de integração cobrem projeção, porta, porta trancada e secreta, escuro, luz, visão no escuro e tocha, névoa, andares, nome oculto, trava de movimento e troca de posse.

### Pendências conhecidas

- Escadas e passagens entre andares: hoje o mestre muda o andar do token à mão.
- CDT incremental (o `iterative.ts` do PlanarAlly): hoje a triangulação do andar é refeita quando uma parede muda, com cache LRU.
- Exploração salva só no navegador: trocar de máquina começa do zero. O "esquecer áreas exploradas" do mestre limpa a de quem está conectado.
- ~~Condições visíveis no token (parte de RN-075)~~: resolvido no M5. Auras continuam pendentes.
- Arrastar as pontas de uma parede existente: hoje se apaga e redesenha.
- Luz com gradiente suave: hoje são duas faixas (plena e penumbra).

## M5 — Combate e inventário (Fase 3 da spec) ✅

- **Iniciativa:** regras do sistema, turnos, rodadas e participante ativo (RN-060…063, RN-067).
- **Condições e efeitos:** efeitos com duração em rodadas, turnos, tempo real ou ilimitada (RN-064, RN-065).
- **Dano:** aplicação definida pelo sistema (RN-066).
- **Inventário:** inventário, equipamento por slot, quantidade e consumo, modificadores automáticos (RN-040…045).
- **Critério:** uma sessão de combate completa com fichas e regras do sistema selecionado.

### O que foi entregue

- **Modificadores na ficha:** `evaluateDerived` (`packages/formula`) recebe modificadores de itens e efeitos.
  - Operações `add`, `set` (vence a maior `priority`, depois o maior valor), `atLeast` e `atMost`, nesta ordem: `set`, somas, limites.
  - Só campos `number` e o máximo de `resource` podem ser alvo (`modifierTargetProblem`). Ciclos viram erro no campo, sem derrubar a ficha.
  - A ficha guarda o valor **base**. O DTO traz `values` (final), `base` e `modifiers` (as fontes) dos campos modificados; ações e edições gravam no base.
  - Uma função só calcula a ficha no servidor: `sheetFor(contexto, ator, token)`.
- **Manifesto** (`CORE_VERSION = 0.5.0`):
  - `slots` (`{ id, label, max }`);
  - tipos de item com campos, `actorTypes`, `stackable`, `deleteWhenEmpty`, `slots`, `passive`, `modifiers` e `actions`;
  - `conditions` (`{ id, label, icon, modifiers }`);
  - `combat` (`initiative`, `tiebreak`);
  - `damage` e `healing` por tipo de ator (ações com `_amount`);
  - passo `consume` (só em ações de item);
  - `@campo` de texto em rolagens (`@dano_npc`, `@_item.dano`): entra entre parênteses; texto vazio ou com `@` dá erro claro.
  - Ações de item são validadas contra cada tipo de ator permitido.
- **Banco** (migração `0006`): tabelas `items`, `effects`, `combats` e `combatants`; o token ganha `display_effects`.
- **Inventário (RN-040…045):**
  - criar, editar, apagar, equipar num slot (trava o ator e confere a capacidade: `slot_full`) e usar;
  - `consume` trava a linha do item, recusa se faltar (`not_enough`) e apaga o item vazio se o tipo pedir;
  - itens chegam a quem tem nível observador ou mais, com os campos filtrados pela visibilidade;
  - num token não vinculado dá para usar ações sem gasto; os itens pertencem ao ator modelo.
- **Efeitos (RN-064/065):**
  - condição do sistema ou efeito livre, com duração em rodadas, turnos, segundos ou sem limite; só o mestre cria efeito oculto;
  - rodadas contam no início do turno da âncora (quem estava na vez ao aplicar; sem âncora, no início da rodada);
  - turnos contam no fim do turno de quem carrega, menos no turno em que foi aplicado;
  - uma marca d'água `(rodada, posição)` impede que voltar e avançar conte duas vezes;
  - fora de combate, rodadas e turnos ficam parados; encerrar o combate apaga os efeitos presos a ele;
  - um varredor apaga efeitos em segundos a cada 5 s, seguro com vários processos.
- **Combate (RN-060…063, RN-067):**
  - um por cena; ordem por iniciativa, desempate, ordem de entrada e id;
  - o mestre adiciona tokens, rola iniciativa (escolhidos, NPCs ou todos), edita, oculta, marca derrotado, remove, avança, volta e encerra;
  - o jogador rola a iniciativa dos próprios combatentes e passa a própria vez;
  - avançar e voltar exigem a rodada e o ativo esperados (`conflict`), contra duplo clique e corrida;
  - tokens da camada do mestre entram ocultos e a rolagem deles vai só para o mestre;
  - remover o ativo passa a vez; apagar o token tira do combate;
  - `combat:updated` manda o estado inteiro, projetado por espectador (sem ocultos, nomes conforme a exibição do token).
- **Dano (RN-066):** `damage:apply` roda a ação `damage` ou `healing` do tipo do ator com `_amount` (metade arredondada para baixo). O mestre aplica em qualquer token; o jogador, só nos dele. O chat mostra só o nome e o valor.
- **Sistemas:**
  - `srd5` 0.1.2: slots, armas corpo a corpo e à distância, armadura (`set ca`), escudo (`add ca`), poção (consome e cura), equipamento, 14 condições, iniciativa `1d20 + @iniciativa` com desempate por Destreza, dano do PJ absorvido primeiro pelos PV temporários.
  - `simple` 1.2.0: dano e cura em `pv`, iniciativa `1d20`, condições sem modificadores e um tipo de item genérico.
- **Web:**
  - rastreador de combate flutuante no canto do mapa e botão ⚔ na barra de ferramentas;
  - aba **Inventário** e seção **Condições e efeitos** na ficha;
  - campo modificado mostra o base editável e o valor final, com as fontes no tooltip;
  - rolagens do chat ganham **Dano**, **½** e **Cura**, aplicados ao token selecionado;
  - anel no token de quem está na vez e ícones das condições acima do token (`displayEffects`: `always`, `hover`, `owner`, `gm`).
- **Testes:** unitários de modificadores, ordem de turnos e marca d'água, e do manifesto; integração em `combat.int.test.ts` e `inventory.int.test.ts`.

**Decisões que mudaram em relação ao plano**

- O rastreador de combate é um painel flutuante sobre o mapa, não uma sétima aba da barra lateral.
- Efeitos do ator valem para ele e para os tokens vinculados; um token não vinculado usa só os próprios efeitos.
- O histórico de itens e efeitos fica no histórico do ator, com os caminhos `@item`, `@item:<nome>`, `@equip:<nome>` e `@effect`.

### Pendências conhecidas

- Mirar tokens (alvos) e aplicar o resultado no alvo: hoje dano e cura vão para o token selecionado.
- Tipos de dano, resistências e vulnerabilidades.
- Auras e modelos de área.
- ~~Itens avulsos e compêndio de itens~~: itens soltos vivem nos compêndios desde o M6. Transferência entre atores continua pendente.
- Efeitos em tempo real não pausam com o jogo.
- Condições sem modificadores numéricos são só marcadores: vantagem, desvantagem e "não pode agir" não são automáticos.

## M6 — Compêndios, diário e import/export (Fases 4, 12 e 15 da spec) ✅

- **Compêndios:** pacotes de conteúdo com licença, autoria e dependências (RN-080…084). A importação guarda a origem e não sobrescreve edições locais.
- **Diário:** diário com visibilidade e associações (RN-090…092), histórico de versões (RN-093) e registro de sessões (RN-094).
- **Import/export:** export e import de campanha em zip com JSON versionado e assets (RN-120…122).
- **Backup:** backup e restore documentados (RN-123).
- **Critério:** o mestre importa uma criatura do compêndio e a usa na cena na hora.

### O que foi entregue

- **Pacotes de conteúdo** (`packs/<id>/pack.json`, formato em `packs/README.md`; `CORE_VERSION = 0.6.0`):
  - `PackRegistry` lê `PACKS_DIR` na subida, como os sistemas: licença, atribuição, autoria, sistema exigido (faixa semver), dependências e estado com motivos;
  - cada entrada (`actor`, `item` ou `document`) é conferida contra os tipos e campos do sistema; uma entrada inválida aparece com o erro e não pode ser importada, sem derrubar o pacote;
  - pacote sem `system` é independente e só aceita documentos (RN-081);
  - imagens em `packs/<id>/images/`, servidas por `GET /packs/:id/images/:file` (nome estrito, sem caminho).
- **`packs/srd5-basico`** (CC-BY-4.0, SRD 5.1, sem arte): 12 criaturas com ataques como itens, 24 itens, 14 magias e um documento com a atribuição.
- **`srd5` 0.1.3:** tipos de item `magia` (círculo, escola, alcance, efeito, teste e "soma o mod.", com ações conjurar, ataque e efeito), `habilidade` e `ataque_criatura`; grupo **Magia** na ficha do PJ (modificador, ataque e CD) e rolagem de dano na ficha de criatura.
- **Compêndios da campanha e biblioteca pessoal (RN-080, RN-082):**
  - tabelas `compendiums` (escopo `campaign` ou `user`) e `compendium_entries` (migração `0007`);
  - quem lê: pacotes só o mestre de uma campanha do mesmo sistema; compêndio da campanha o mestre, e os jogadores se `player_visible` (sem os campos do mestre); biblioteca pessoal só o dono, que importa nas campanhas em que é mestre;
  - **Salvar no compêndio** a partir de um ator, token não vinculado, item ou documento; a imagem vira uma cópia no destino (`assets.campaign_id` nulo = biblioteca pessoal, lida só pelo dono);
  - **Importar** (só o mestre) cria atores com os itens, documentos, ou itens no inventário de um ator.
- **Origem e atualização (RN-083):** a cópia guarda `source` (`pack:<id>/<chave>` ou `compendium:<id>/<entrada>`, hash do conteúdo, nome da fonte). A ficha avisa quando a origem mudou e lista o que seria substituído; atualizar exige confirmação explícita, troca só os campos que a origem define e os itens, e fica no histórico como `@source`.
- **Arrastar para o mapa:** `compendium:actorFor` reaproveita o ator que veio da mesma origem ou importa agora; o cliente cria o token no ponto solto.
- **Diário (RN-090…094):**
  - documentos em Markdown (`documents`, `document_shares`, `document_links`, `document_versions`);
  - visibilidade `gm` (só o mestre e o dono), `all` ou `users` (pessoas escolhidas); documento que o leitor não pode ver nunca sai do servidor, e quem perde o acesso recebe a remoção;
  - o mestre edita tudo; jogadores criam e editam as próprias notas; observadores só leem;
  - links `[texto](vtt:actor|scene|token|doc/ID)` viram associações; ficha e cena mostram as **Notas associadas**;
  - versões: gravações da mesma pessoa em até 10 minutos atualizam a última; até 50 por documento; restaurar cria uma versão nova;
  - sessão é um documento com data, participantes ("preencher com quem está conectado"), eventos, recompensas e pendências; o resumo é o texto.
- **Export/import de campanha (RN-120…122):**
  - `GET /campaigns/:id/export[?chat=1]` (só o mestre) devolve um zip em streaming (`fflate`): `manifest.json` com formato, versão, núcleo, sistema, contagens e `modules: []` reservado para o M7; um JSON por grupo de dados; imagens em `assets/`;
  - participantes saem só como referência (nome e papel), nunca com e-mail; sussurros do chat ficam de fora;
  - `POST /campaigns/import/check` valida sem gravar (formato, versão, sistema instalado, schemas Zod, referências internas) e devolve um relatório; `POST /campaigns/import` cria **sempre uma campanha nova**, com quem importa como dono e mestre;
  - todos os ids são trocados, inclusive os links `vtt:` dos documentos e das versões; imagens vão primeiro ao armazenamento e são apagadas se o banco falhar;
  - limites: `IMPORT_MAX_BYTES` (padrão 500 MB), bytes descompactados, número de entradas, 20 MB por imagem (conferida pelo conteúdo); nomes fora do formato são ignorados.
- **Backup (RN-123):** `docs/backup.md` (produção e dev) e `make backup` / `make restore dir=…` para o ambiente de dev.
- **Web:**
  - abas da barra lateral viram ícones, com o nome da aba ativa como título do painel; abas novas **Diário** e **Compêndios**;
  - compêndios: fonte, filtro por tipo, busca, seleção múltipla, prévia, importar, colocar na cena, adicionar ao inventário; arrastar fichas para o mapa e itens para o inventário de uma ficha aberta; criar, renomear e apagar compêndios;
  - documentos em janelas flutuantes: Markdown com prévia (`marked` + `DOMPurify`, sem HTML cru, imagens só da API, links externos com `noopener`), barra simples, inserir link, visibilidade, histórico com restauração e formulário de sessão;
  - exportar na página da campanha; importar na lista de campanhas (arquivo, relatório, nome, confirmar).
- **Testes:** unitários de pacotes, hash, links e manifesto; integração em `compendium.int.test.ts`, `journal.int.test.ts` e `transfer.int.test.ts`.

**Decisões que mudaram em relação ao plano**

- `compendium:place` virou `compendium:actorFor`: o servidor só garante o ator e o cliente cria o token pelo `token:create` que já existia.
- As notas associadas vêm de `document:notes`, sob demanda, em vez de virem junto com `actor:get` e `scene:get`.
- O `srd5` foi para 0.1.3, não 0.2.0: em 0.x uma minor nova exige confirmação do mestre, e a mudança só acrescenta tipos.
- A verificação de import responde com relatório (erros e avisos) mesmo quando o arquivo nem é um zip; só a importação de fato recusa com 400.

### Pendências conhecidas

- Tabelas de rolagem.
- Jogadores importarem do compêndio (hoje só o mestre importa).
- Espaços de magia e preparação.
- Mostrar um documento na tela dos jogadores.
- Edição colaborativa em tempo real do diário (hoje há escrita otimista com conflito).
- Módulos no export (o campo `modules` está reservado para o M7).
- Cópias de imagem feitas dentro de uma transação que depois falha podem deixar arquivos órfãos no armazenamento.
- Pacotes são lidos só na subida do servidor.

## M7 — Módulos e SDK (Fase 5 da spec)

- API pública versionada (RN-110, RN-115).
- Eventos do núcleo (RN-112, RN-104).
- Manifest com dependências e capacidades, autorizadas pelo admin ou mestre (RN-113, RN-114).
- Módulos de servidor em sandbox (RN-116).
- Macros (RN-100…103).
- **Critério:** um desenvolvedor cria uma extensão sem mudar o núcleo.

## M8 — Ecossistema (Fase 6 da spec)

Catálogo de sistemas, módulos e conteúdo, documentação para desenvolvedores, guia de contribuição, processo de publicação e testes de compatibilidade.
