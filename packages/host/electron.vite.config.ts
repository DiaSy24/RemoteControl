import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import { loadEnv } from "vite";
import { resolve } from "path";

export default defineConfig(({ mode }) => {
  const rootEnv = loadEnv(mode, resolve(__dirname, "../.."), "");
  const embeddedSignalUrl = (process.env.RC_SIGNAL_URL || rootEnv.RC_SIGNAL_URL || "")
    .trim()
    .replace(/\/+$/, "");

  return {
    main: {
      plugins: [externalizeDepsPlugin({ exclude: ["@remotecontrol/shared"] })],
      define: {
        __EMBEDDED_SIGNAL_URL__: JSON.stringify(embeddedSignalUrl),
      },
      build: {
        rollupOptions: {
          input: {
            index: resolve(__dirname, "src/main/index.ts"),
            "input-lock-worker": resolve(__dirname, "src/main/blackout/input-lock-worker.ts"),
          },
          output: {
            entryFileNames: (chunk) =>
              chunk.name === "input-lock-worker" ? "[name].mjs" : "[name].js",
          },
        },
      },
    },
    preload: {
      plugins: [externalizeDepsPlugin({ exclude: ["@remotecontrol/shared"] })],
      build: {
        rollupOptions: {
          input: {
            index: resolve(__dirname, "src/preload/index.ts"),
          },
          output: {
            format: "cjs",
            entryFileNames: "[name].cjs",
          },
        },
      },
    },
    renderer: {
      root: "src/renderer",
      build: {
        rollupOptions: {
          input: {
            capture: resolve(__dirname, "src/renderer/capture.html"),
            app: resolve(__dirname, "src/renderer/app.html"),
            viewer: resolve(__dirname, "src/renderer/viewer.html"),
          },
        },
      },
    },
  };
});
