# Backup e restauração (RN-123)

Uma instalação tem dois lugares com dados:

- **MariaDB**: a fonte da verdade (campanhas, fichas, cenas, diário, compêndios, chat).
- **Armazenamento de arquivos**: as imagens enviadas (mapas, retratos), no S3/MinIO ou na pasta `LOCAL_STORAGE_DIR`.

Um backup só está completo com os dois, feitos perto um do outro. Redis guarda só sessões e o pub/sub do Socket.IO: não precisa de backup (as pessoas só precisam entrar de novo).

Os pacotes embutidos (`systems/`, `modules/`, `packs/`) são arquivos da instalação: guarde-os junto com o código ou a imagem que você usa. Os **pacotes instalados** pela página Administração ficam no armazenamento (`packages/<sha256>.zip`) e na tabela `installed_packages`, então entram no backup do banco e do armazenamento; o cache `PACKAGES_CACHE_DIR` não precisa de backup.

## Produção

### Fazer o backup

1. **Banco**, sem travar as tabelas:

   ```bash
   mariadb-dump --single-transaction --routines --triggers \
     -h <host> -P <porta> -u <usuario> -p <banco> > vttrpg-$(date +%F).sql
   ```

   Use os dados do seu `DATABASE_URL` (o `mysqldump` também funciona). Num MariaDB gerenciado, os snapshots automáticos do provedor também servem; teste a restauração deles.

2. **Arquivos**:
   - S3 ou R2: `aws s3 sync s3://<bucket> ./assets-$(date +%F)` (ou ative o versionamento do bucket e a replicação do provedor).
   - Disco local: copie a pasta `LOCAL_STORAGE_DIR` (`rsync -a`, `tar`).

3. Guarde os dois juntos, fora da máquina do servidor, e apague os antigos conforme a sua política.

### Restaurar

1. Pare o servidor (ou tire-o do balanceador).
2. Recrie o banco vazio e carregue o dump: `mariadb … <banco> < vttrpg-AAAA-MM-DD.sql`.
3. Devolva os arquivos ao bucket (`aws s3 sync ./assets-… s3://<bucket>`) ou à pasta local.
4. Rode as migrações (`make migrate`, ou `npm run db:migrate -w @vttrpg/server` na imagem): um backup antigo sobe para o schema atual.
5. Suba o servidor e confira uma campanha com imagens.

## Ambiente de dev

```bash
make backup
```

Grava `backups/<data>/db.sql` e `backups/<data>/assets/` (cópia do bucket do MinIO). A pasta `backups/` fica fora do git.

```bash
make restore dir=backups/20261221-120000
```

Pede confirmação, substitui o banco `vttrpg` e os assets do MinIO pelos do backup e roda as migrações.

## Uma campanha só

O mestre pode exportar uma campanha pela página dela (**Exportar campanha**): um zip com JSON versionado e as imagens (RN-120). Importar o zip sempre cria uma campanha nova e nunca sobrescreve outra (RN-122). É a forma de mudar de instalação ou guardar uma campanha encerrada, mas não substitui o backup da instalação. Não levam junto:

- participantes (eles precisam ser convidados de novo; a posse de atores é refeita);
- sussurros do chat (o resto do chat é opcional);
- bibliotecas pessoais dos usuários.
