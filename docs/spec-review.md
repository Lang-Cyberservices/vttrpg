# Revisão da spec (`spec/vttRpg.pdf` v1.0)

A spec é o ponto de partida, não uma regra fixa. Este documento registra as mudanças propostas e o motivo de cada uma. Quando uma proposta for aceita, a spec deve ser atualizada (ou este arquivo passa a valer como adendo).

## 1. Unificar Personagem e Ator; token vinculado ou não vinculado

A spec separa **Personagem** (dados persistentes), **Ator** (entidade usada na sessão) e **Token** (representação visual). Na prática, Personagem e Ator descrevem a mesma coisa e a divisão gera ambiguidade. Por exemplo: ao duplicar um NPC, o que é copiado?

**Proposta:**

- `Actor` é a entidade persistente, com `type` definido pelo sistema: `pc`, `npc`, `creature`, `vehicle`… (RN-024).
- `Token` é a instância numa cena e aponta para um Actor. Ele pode ser:
  - **vinculado**: lê e escreve os dados do Actor. É o caso dos PJs e dos NPCs únicos.
  - **não vinculado**: guarda um _delta_ sobre o Actor base, para 10 goblins com HP próprio sem 10 fichas.
- `Item` é uma entidade embutida num Actor ou solta num compêndio.

Isso resolve RN-037 (remover o token não apaga o personagem), RN-038 (duplicação) e o critério da Fase 4 (importar uma criatura do compêndio e usar na cena) sem criar uma ficha por cópia.

Também é preciso corrigir a tabela de entidades da seção 2. Hoje “Ficha” aparece como “representação visual de um ator na cena”, mas essa é a definição de **Token**. A ficha é a _interface_ de edição dos dados do Actor.

## 2. Posse por níveis e visibilidade por campo

RN-003…005 citam controle compartilhado e visibilidade independente sem definir o modelo. **Proposta:**

- **Posse por ator e usuário em quatro níveis:**
  - _Nenhum_: não vê;
  - _Limitado_: vê nome e imagem;
  - _Observador_: vê a ficha;
  - _Dono_: edita e controla o token.
- O mestre é sempre Dono. O papel _observador_ da campanha nunca passa de Observador. Já implementado em `packages/shared/src/roles.ts`.
- **Visibilidade por campo** declarada no schema do sistema, como a posse mínima para ver o campo: `limited` (quem vê o ator, inclusive nas barras do token), `observer` (quem vê a ficha), `owner` ou `gm`. O servidor **projeta** os dados por espectador antes de enviar, então o cliente nunca recebe o que não pode ver (RN-006). Ninguém escreve num campo que não pode ver. Implementado no M2 (`packages/shared/src/sheet.ts`).

## 3. Concorrência e histórico

RNF-005 e RN-004 pedem que alterações inconsistentes sejam impedidas. **Proposta:**

- Coluna `version` com escrita otimista em todo agregado editável.
- Edições enviadas como operações de patch.
- Em conflito, o servidor rejeita e reenvia o estado atual.
- Uma tabela `change_log` com usuário, data, campo, valor anterior e valor novo cobre RN-036 e RN-093.

## 4. Sistemas: primeiro dados, código depois

RN-020…026 e RN-100…104 podem levar a pensar em “sistema = código”. **Proposta:**

- O sistema é, antes de tudo, um **pacote de dados**:
  - manifest (RN-021);
  - schema dos atores e itens;
  - fórmulas (`packages/formula`, sem `eval`);
  - layout declarativo de ficha (abas, grupos e campos, RN-032);
  - **ações declarativas**: rolar, aplicar dano, curar, consumir item, aplicar condição, mostrar mensagem. Isso cobre RN-102 sem script.
- JS opcional no cliente para fichas customizadas.
- Scripts no **servidor** só em P2, dentro de sandbox (QuickJS ou isolated-vm) e com permissões por capacidade (RN-114, RN-116).

