# Escrevendo módulos

Um módulo estende a mesa sem mudar o núcleo: escreve no chat quando algo acontece, mostra um painel, traz conteúdo pronto ou fala com um serviço externo. Os exemplos em `modules/` cobrem os casos comuns:

| Módulo            | Mostra                                                                   |
| ----------------- | ------------------------------------------------------------------------ |
| `anunciar-turno`  | código de servidor ouvindo `combat.turn`, configurações e rede (webhook) |
| `painel-criticos` | servidor que guarda dados (`store`) e um painel que os mostra            |
| `tabelas-exemplo` | módulo só de conteúdo (um pacote de documentos)                          |

## Estrutura

```
modules/meu-modulo/
  module.json        manifesto (obrigatório)
  server.js          código de servidor (opcional)
  ui/painel.html     painéis (opcional)
  packs/meu-pacote/  pacotes de conteúdo (opcional, formato em packs/README.md)
```

O servidor lê `MODULES_DIR` (padrão: `modules/` do repositório) na subida. Para instalar sem reiniciar, o administrador envia o zip ou instala de um catálogo na página **Administração** ([admin.md](admin.md)); copiar a pasta para `MODULES_DIR` também funciona, com reinício. Cada campanha ativa os módulos que quer, na aba **Módulos** da mesa (só o mestre).

## Manifesto

```json
{
  "id": "meu-modulo",
  "name": { "pt-BR": "Meu módulo", "en": "My module" },
  "description": { "pt-BR": "O que ele faz." },
  "version": "1.0.0",
  "apiVersion": "^1.0.0",
  "minPlatformVersion": "0.7.0",
  "license": "MIT",
  "authors": ["Quem fez"],
  "kinds": ["gm-tool"],
  "dependencies": [{ "id": "outro-modulo", "version": "^1.0.0" }],
  "systems": [{ "id": "srd5", "version": ">=0.1.4 <1.0.0" }],
  "capabilities": [
    { "id": "chat:write", "reason": { "pt-BR": "Escrever o resumo no chat." } },
    { "id": "net", "reason": { "pt-BR": "Avisar o Discord." }, "hosts": ["discord.com"] }
  ],
  "settings": [{ "key": "webhook", "type": "url", "label": { "pt-BR": "Webhook" }, "default": "" }],
  "server": "server.js",
  "panels": [
    { "id": "placar", "label": { "pt-BR": "Placar" }, "icon": "🎯", "entry": "ui/placar.html" }
  ],
  "packs": ["packs/meu-pacote"]
}
```

- **`id`** é igual ao nome da pasta (minúsculas, números e hífen).
- **`apiVersion`** é a faixa da API pública que o código usa. Um núcleo com API fora da faixa deixa o módulo `incompatible`.
- **`kinds`**: `interface`, `integration`, `content`, `gm-tool`, `system` (RN-111). Só informam a quem instala.
- **`dependencies`**: outros módulos, que precisam estar ativos antes (RN-113).
- **`systems`**: ausente, o módulo vale para qualquer sistema.
- **`settings`**: `text`, `number`, `boolean` ou `url` (só https). O mestre edita; o código lê em `vtt.settings`.
- **`panels`**: até 5, cada um um `.html` dentro da pasta; `gmOnly: true` esconde dos jogadores.

### Capacidades (RN-114)

O mestre aprova a lista inteira ao ativar, vendo cada `reason`. Uma versão nova que pede mais deixa o módulo parado até nova aprovação.

| Capacidade      | Libera                                           |
| --------------- | ------------------------------------------------ |
| `actors:read`   | `actors.list`, `actors.get`                      |
| `actors:write`  | `actors.create`, `actors.update`, `sheet.update` |
| `tokens:read`   | `tokens.get`                                     |
| `tokens:write`  | `tokens.update`                                  |
| `chat:write`    | `chat.send`                                      |
| `dice`          | `dice.roll`                                      |
| `combat:read`   | `combat.get`                                     |
| `actions`       | `actions.run`, `items.use`, `damage.apply`       |
| `effects:write` | `effects.add`                                    |
| `store`         | `vtt.store` (até 1 MB por campanha)              |
| `net`           | `vtt.net.fetch` para os `hosts` listados         |

## Código de servidor

`server.js` roda isolado em QuickJS (WASM), uma instância por campanha, criada no primeiro evento que o módulo escuta. Não há `require`, `import`, `process`, `fetch` nem disco: só o objeto `vtt` e `console`.

```js
// @ts-check
/// <reference types="@vttrpg/sdk" />
vtt.on('combat.turn', async (e) => {
  if (!e.name || e.hidden) return; // não revele combatentes ocultos
  await vtt.api('chat.send', { text: `Vez de ${e.name}` });
});
```

| `vtt`                      | O quê                                                          |
| -------------------------- | -------------------------------------------------------------- |
| `vtt.on(evento, fn)`       | registra um ouvinte; os eventos de uma campanha chegam em fila |
| `vtt.api(nome, dados)`     | chama a API pública; age **como o mestre que ativou** o módulo |
| `vtt.store.get/set(chave)` | dados do módulo na campanha (JSON; `null` apaga)               |
| `vtt.net.fetch(url, opts)` | `{ status, headers, body }`; só https, hosts do manifesto      |
| `vtt.settings`             | configurações da campanha                                      |
| `console.log/warn/error`   | vai para o **Registro** do módulo (últimas 200 linhas)         |

