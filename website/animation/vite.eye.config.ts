import {defineConfig} from 'vite';
import motionCanvasPlugin from '@motion-canvas/vite-plugin';

// The plugin is published as CommonJS, so the function may sit on `.default`.
const motionCanvas =
  (motionCanvasPlugin as unknown as {default?: typeof motionCanvasPlugin})
    .default ?? motionCanvasPlugin;

// Builds the eye on the control page into ../../public/motion/eye.js
export default defineConfig({
  plugins: [motionCanvas({project: './src/eye.ts'})],
  build: {
    outDir: '../../public/motion',
    emptyOutDir: false,
    rollupOptions: {
      output: {entryFileNames: 'eye.js'},
    },
  },
});