## 5. Lacunas a incluir

| Tema                                                | Por quê                                                                         | Prioridade sugerida |
| --------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------- |
| **Chat** (mensagens, sussurros, cartões de rolagem) | RN-130 cita “bate-papo”, mas não há regra própria. É onde as rolagens aparecem. | P0                  |
| Régua, _ping_ no mapa                               | Básico para jogar com mapa.                                                     | P0                  |
| Templates de área (cone, esfera, linha)             | Magias e efeitos em área.                                                       | P1                  |
| Upload de assets com cota                           | Necessário para o serviço central.                                              | P0 (cota P1)        |
| Recuperação de senha e verificação de e-mail        | Serviço central.                                                                | P1                  |
| Rate limiting e proteção contra abuso               | Serviço central.                                                                | P1                  |
| LGPD: exportar e excluir a própria conta            | Serviço central com usuários de terceiros.                                      | P1                  |
| Áudio/playlists                                     | Recurso comum em VTTs.                                                          | P2                  |

## 6. Reordenar o MVP

As fases da spec começam por personagens (Fase 1) antes de existir uma mesa utilizável. **Proposta:** colocar antes uma **mesa jogável mínima** (marco M1 em `docs/roadmap.md`) com mapa, tokens, chat e dados. Assim dá para jogar com os amigos cedo e validar o tempo real antes de construir a camada de sistemas.

## 7. Licença do projeto

A seção 23 trata da licença do PlanarAlly, mas não da licença do **código novo**. As opções:

- **MIT**: máxima adoção, mas permite que terceiros ofereçam o serviço fechado.
- **AGPL-3.0**: quem hospedar uma versão modificada como serviço precisa publicar as mudanças, o que protege o serviço central.

**Decidido (M4): AGPL-3.0-or-later.** O motor de visão portado do PlanarAlly deriva do CGAL (GPL-3.0-or-later), o que exige uma licença compatível com a GPL v3; ver [ADR 0002](adr/0002-licenca-e-motor-de-visao.md). Arquivos portados mantêm o aviso MIT do PlanarAlly e o crédito ao CGAL (`THIRD_PARTY_NOTICES.md`). Conteúdo de exemplo só sob licença aberta, como o SRD 5.1 (CC-BY-4.0). Tormenta20 ou outros conteúdos proprietários só com permissão: o _motor_ de regras de um sistema pode existir, mas não os textos e tabelas do livro.

## 8. Erros de digitação e itens truncados no PDF

| Onde     | Está                                 | Deveria ser                                    |
| -------- | ------------------------------------ | ---------------------------------------------- |
| RN-023   | Classe de caverna                    | Classe de Armadura                             |
| RN-024   | tipos de operadores                  | tipos de atores                                |
| RN-024   | Criação / Companheiro -Veículo       | Criatura / Companheiro / Veículo               |
| RN-062   | Participantes populares              | Adicionar e remover participantes              |
| RN-064   | Os efeitos poderão ser adquiridos em | Os efeitos poderão ter duração em              |
| Seção 10 | Mapas, jantares e fichas             | Mapas, cenas e tokens                          |
| RN-071   | Associação de oradores               | Associação de atores                           |
| RN-076   | restrições de negociação             | restrições de movimentação                     |
| RN-111   | custos de .                          | (truncado; provavelmente “Módulos de sistema”) |
| Fase 2   | `) de atributos.` / `de itens.`      | Definições de atributos / Definições de itens  |
| Fase 5   | SDK de. / Cultivar de.               | SDK de módulos / Catálogo de módulos (?)       |
| Fase 6   | Catálogo de. / Guia de.              | Catálogo de módulos / Guia de contribuição (?) |
| Seção 20 | Sistema de RPG emocionante / SDK de  | Sistema de RPG plugável / SDK de módulos       |
| Seção 21 | Critérios de qualidade e acessíveis  | Critérios de qualidade e aceite                |
