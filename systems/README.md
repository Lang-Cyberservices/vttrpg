# Sistemas de RPG

Cada sistema é uma pasta com um `system.json`: só **dados**, nenhum código executável. O servidor lê esta pasta (ou `SYSTEMS_DIR`) na subida e valida cada manifesto com `SystemManifestSchema` (`packages/shared/src/systems.ts`). Um manifesto com erro aparece em `GET /systems` com o motivo e não pode ser usado.

Incluídos:

- `simple`: campos livres definidos pelo mestre em cada campanha (`customizableFields: true`).
- `srd5`: recorte do SRD 5.1, CC-BY-4.0. Exemplo completo de layout e ações; ver `srd5/README.md`.

## Formato do `system.json`

| Chave                    | O que é                                                                                                                                                                                                                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                     | igual ao nome da pasta (`a-z`, `0-9`, `-`)                                                                                                                                                                                                                                          |
| `name`, `description`    | texto, ou um por idioma: `{ "pt-BR": "…", "en": "…" }`                                                                                                                                                                                                                              |
| `version`                | semver `x.y.z`; mudar a major exige confirmação do mestre nas campanhas que usam o sistema                                                                                                                                                                                          |
| `minPlatformVersion`     | versão mínima do núcleo (mesma major)                                                                                                                                                                                                                                               |
| `license`, `attribution` | licença do conteúdo e o texto de atribuição exigido                                                                                                                                                                                                                                 |
| `dependencies`           | `[{ "id": "outro", "version": "^1.0.0" }]`                                                                                                                                                                                                                                          |
| `fields`                 | catálogo de campos: `number`, `resource`, `text`, `boolean`, com `formula`/`maxFormula`, `default` e `visibility` (`limited`, `observer`, `owner`, `gm`)                                                                                                                            |
| `actorTypes`             | tipos de ator: `fields` usados, `sheet` (layout), `actions` extras, `defaultLink`, `defaultOwnership`, `playerCreatable`, `tokenVision` (`{ "enabled": true, "range": 18 }`: tokens novos desse tipo enxergam; `range` é visão no escuro em unidades da cena, desde o núcleo 0.4.0) |
| `itemTypes`              | tipos de item (os itens chegam no M5)                                                                                                                                                                                                                                               |
| `actions`                | ações declarativas, com passos `roll`, `modify` e `message`                                                                                                                                                                                                                         |
| `settings`               | configurações que o mestre ajusta por campanha (`_cfg.<chave>` nas fórmulas das ações)                                                                                                                                                                                              |
| `customizableFields`     | o mestre redefine os campos por campanha (só o `simple`)                                                                                                                                                                                                                            |

**Layout da ficha:** `sheet.tabs[].groups[]` com `label`, `columns` (1 a 4) e `entries`. Cada entrada é a chave de um campo, `{ "field", "sub", "toggle", "roll" }` (valor secundário, caixa sim/não e ação ao clicar no rótulo) ou `{ "action" }` (botão).

**Ações:** passos em ordem. `{ "type": "roll", "formula": "1d20 + @for_mod" }` rola com valores da ficha (o total vira `_roll`); `{ "type": "modify", "path": "pv.value", "op": "add", "value": "_roll", "max": "pv.max" }` altera um número; `{ "type": "message", "text": "{name} descansa." }` escreve no chat.

Para criar um sistema, copie `simple/` ou `srd5/`, troque o `id` e reinicie o servidor.
