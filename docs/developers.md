# Para desenvolvedores

O núcleo fornece as ferramentas; cada sistema de RPG define as regras; os módulos expandem as funcionalidades; o conteúdo vem em pacotes. Nada disso exige mudar o núcleo.

| Quero…                                       | Faço um…           | Guia                                       |
| -------------------------------------------- | ------------------ | ------------------------------------------ |
| Fichas, atributos, ações e regras de um jogo | sistema            | [systems/README.md](../systems/README.md)  |
| Criaturas, itens, magias e textos prontos    | pacote de conteúdo | [packs/README.md](../packs/README.md)      |
| Reagir a eventos, painéis, integrações       | módulo             | [modules.md](modules.md)                   |
| Automatizar ações na mesa                    | macro              | [modules.md](modules.md#macros-com-script) |
| Ferramenta externa (bot, planilha)           | cliente da API     | [api/v1.md](api/v1.md)                     |
| Distribuir o que fiz                         | publicação         | [publishing.md](publishing.md)             |

## Peças

- **Manifestos** são JSON validados por schemas Zod em `packages/shared/src/` (`systems.ts`, `compendium.ts`, `modules.ts`, `packages.ts`). As mensagens de erro do servidor e da CLI apontam o campo.
- **Versões:** o núcleo (`CORE_VERSION`, hoje 0.8.0) e a API pública (`API_VERSION`, 1.0.0) seguem versionamento semântico. Todo pacote declara `minPlatformVersion`; módulos também declaram `apiVersion` (faixa). Mudanças da API em [api/CHANGELOG.md](api/CHANGELOG.md).
- **Tipos:** `packages/sdk` (`@vttrpg/sdk`) traz os tipos do manifesto, dos eventos, das chamadas e dos objetos `vtt`.
- **CLI:** `npm run -s vttrpg -- <comando>` verifica, empacota e monta catálogos ([publishing.md](publishing.md#cli-vttrpg)).

## Fluxo de trabalho

1. Crie a pasta em `systems/`, `packs/` ou `modules/` de um ambiente de desenvolvimento (ou use uma pasta qualquer e a CLI).
2. Rode `npm run -s vttrpg -- check <pasta>` a cada mudança: é o mesmo teste que o catálogo e o servidor aplicam.
3. Reinicie o servidor para ver uma pasta nova, ou empacote e envie pela página **Administração** (sem reiniciar).
4. Teste na mesa: a aba **Módulos** mostra estado, erros e o registro de um módulo; a página da campanha mostra o sistema.
5. Empacote com `vttrpg pack` e publique ([publishing.md](publishing.md)).

## Garantias que o núcleo dá

- Um sistema, módulo ou pacote com problema aparece com o motivo e não derruba o servidor nem os outros.
- Código de módulo roda isolado (QuickJS/WASM), só com as capacidades que o mestre aprovou, com limites de memória, CPU e tempo.
- Uma atualização incompatível nunca é aplicada sozinha: o administrador vê o motivo; nas campanhas, o mestre confirma a versão nova do sistema e reaprova capacidades novas de um módulo.
- Conteúdo importado guarda a origem e só é atualizado com confirmação.
