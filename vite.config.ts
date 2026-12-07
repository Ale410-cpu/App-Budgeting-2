import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    port: 3000,
    host: '0.0.0.0',
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // I componenti caricati con `import()` (import, scansione scontrini,
    // simulazioni, Sankey, cashback, export Excel) diventano file separati
    // in dist/assets: l'avvio scarica ed esegue solo il codice principale.
    // La build iOS invece resta un unico file (vedi vite.config.ios.ts).
  },
});