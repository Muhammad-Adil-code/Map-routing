import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // MapLibre 6 resolves its web worker relative to its own module; keep it out of pre-bundling.
  optimizeDeps: { exclude: ["maplibre-gl"] },
  build: {
    chunkSizeWarningLimit: 1200, // MapLibre alone is ~1.1 MB (300 kB gzip)
    rolldownOptions: {
      output: {
        // MapLibre is most of the bundle and changes rarely: give it its own cacheable chunk.
        codeSplitting: { groups: [{ name: "maplibre", test: /node_modules[\\/]maplibre-gl/ }] },
      },
    },
  },
});
