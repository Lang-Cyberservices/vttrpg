# Catálogo

Esta pasta tem duas coisas:

- **`packages/`**: pacotes de exemplo que existem só no catálogo (não vêm embutidos no servidor), para testar a instalação pela página **Administração**. Hoje: `lembrete-iniciativa`, um módulo que escreve um lembrete no chat quando um combate começa.
- **`build-dev.sh`** (`make catalog`): empacota os pacotes do repositório (`systems/`, `modules/`, `packs/`) e os de `packages/` em `dist/` (ignorado pelo git) e gera `dist/index.json`. Use `CATALOG_URLS=file:///caminho/do/repo/catalog/dist/index.json` no `.env`.

Os pacotes daqui também passam pelo teste de compatibilidade do repositório (`apps/server/test/compat.test.ts`).

## Modelo de repositório de catálogo

Um catálogo público é um repositório git separado, com esta estrutura:

```
entries/
  system/<id>.json     uma entrada por pacote (CatalogPackage), com todas as versões
  module/<id>.json
  pack/<id>.json
index.json             gerado; não edite à mão
.github/workflows/ci.yml
```

O CI, a cada pull request e a cada merge:

```bash
npm run -s vttrpg -- catalog build entries --out index.json --name "Catálogo da comunidade"
npm run -s vttrpg -- catalog check index.json
```

Depois do merge, publique `index.json` num endereço https estável (GitHub Pages, por exemplo). Esse é o endereço que os administradores colocam em `CATALOG_URLS`.

O processo de publicação e a lista de revisão estão em [docs/publishing.md](../docs/publishing.md).
