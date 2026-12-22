import { customType } from 'drizzle-orm/mysql-core';

/**
 * Coluna `json` que funciona no MariaDB.
 *
 * No MariaDB, `JSON` é um alias de `LONGTEXT` (com CHECK json_valid) e o mysql2 devolve o
 * valor como string. O `json()` do Drizzle não converte na leitura, porque conta com o MySQL
 * entregando o objeto já parseado. Aqui a leitura aceita os dois casos.
 *
 * O tipo SQL continua `json`, então as migrações e os snapshots do drizzle-kit não mudam.
 */
export const json = customType<{ data: unknown; driverData: string }>({
  dataType() {
    return 'json';
  },
  toDriver(value) {
    return JSON.stringify(value);
  },
  fromDriver(value) {
    return typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
  },
});
