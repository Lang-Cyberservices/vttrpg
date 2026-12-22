# Empacotar e publicar

Sistemas, módulos e pacotes de conteúdo são distribuídos como um **zip** e listados em **catálogos**. O administrador de um servidor instala pelo catálogo ou enviando o zip, sem reiniciar ([admin.md](admin.md)).

## Formato do pacote

- Um zip com os arquivos da pasta do pacote **na raiz** (um zip com uma única pasta dentro também é aceito).
- Exatamente um manifesto: `system.json`, `module.json` ou `pack.json`. O `id` do manifesto é o nome do pacote.
- Até 50 MB compactado, 100 MB descompactado, 2.000 arquivos e 20 MB por arquivo.
- Extensões aceitas: `json`, `js`, `html`, `css`, `png`, `jpg`, `webp`, `svg`, `md`, `txt` e `woff2`.
- Nomes simples: letras, números, `_`, `-` e `.`, sem começar por ponto, sem `..`, no máximo 8 níveis. Arquivos de sistema (`__MACOSX/`, `.DS_Store`) são ignorados.

## Versões

Versionamento semântico (`MAJOR.MINOR.PATCH`):

| Mudança                                                                 | Versão |
| ----------------------------------------------------------------------- | ------ |
| Remove ou renomeia campo, tipo, ação, chave de entrada ou configuração  | major  |
| Acrescenta campos, tipos, ações, entradas, configurações ou capacidades | minor  |
| Corrige textos, fórmulas ou bugs sem mudar o formato                    | patch  |

- **Sistemas em 0.x:** uma minor nova exige confirmação do mestre em cada campanha. Mudanças que só acrescentam podem sair como patch.
- **Módulos:** pedir uma capacidade nova deixa o módulo parado nas campanhas até o mestre aprovar de novo.
- **Pacotes de conteúdo:** a `key` de uma entrada é a referência da origem das cópias importadas; não a troque depois de publicar.
- `minPlatformVersion` é o núcleo mínimo; a major do núcleo precisa ser a mesma. Módulos declaram `apiVersion` (ex.: `^1.0.0`).

## CLI `vttrpg`

No repositório: `npm run -s vttrpg -- <comando>` (num build de produção, `node apps/server/dist/vttrpg.js <comando>`). Caminhos são relativos a onde você roda o comando.

| Comando                                     | O que faz                                                                        |
| ------------------------------------------- | -------------------------------------------------------------------------------- |
| `check <pasta\|zip>`                        | teste de compatibilidade com este núcleo; código de saída 1 se reprovar          |
| `pack <pasta> [--out dist] [--url <base>]`  | verifica, gera `<id>-<versão>.zip` (determinístico) e `<id>-<versão>.entry.json` |
| `catalog build <entradas> --out index.json` | junta as entradas num índice válido                                              |
| `catalog check <index.json\|https://…>`     | baixa cada versão, confere tamanho e sha256 e roda o `check`                     |

O **`check`** confere o formato, o manifesto e suas referências (campos, ações, painéis, imagens), a compatibilidade com o núcleo e a API, as dependências e, num pacote de conteúdo, cada entrada contra o sistema exigido (procurado nos sistemas embutidos ou em `--systems <pasta>`). Num módulo com código de servidor, ele roda o código no sandbox e entrega um evento de exemplo de cada tipo que o módulo escuta, com uma API falsa: laço, estouro de tempo ou chamada fora das capacidades declaradas reprovam; uma exceção causada pelos dados de exemplo vira só aviso.

```bash
npm run -s vttrpg -- check modules/meu-modulo
npm run -s vttrpg -- pack modules/meu-modulo --out dist --url https://github.com/eu/meu-modulo/releases/download/v1.2.0/
```

## Índice do catálogo

```json
{
  "format": 1,
  "name": "Catálogo da comunidade",
  "updatedAt": "2026-12-21T00:00:00.000Z",
  "packages": [
    {
      "kind": "module",
      "id": "meu-modulo",
      "name": { "pt-BR": "Meu módulo", "en": "My module" },
      "description": { "pt-BR": "…" },
      "authors": ["Quem fez"],
      "license": "MIT",
      "homepage": "https://…",
      "tags": ["combate"],
      "versions": [
        {
          "version": "1.2.0",
          "url": "https://…/meu-modulo-1.2.0.zip",
          "sha256": "…",
          "size": 12345,
          "minPlatformVersion": "0.8.0",
          "apiVersion": "^1.0.0",
          "system": null,
          "dependencies": [],
          "capabilities": ["chat:write"],
          "publishedAt": "2026-12-21T00:00:00.000Z",
          "changelog": "Corrige o anúncio de combatentes ocultos."
        }
      ]
    }
  ]
}
```

- `url` pode ser relativa ao endereço do índice. Zips remotos só por https; o servidor confere `size` e `sha256` antes de abrir o arquivo.
- `system` vale para pacotes de conteúdo; `capabilities` repete o que o módulo pede, para o administrador ver antes de instalar.
- O servidor mostra cada versão como compatível ou não (núcleo, API, sistema e dependências) e nunca instala uma incompatível.

## Repositório de catálogo

Um catálogo é um repositório git com esta estrutura (modelo em [catalog/README.md](../catalog/README.md)):

```
entries/<tipo>/<id>.json   uma entrada por pacote, com todas as versões publicadas
index.json                 gerado pelo CI com `vttrpg catalog build entries --out index.json`
```

**Para publicar:**

1. Rode `vttrpg pack <pasta> --url <onde o zip vai ficar>`.
2. Publique o zip nesse endereço (por exemplo, como anexo de uma release no seu repositório). Ele não pode mudar depois: o sha256 está no catálogo.
3. Abra um pull request no catálogo acrescentando a versão do `.entry.json` gerado a `entries/<tipo>/<id>.json` (ou criando o arquivo, num pacote novo).
4. O CI do catálogo roda `vttrpg catalog check` no índice gerado, que baixa e verifica cada versão.

**Lista de revisão dos mantenedores do catálogo:**

- [ ] licença declarada e compatível com o conteúdo; atribuição presente quando a licença exige;
- [ ] nada de texto, arte ou regras de terceiros sem permissão;
- [ ] cada capacidade tem um motivo claro; `net` lista só os hosts necessários (sem curinga amplo);
- [ ] o código de servidor é legível (sem ofuscação) e faz o que a descrição diz;
- [ ] painéis não tentam contornar o isolamento (o iframe já não tem rede nem cookie);
- [ ] `catalog check` passa;
- [ ] a versão segue as regras acima (capacidade nova = minor ou major, nunca patch).

**Versão com problema:** retire-a do arquivo de entradas (o CI regera o índice). Servidores que já instalaram continuam com ela até o administrador atualizar ou remover; a lista do catálogo deixa de oferecê-la.
