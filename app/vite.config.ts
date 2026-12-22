import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const localEcosystemCore = path.resolve(__dirname, '../../ecosystem-core/src/index.ts');

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: fs.existsSync(localEcosystemCore)
      ? { '@pos/ecosystem-core': localEcosystemCore }
      : {},
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version || '0.1.0'),
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: '0.0.0.0',
  },
});
