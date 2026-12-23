import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Person 1's API owns runs and persistence. The dashboard must not shadow it
// with a filesystem-backed development fake.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  build: {
    rollupOptions: {
      input: ["index.html", "morning-report.html", "verification.html"].map(
        (page) => fileURLToPath(new URL(page, import.meta.url)),
      ),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
        rewrite: (path: string) => path.replace(/^\/api/, ""),
      },
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
        rewrite: (path: string) => path.replace(/^\/api/, ""),
      },
    },
  },
});