**Limites:** 32 MB de memória, 100 ms de CPU por entrada no código (cada evento e cada retorno de `await`), 5 s por chamada ao servidor, 20 chamadas pendentes, pilha de 512 KB. Quem estoura é interrompido; 5 falhas seguidas pausam o módulo na campanha, com o motivo.

**Rede:** só `https` na porta 443, para os hosts do manifesto (`*.exemplo.com` cobre subdomínios, não o domínio). Nada de IP literal ou endereço interno (conferido depois do DNS), credenciais na URL ou redirecionamento seguido. Prazo de 5 s, 64 KB de envio e 256 KB de resposta.

**Eventos encadeados:** o que o módulo faz pode gerar novos eventos, que ele também recebe. A cadeia para no terceiro nível.

## Eventos

Todos chegam com `campaignId` e `at` (ISO). O módulo vê o que o mestre que o ativou veria: sussurros entre outras pessoas não chegam.

| Evento           | Dados                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------- |
| `actor.created`  | `actorId`, `name`, `type`                                                                   |
| `actor.updated`  | `actorId`, `tokenId` (token não vinculado) e `paths` alterados                              |
| `actor.deleted`  | `actorId`                                                                                   |
| `token.created`  | `tokenId`, `sceneId`, `actorId`, `name`                                                     |
| `token.moved`    | `tokenId`, `sceneId`, `x`, `y`, `fromX`, `fromY`                                            |
| `token.deleted`  | `tokenId`, `sceneId`                                                                        |
| `roll.made`      | `messageId`, `authorId`, `authorName`, `label`, `expression`, `total`, `dice`, `visibility` |
| `chat.message`   | `messageId`, `authorId`, `authorName`, `text`, `visibility`                                 |
| `combat.started` | `combatId`, `sceneId`                                                                       |
| `combat.turn`    | `combatId`, `sceneId`, `round`, `combatantId`, `tokenId`, `actorId`, `name`, `hidden`       |
| `combat.ended`   | `combatId`, `sceneId`                                                                       |
| `item.used`      | `itemId`, `actorId`, `tokenId`, `actionId`, `name`                                          |
| `effect.added`   | `effectId`, `actorId`, `tokenId`, `label`, `conditionId`                                    |
| `effect.removed` | `effectId`                                                                                  |

`dice` é `[{ faces, value, kept }]` na ordem da expressão; `kept` é falso nos descartados. `hidden` em `combat.turn` é verdadeiro para combatente oculto, na camada do mestre ou numa cena que os jogadores não veem: não anuncie esses.

## Painéis

Um painel é uma página HTML servida da pasta do módulo e mostrada numa aba da mesa, dentro de um iframe isolado (sem cookie, sem rede, sem acesso à página da mesa). O SDK (`window.vtt`) é injetado automaticamente; scripts, estilos e imagens vêm da própria pasta.

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="painel.css" />
  </head>
  <body>
    <p id="out"></p>
    <script src="painel.js"></script>
  </body>
</html>
```

```js
(async () => {
  const ctx = await vtt.ready(); // { userId, role, campaignId, sceneId, selectedTokenIds, locale, theme, granted }
  const dados = await vtt.store.get('placar');
  vtt.on('store.changed', (e) => e.key === 'placar' && recarregar());
  vtt.on('roll.made', (e) => console.log(e.total));
  const atores = await vtt.call('actors.list', {}); // exige actors:read
})();
```

- `vtt.call(nome, dados)` age **como quem vê o painel**, e só para nomes cobertos pelas capacidades do módulo.
- `vtt.store.get` funciona para todos; `vtt.store.set`, só para o mestre.
- Eventos no painel: `chat.message`, `roll.made` (como esta pessoa os vê: rolagem às cegas chega com `redacted`), `store.changed` e `context` (seleção, cena ou idioma mudaram).
- `document.documentElement.dataset.theme` recebe `dark` ou `light`.

## Macros com script

Macros também podem ter script (só o mestre escreve, a não ser que a campanha permita aos jogadores). O script roda no mesmo isolamento, numa instância descartável, com `vtt.api` e `vtt.context` (`userId`, `role`, `campaignId`, `sceneId`, `tokenId`, `actorId`, `activeCombatant`), mas **com as permissões de quem roda** a macro (RN-103) e sem `store`, `net` ou `vtt.on`. Limite total de 5 s.

```js
const alvo = vtt.context.tokenId;
const r = await vtt.api('dice.roll', { expression: '1d20 + @for_mod', tokenId: alvo });
if (r.roll.total >= 15) await vtt.api('chat.send', { text: 'Acertou!' });
```

## Tipos (`@vttrpg/sdk`)

`packages/sdk` traz os tipos do manifesto, dos eventos, das chamadas e dos objetos `vtt` (`ServerVtt`, `MacroVtt`, `ClientVtt`), além de `defineManifest` e `defineModule`. Use com `// @ts-check` em JavaScript ou compile TypeScript para um `server.js` sem imports.

## Testar localmente

1. Crie a pasta em `modules/` e reinicie o servidor (`make dev`).
2. Na mesa, aba **Módulos**: o estado e os erros do manifesto aparecem ali.
3. Ative, aprove as capacidades e provoque os eventos (role dados, avance o turno).
4. **Registro** mostra o `console` e os erros do código.

O administrador pode desligar código de servidor (`MODULES_ALLOW_SERVER=false`) ou rede (`MODULES_ALLOW_NET=false`) na instalação inteira; módulos afetados aparecem como desligados, com o motivo.
