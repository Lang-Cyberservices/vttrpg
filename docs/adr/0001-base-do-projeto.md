# ADR 0001 — Base do projeto: começar do zero, portando partes do PlanarAlly

- **Status:** aceita (o banco MySQL foi trocado por MariaDB no ADR 0003)
- **Data:** 2026-12-18

## Contexto

A spec (`spec/vttRpg.pdf`) propõe evoluir o [PlanarAlly](https://github.com/Kruptein/PlanarAlly) até virar um VTT modular no estilo Foundry. Os requisitos centrais são estes:

- sistemas de RPG plugáveis (RN-020…026);
- fichas dinâmicas definidas pelo sistema (RN-030…038);
- rolagem autoritativa no servidor (RN-056);
- compêndios, módulos com eventos e sandbox (RN-080…116);
- persistência em MySQL;
- auto-hospedagem e serviço central.

Auditamos o PlanarAlly v2026.2.0, com último commit em 10/12/2026.

| Aspecto               | O que encontramos                                                                                                                                                                                                                        | Impacto                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Persistência          | Só SQLite (`SqliteExtDatabase`, `synchronous=0`). As migrações são SQL cru de SQLite num único `server/src/save.py` (1103 linhas, `SAVE_VERSION = 126`, 27 recriações de tabela). O export/import de campanha copia o arquivo `.sqlite`. | Trocar para MySQL obriga a reescrever as migrações e o export/import.               |
| Personagem            | `Character` é uma FK única para `Shape` e exige um `AssetRect`.                                                                                                                                                                          | É o inverso do que a spec pede: um ator persistente independente do token (RN-037). |
| Fichas                | Há `Tracker`, `Aura` e `ShapeCustomData` tipado, mas nenhuma ficha com schema definido pelo sistema.                                                                                                                                     | A camada de sistemas teria de ser construída do zero de qualquer forma.             |
| Mods                  | `@planarally/mod-api` 0.8, carregado com `import()` dinâmico no cliente, sem sandbox e sem código no servidor.                                                                                                                           | Não há lugar para regras e validação no servidor.                                   |
| Dados                 | A rolagem é feita no cliente; o servidor só repassa o resultado.                                                                                                                                                                         | Contraria RN-056.                                                                   |
| Concorrência e escala | Processo único, estado em memória e peewee síncrono dentro de handlers async (bloqueia o loop).                                                                                                                                          | Não escala horizontalmente; arrisca latência.                                       |
| Testes                | O servidor não tem nenhum; o cliente tem 9 arquivos Vitest.                                                                                                                                                                              | Refatorar a fundo ~77 mil linhas sem rede de proteção é arriscado.                  |
| Linguagem             | Backend em Python 3.13 com aiohttp.                                                                                                                                                                                                      | A escolha do projeto é TypeScript nos dois lados.                                   |

## Decisão

Começar um código novo em **TypeScript** (Node no servidor e Vue 3 no cliente), com MySQL desde o primeiro dia. O PlanarAlly fica como **referência e fonte de código portável**, já que é licenciado em MIT:

- o algoritmo de visão e luz por triangulação (`client/src/game/vision`), a ser portado no marco M4;
- o modelo de posse por shape (edit/move/vision);
- floors e layers;
- o design do mod-api: DataBlocks com controle de acesso, custom data tipado, `dice.simplify` com `{attr}` e registro de compêndio.

Todo arquivo portado mantém o aviso de copyright e licença MIT e é listado em `THIRD_PARTY_NOTICES.md`.

## Consequências

- **(+)** O modelo de dados (Actor, Token e Item) nasce centrado no que a spec considera mais importante: sistemas, fichas e módulos.
- **(+)** É uma só linguagem: o motor de dados e o de fórmulas rodam iguais no servidor (autoritativo) e no cliente (prévia), e os módulos da comunidade são escritos em TS/JS.
- **(+)** Os testes existem desde o início (RNF-008), com MySQL real nos testes de integração.
- **(−)** Abrimos mão, por enquanto, do motor de mapa maduro do PlanarAlly. O M1 entrega um mapa mais simples (imagem, grade, tokens e névoa manual), e a visão dinâmica só chega no M4.
- **(−)** Melhorias futuras do PlanarAlly não chegam automaticamente; acompanhar o changelog do upstream fica como tarefa periódica.

## Alternativas consideradas

- **Forkar o PlanarAlly.** Só compensaria se o foco fosse um VTT de mapa com regras leves. Para a spec, seria preciso refazer a persistência, o modelo de personagem, a camada de extensão e a rolagem: a maior parte do backend e o centro do frontend.
- **Outros VTTs abertos.** O MapTool é em Java/desktop. O Owlbear Rodeo legacy é focado em mapa, sem sistemas. O Foundry é proprietário. Nenhum tem uma base melhor para os requisitos de sistemas plugáveis.
