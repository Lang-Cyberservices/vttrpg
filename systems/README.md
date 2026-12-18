# Sistemas de RPG

Cada sistema será um pacote de **dados** (manifest, schema de atores e itens, fórmulas, layout de ficha e ações declarativas), com JS opcional no cliente para fichas customizadas. Ver `docs/spec-review.md` §4 e o marco M3 em `docs/roadmap.md`.

Previstos:

- `simple`: atributos livres definidos pelo mestre (M2, pronto). O schema fica por campanha na tabela `system_configs`; regras em `packages/shared/src/sheet.ts`
- `srd5`: subset do SRD 5.1, CC-BY-4.0 (M3)
