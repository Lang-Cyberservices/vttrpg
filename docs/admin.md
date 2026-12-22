# Administração do servidor

O administrador da instância instala, atualiza e remove sistemas, módulos e pacotes de conteúdo. Mestres continuam decidindo, em cada campanha, o sistema e quais módulos ativar (com as capacidades que aprovarem).

## Tornar alguém administrador

Crie a conta normalmente e rode, no servidor:

```bash
make admin email=voce@exemplo.com                      # dev
node apps/server/dist/db/admin.js voce@exemplo.com     # produção (com as variáveis do servidor)
```

`--remove` tira o papel. O link **Administração** aparece no topo para quem é administrador.

## Embutidos e instalados

- **Embutidos:** as pastas `systems/`, `modules/` e `packs/` do servidor (`SYSTEMS_DIR`, `MODULES_DIR`, `PACKS_DIR`). Mudar uma pasta exige reiniciar.
- **Instalados:** os enviados ou instalados por catálogo na página **Administração**. Valem na hora, em todos os processos do servidor, sem reiniciar.
- Um instalado com o mesmo id de um embutido **substitui** o embutido (por exemplo, para atualizar o `srd5` pelo catálogo). Remover o instalado volta ao embutido.

## Instalar

- **Catálogo:** a aba **Catálogo** lista os pacotes dos catálogos configurados, com a versão instalada, a última compatível e as incompatíveis com o motivo. Instalar mostra licença, autores e as capacidades de um módulo.
- **Envio:** a aba **Enviar pacote** recebe um zip ([formato](publishing.md#formato-do-pacote)). **Verificar** mostra o relatório sem instalar: erros, avisos, capacidades, o que ele substitui e outros pacotes que deixariam de funcionar.

O servidor recusa um pacote inválido, incompatível com o núcleo ou a API, ou com dependência faltando (RN-025). Instalar ou atualizar não ativa nada nas campanhas: o mestre ativa os módulos e confirma versões novas do sistema.

## Remover

- **Sistema** usado por campanhas: recusado se não houver versão embutida para voltar (a resposta lista as campanhas).
- **Módulo** ativo em campanhas: pede confirmação; depois de removido, ele aparece indisponível nessas campanhas, com o motivo.
- **Pacote de conteúdo:** some da lista de compêndios; o que já foi importado continua nas campanhas.

## Catálogos

```bash
CATALOG_URLS=https://catalogo.exemplo.com/index.json,https://outro.exemplo.com/index.json
```

- Só `https://` (ou `file:` para um catálogo no próprio disco). Índices ficam 10 min em cache no Redis; **Atualizar** força a leitura.
- Zips remotos: só https, sem endereço interno (conferido depois do DNS), até 3 redirecionamentos, tamanho máximo `PACKAGE_MAX_BYTES` (padrão 50 MB) e sha256 conferido com o índice.
- **Em dev:** `make catalog` monta um catálogo de exemplo em `catalog/dist/` (os pacotes do repositório e o módulo `lembrete-iniciativa`, que só existe no catálogo). Aponte `CATALOG_URLS=file:///caminho/do/repo/catalog/dist/index.json`.

## Onde ficam os arquivos

- O zip de cada pacote instalado vai para o armazenamento (`STORAGE_DRIVER`: S3/MinIO ou disco), em `packages/<sha256>.zip`; a tabela `installed_packages` diz o que está instalado.
- Cada processo descompacta num cache local, `PACKAGES_CACHE_DIR` (padrão `apps/server/.cache/packages`), uma pasta por sha256. Apagar o cache é seguro: ele é refeito a partir do armazenamento.
- Ao instalar ou remover, o processo avisa os outros pelo Redis (`vtt-pkg:<ambiente>`) e todos recarregam. Máquinas de módulo em execução recomeçam com o código novo.
- Backup: inclua o armazenamento (os zips) junto com o banco ([backup.md](backup.md)).

## Política de módulos

- `MODULES_ALLOW_SERVER=false` desliga código de servidor de módulos na instância inteira.
- `MODULES_ALLOW_NET=false` desliga a rede dos módulos.

Módulos afetados continuam instaláveis, mas aparecem como desligados, com o motivo.
