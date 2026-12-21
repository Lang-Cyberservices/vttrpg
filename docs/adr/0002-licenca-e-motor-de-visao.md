# ADR 0002 — Licença AGPL-3.0 e motor de visão portado do PlanarAlly

- **Status:** aceita
- **Data:** 2026-12-21

## Contexto

O marco M4 (RN-073) pede paredes, portas, luzes e visão dinâmica, e o servidor precisa usar a mesma regra para decidir quais tokens cada jogador recebe. O ADR 0001 previa portar o motor de visão do PlanarAlly (MIT).

Ao auditar `client/src/game/vision` (commit `8b929895`), vimos que `triag.ts`, `tds.ts` e `cdt.ts` são traduções linha a linha dos cabeçalhos C++ do CGAL `Triangulation_2` e `Triangulation_data_structure_2`. Esses cabeçalhos são `GPL-3.0-or-later OR LicenseRef-Commercial` (© 1997-2010 INRIA Sophia-Antipolis). O aviso MIT do PlanarAlly não muda isso: o código portado é obra derivada de código GPL.

A licença do código próprio ainda estava pendente (`docs/spec-review.md` §7).

Alternativas consideradas:

1. **Escrever um motor próprio** (lançamento de raios contra os segmentos): sem dívida de licença, mas é mais lento com muitas paredes e precisaria ser validado do zero.
2. **Portar o motor do PlanarAlly e adotar uma licença compatível com a GPL v3**: algoritmo testado em produção, com desempenho conhecido (triangulação de Delaunay com restrições e expansão triangular).

## Decisão

- Portamos o motor do PlanarAlly para o pacote `@vttrpg/vision` (`packages/vision/src/pa/`), com cabeçalho de origem em cada arquivo e a lista em `THIRD_PARTY_NOTICES.md`.
- O projeto inteiro passa a ser **AGPL-3.0-or-later**:
  - pode ser combinado com código GPL-3.0 (seção 13 de ambas);
  - protege o serviço central, porque quem hospedar uma versão modificada precisa publicar as mudanças.
- O código próprio do pacote fica fora de `pa/`:
  - `world.ts`: monta o CDT por andar;
  - `sight.ts`: regra de visibilidade;
  - `movement.ts`;
  - `geometry.ts`.
- Os arquivos portados mudam o mínimo possível, para facilitar comparar com o upstream.
- `pa/` fica fora do Prettier e tem exceções de lint pontuais, para preservar o diff contra a origem.

## Consequências

- `LICENSE` traz o texto da AGPL v3; todos os `package.json` declaram `AGPL-3.0-or-later`.
- Contribuições externas entram sob a mesma licença.
- Sistemas e módulos de terceiros carregados como **dados** (JSON) não são obra derivada do motor. A questão de código de módulos com sandbox (M7) será revista quando chegarmos lá.
- **Reconstrução do CDT:** o CDT é refeito por inteiro quando as paredes de um andar mudam, e um cache LRU reaproveita triangulações iguais. A versão incremental do PlanarAlly (`iterative.ts`) fica como pendência.
- **Mesmo código nos dois lados:** o servidor usa a regra para filtrar tokens, e o cliente usa o mesmo pacote para desenhar a escuridão. Assim, o que se vê bate com o que se recebe.
