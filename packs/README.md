# Pacotes de conteúdo

Um pacote é uma pasta `packs/<id>/` com um `pack.json` e, opcionalmente, `images/`. O servidor lê todos na subida (pasta configurável em `PACKS_DIR`). Pacotes são só leitura: o mestre importa entradas para a campanha (RN-082), e a cópia importada guarda a origem para poder ser atualizada depois, sempre com confirmação (RN-083).

## `pack.json`

```json
{
  "id": "meu-pacote",
  "name": { "pt-BR": "Meu pacote", "en": "My pack" },
  "version": "1.0.0",
  "minPlatformVersion": "0.6.0",
  "license": "CC-BY-4.0",
  "attribution": "Texto de atribuição exigido pela licença",
  "authors": ["Quem fez"],
  "system": { "id": "srd5", "version": ">=0.1.3 <1.0.0" },
  "dependencies": [],
  "entries": []
}
```

- `system` diz para qual sistema é o conteúdo. Sem `system`, o pacote é independente e só pode ter documentos (RN-081).
- `dependencies` lista outros pacotes necessários (`id` e faixa de versões).
- `license` e `attribution` aparecem para o mestre na lista de fontes (RN-084).

## Entradas

Toda entrada tem `key` (estável: é a referência da origem; não troque depois de publicar), `name`, `kind` e, opcionalmente, `folder` (ex.: `Magias/1º círculo`) e `image` (arquivo em `images/`, png, jpg ou webp).

```json
{ "key": "goblin", "name": "Goblin", "folder": "Criaturas", "kind": "actor", "type": "npc",
  "data": { "ca": 15, "pv_npc.value": 7, "pv_npc.max": 7 },
  "items": [{ "type": "ataque_criatura", "name": "Cimitarra", "data": { "bonus_ataque": 4, "dano": "1d6+2" } }] }

{ "key": "adaga", "name": "Adaga", "kind": "item", "type": "arma", "data": { "dano": "1d4" }, "quantity": 1 }

{ "key": "sobre", "name": "Sobre", "kind": "document", "content": "# Markdown" }
```

- `type` e as chaves de `data` são os tipos e campos do sistema (recursos como `pv.value`/`pv.max`). Campos calculados não são aceitos.
- Uma entrada inválida não derruba o pacote: aparece com o erro e não pode ser importada.

## Pacotes incluídos

- `srd5-basico`: 12 criaturas, 24 itens, 14 magias e um documento do SRD 5.1 (CC-BY-4.0), sem arte.
