# ADR 0003 — MariaDB no lugar do MySQL

- **Status:** aceita
- **Data:** 2026-12-22

## Contexto

Desde o M0 o banco era o MySQL 8.4 (ADR 0001). Depois do M8 decidimos usar MariaDB. O acesso continua pelo driver `mysql2` e pelo dialeto mysql do Drizzle, que falam com o MariaDB. Antes de trocar, revisamos o que o projeto usa:

- **Colunas JSON.** No MariaDB, `JSON` é um alias de `LONGTEXT` com `CHECK (json_valid(...))`. O `mysql2` devolve o valor como string. O `json()` do Drizzle (0.45) não converte na leitura, porque conta com o MySQL entregando o objeto já parseado. Sem ajuste, as 24 colunas JSON do schema chegariam ao código como texto.
- **Booleanos em JSON.** No MariaDB, `false` e `true` são os inteiros 0 e 1. Os defaults `JSON_OBJECT('enabled', false, …)` de `scenes.fog`, `scenes.vision` e `tokens.vision` gravavam `0`, e o import de campanha recusava a cena. Os testes de integração pegaram isso.
- **Collation.** O `utf8mb4_0900_ai_ci` do MySQL só aparecia na configuração do Docker. O equivalente no MariaDB é `utf8mb4_uca1400_ai_ci`, que existe a partir do 11.4.
- **Relational queries.** O modo `default` do Drizzle monta os `with` com `JOIN LATERAL`, que o MariaDB não tem. Nenhuma consulta usa `with` hoje.
- **Sem mudança:** defaults por expressão (`DEFAULT (JSON_OBJECT())`), `datetime(3)`, `JSON_EXTRACT`/`JSON_UNQUOTE`, `SELECT … FOR UPDATE`, `ON DUPLICATE KEY UPDATE` (o Drizzle gera `col = valor`, sem o alias `AS new`), `insertId`/`affectedRows`, e o migrator do Drizzle.

## Decisão

- Em dev, o Docker usa **`mariadb:11.8`** (LTS), com `utf8mb4_uca1400_ai_ci` e fuso `+00:00`. Os clientes de linha de comando passam a ser `mariadb` e `mariadb-dump`.
- As colunas JSON usam um tipo próprio, `apps/server/src/db/json.ts` (`customType`). Ele grava com `JSON.stringify` e, na leitura, aplica `JSON.parse` quando o valor chega como string. O tipo SQL continua `json`, então as migrações e os snapshots do drizzle-kit não mudam, e o código também funcionaria num MySQL.
- Defaults JSON com booleanos viram literais (`('{"enabled": false, …}')`), que valem nos dois bancos. A migração `0010_mariadb_json_bool` troca os três defaults.
- O Drizzle roda no modo `planetscale`, para que um `with` futuro não gere `JOIN LATERAL`.
- `DATABASE_URL` continua `mysql://…`, que é o esquema do `mysql2`.
- O `/health` passa a informar `checks.database` em vez de `checks.mysql`.
- O ambiente de dev recomeça do zero: o volume do MySQL não abre no MariaDB.

## Consequências

- **(+)** Banco 100% livre (GPL), com LTS longa.
- **(−)** Produção precisa de MariaDB ≥ 11.4, por causa do `uca1400`. Dumps antigos do MySQL que citam `utf8mb4_0900_ai_ci` carregam a partir do 11.4.5, que aceita esse nome como alias.
- **(−)** Toda coluna JSON nova precisa importar `json` de `./json.js`, não de `drizzle-orm/mysql-core`, e não pode usar `true`/`false` dentro de `JSON_OBJECT` em defaults ou SQL cru.
