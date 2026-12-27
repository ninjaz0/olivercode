import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Relative paths, because the desktop app loads the built page from disk.
export default defineConfig({ base: "./", plugins: [react()], build: { target: "chrome146" } });
