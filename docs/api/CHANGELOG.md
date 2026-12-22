# API pública: mudanças

A API pública (chamadas, eventos e objetos `vtt`) segue versionamento semântico (RN-115). `apiVersion` no manifesto do módulo é uma faixa (`^1.0.0`); um núcleo com API fora da faixa deixa o módulo incompatível.

- **Major:** remove ou muda o significado de uma chamada, de um evento ou de um campo.
- **Minor:** acrescenta chamadas, eventos, campos ou capacidades.
- **Patch:** corrige sem mudar o contrato.

## 1.0.0 (núcleo 0.7.0)

Primeira versão.

- 14 chamadas: `actors.list`, `actors.get`, `actors.create`, `actors.update`, `sheet.update`, `tokens.get`, `tokens.update`, `chat.send`, `dice.roll`, `combat.get`, `actions.run`, `items.use`, `damage.apply`, `effects.add`.
- 14 eventos: `actor.created`, `actor.updated`, `actor.deleted`, `token.created`, `token.moved`, `token.deleted`, `roll.made`, `chat.message`, `combat.started`, `combat.turn`, `combat.ended`, `item.used`, `effect.added`, `effect.removed`.
- 11 capacidades: `actors:read`, `actors:write`, `tokens:read`, `tokens:write`, `chat:write`, `dice`, `combat:read`, `actions`, `effects:write`, `store`, `net`.
- Escopos de token: `read`, `write`, `chat`.
- HTTP: `/v1`, `/v1/me`, `/v1/campaigns`, `/v1/campaigns/:id/call/:nome`, `/v1/campaigns/:id/events` (SSE).
