import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        explore: resolve(__dirname, 'explore.html'),
        custom: resolve(__dirname, 'custom.html'),
        about: resolve(__dirname, 'about.html'),
      },
    },
  },
});
