import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Client build: index.html at the project root, output served by the API server (npm start).
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist/client', emptyOutDir: true },
});
