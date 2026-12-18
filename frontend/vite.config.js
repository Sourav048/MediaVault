import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import path from "node:path";

const frontendDirectory = path.dirname(
  fileURLToPath(import.meta.url)
);

const backendStaticDirectory = path.resolve(
  frontendDirectory,
  "../backend/src/main/resources/static"
);

const isStaticBuild = process.env.VITE_STATIC_BUILD === "true";

export default defineConfig({
  plugins: [react()],

  server: {
    proxy: {
      "/api": {
        target: "http://localhost:8081",
        changeOrigin: true,
      },
    },
  },

  build: {
    outDir: isStaticBuild ? "dist" : backendStaticDirectory,
    emptyOutDir: true,
  },
});