import {defineConfig} from 'vite';
import motionCanvasPlugin from '@motion-canvas/vite-plugin';

// The plugin is published as CommonJS, so the function may sit on `.default`.
const motionCanvas =
  (motionCanvasPlugin as unknown as {default?: typeof motionCanvasPlugin})
    .default ?? motionCanvasPlugin;

// Builds the animation itself into ../demo/project.js
export default defineConfig({
  plugins: [motionCanvas()],
  build: {
    outDir: '../demo',
    emptyOutDir: true,
    rollupOptions: {
      output: {entryFileNames: 'project.js'},
    },
  },
});
