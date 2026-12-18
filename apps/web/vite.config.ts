import vue from '@vitejs/plugin-vue';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  // Lê o .env da raiz do monorepo para saber a porta do servidor.
  const env = loadEnv(mode, '../..', '');
  const apiTarget = `http://localhost:${env.API_PORT ?? '3000'}`;

  return {
    plugins: [vue()],
    server: {
      port: Number(env.WEB_PORT ?? '5180'),
      strictPort: true,
      proxy: {
        '/api': { target: apiTarget, rewrite: (p) => p.replace(/^\/api/, '') },
        '/socket.io': { target: apiTarget, ws: true },
      },
    },
  };
});
