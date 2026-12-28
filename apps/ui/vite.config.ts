import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { previewAssets } from "./src/render/assets.ts";

// Relative paths, because the desktop app loads the built page from disk.
export default defineConfig({
  base: "./",
  plugins: [react(), previewAssets()],
  worker: { format: "es" },
  build: { target: "chrome146" },
});
