import {defineConfig} from 'vite';

// Builds the small player that shows the animation into ../demo/player.js
export default defineConfig({
  build: {
    outDir: '../demo',
    emptyOutDir: false,
    lib: {entry: 'src/player.ts', formats: ['es'], fileName: () => 'player.js'},
  },
});
