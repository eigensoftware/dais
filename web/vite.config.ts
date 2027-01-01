import { defineConfig } from 'vite';

// `base: './'` keeps every asset path relative, so dist/ works under any /<token>/ subpath.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          return id.includes('node_modules/three') ? 'three' : undefined;
        },
      },
    },
  },
  server: {
    // `DAIS_URL=http://127.0.0.1:8791/<token> npm run dev` proxies the live API.
    proxy: process.env.DAIS_URL
      ? {
          '/api': {
            target: process.env.DAIS_URL,
            changeOrigin: true,
            // The server accepts a POST only from its own origin.
            headers: { origin: new URL(process.env.DAIS_URL).origin },
          },
        }
      : undefined,
  },
});
