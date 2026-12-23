import {defineConfig} from 'vite';
import motionCanvasPlugin from '@motion-canvas/vite-plugin';

// The plugin is published as CommonJS, so the function may sit on `.default`.
const motionCanvas =
  (motionCanvasPlugin as unknown as {default?: typeof motionCanvasPlugin})
    .default ?? motionCanvasPlugin;

// Builds the control panel animation into ../demo/panel.js. It is a file of its
// own, so the page can leave it out until someone scrolls to it.
export default defineConfig({
  plugins: [motionCanvas({project: './src/panel.ts'})],
  build: {
    outDir: '../demo',
    emptyOutDir: false,
    rollupOptions: {
      output: {entryFileNames: 'panel.js'},
    },
  },
});
