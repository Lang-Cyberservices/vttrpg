import { defineConfig } from 'drizzle-kit';
import { loadConfig } from './src/config.js';

const config = loadConfig();

export default defineConfig({
  dialect: 'mysql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: { url: config.DATABASE_URL },
  strict: true,
  verbose: true,
});
