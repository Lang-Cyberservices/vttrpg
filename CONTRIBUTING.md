# Como contribuir

Obrigado por querer ajudar. Há dois jeitos de contribuir, e só o primeiro mexe neste repositório:

1. **No núcleo** (servidor, cliente, pacotes `@vttrpg/*`): correções, recursos do roteiro, traduções e documentação. Entra por pull request aqui.
2. **No ecossistema** (sistemas de RPG, módulos e pacotes de conteúdo): **não precisa mexer no núcleo**. Você publica o seu pacote e o envia para um catálogo; veja [docs/publishing.md](docs/publishing.md).

## Preparar o ambiente

Requisitos: Node.js 24, Docker com Compose v2 e GNU Make. Use **npm** (workspaces), não pnpm nem yarn.

```bash
make install      # dependências + .env
make up           # MariaDB, Redis, MinIO e Mailpit (só para dev)
make migrate
make dev          # servidor + web em http://localhost:5180
make admin email=voce@exemplo.com   # depois de criar sua conta: vira administrador
```

`make check` roda lint, typecheck e todos os testes; é o que precisa passar antes de abrir o pull request. `make test-unit` roda sem Docker.

## Convenções

- **TypeScript estrito** em todo lugar; `make lint` (ESLint) e `make format` (Prettier) sem erros.
- **Textos da interface** sempre pelo vue-i18n, em `pt-BR` **e** `en` (`apps/web/src/i18n/locales/`). Nada de texto fixo no template.
- **Toda regra é conferida no servidor.** A interface só esconde; quem autoriza é o servidor.
- **Banco:** mudou `apps/server/src/db/schema.ts`? Gere a migração com `make migrate-generate name=descricao` e inclua no commit. Mudanças incompatíveis precisam de estratégia de atualização.
- **API pública** (`PUBLIC_API`, eventos, objetos `vtt`): segue versionamento semântico e toda mudança entra em [docs/api/CHANGELOG.md](docs/api/CHANGELOG.md). Uma mudança incompatível exige nova major de `API_VERSION`.
- **Núcleo:** `CORE_VERSION` (`packages/shared/src/systems.ts`) sobe a minor a cada marco; sistemas, módulos e pacotes declaram o mínimo que exigem.
- **Referências à spec:** cite as regras (`RN-xxx`, `RNF-xxx`) nos comentários e no pull request quando o código implementar uma delas.
- **Dependências novas** só com motivo; depois do `npm install`, confira o que mudou em `package.json` e `package-lock.json`.
- **Commits** em português, no imperativo e com prefixo: `feat:`, `fix:`, `docs:`, `test:`, `refactor:` ou `chore:`.

## Antes de pedir revisão

Uma mudança está pronta quando (seção 21 da spec):

- [ ] o comportamento está documentado, para quem usa e para quem desenvolve;
- [ ] respeita as regras de autorização (posse, papel, visibilidade);
- [ ] persiste no banco, com migração se preciso;
- [ ] funciona com vários participantes conectados, quando se aplica;
- [ ] tem testes automatizados (unitários em `*/test/*.test.ts`, integração em `*.int.test.ts`);
- [ ] não quebra nada que já existe (`make check` passa, inclusive o `compat.test.ts`, que verifica todos os pacotes do repositório);
- [ ] os textos novos estão traduzidos em pt-BR e en.

No pull request, diga: requisitos atendidos, arquivos principais, migrações criadas, testes executados, limitações conhecidas e riscos de compatibilidade.

## Sistemas, módulos e conteúdo

- **Sistema de RPG:** [systems/README.md](systems/README.md)
- **Pacote de conteúdo:** [packs/README.md](packs/README.md)
- **Módulo:** [docs/modules.md](docs/modules.md)
- **Visão geral para desenvolvedores:** [docs/developers.md](docs/developers.md)
- **Empacotar e publicar:** [docs/publishing.md](docs/publishing.md)

Exemplos que vêm no repositório (`systems/`, `modules/`, `packs/` e `catalog/packages/`) fazem parte dos testes: se você mudar o núcleo e um deles parar de passar no `check`, o teste de compatibilidade falha.

## Licenças

O código é AGPL-3.0-or-later. Ao contribuir com o núcleo, você concorda em licenciar sua contribuição assim.

Sistemas, módulos e conteúdos têm licença própria, declarada no manifesto. **Não publique texto, arte ou regras de terceiros sem permissão**: use material com licença aberta (como o SRD 5.1 sob CC-BY-4.0) e inclua a atribuição exigida em `attribution`.
