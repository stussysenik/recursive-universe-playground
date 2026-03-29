import { defineConfig } from "vite";
import { resolve } from "path";
import { copyFileSync, existsSync, mkdirSync } from "fs";

/**
 * Vite configuration for "The Decay of Color" — a WebGPU Game of Life visualization.
 *
 * Key responsibilities:
 * - Serve .wasm files with the correct MIME type (application/wasm)
 * - Enable top-level await so WebGPU initialization can be clean async
 * - Copy the Zig-compiled WASM engine into the public directory so Vite can serve it
 */
export default defineConfig({
  publicDir: "public",

  build: {
    target: "esnext",
  },

  optimizeDeps: {
    esbuildOptions: {
      target: "esnext",
    },
  },

  plugins: [
    {
      name: "copy-wasm-engine",
      /**
       * Before the dev server starts, copy the compiled WASM binary from the Zig
       * output directory into /public so it can be fetched at /gol-engine.wasm.
       * This runs once at server start — rebuild the Zig project and restart Vite
       * if the WASM changes.
       */
      buildStart() {
        const wasmSrc = resolve(__dirname, "zig/zig-out/bin/gol-engine.wasm");
        const publicDir = resolve(__dirname, "public");
        const wasmDest = resolve(publicDir, "gol-engine.wasm");

        if (existsSync(wasmSrc)) {
          if (!existsSync(publicDir)) {
            mkdirSync(publicDir, { recursive: true });
          }
          copyFileSync(wasmSrc, wasmDest);
          console.log("[copy-wasm-engine] Copied gol-engine.wasm to public/");
        } else {
          console.warn(
            "[copy-wasm-engine] WASM not found at",
            wasmSrc,
            "— skipping copy. Build the Zig project first."
          );
        }
      },
    },
  ],

  server: {
    headers: {
      /** Ensure .wasm files are served with the correct MIME type */
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
});
