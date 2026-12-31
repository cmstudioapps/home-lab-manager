import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: {
      outDir: 'out/main',
      rollupOptions: {
        input: {
          index: 'src/main/index.js'
        },
        // better-sqlite3 and node-pty are native addons: they must be
        // required at runtime from node_modules (so Node/Electron's
        // native module loader can find and load the compiled .node
        // binary), never bundled/inlined by Rollup — that breaks the
        // dynamic require the `bindings` package uses to locate the
        // addon. node-pty is rebuilt for Electron's ABI by
        // `electron-builder install-app-deps` (wired as the npm
        // `postinstall` script), same as better-sqlite3.
        // sensive18 idem: tfjs-node nativo + modelos, require em runtime.
        // systeminformation/tools-llm: idem, import preguiçoso.
        // cm-tunnel: import preguiçoso em runtime (só quando alguém
        // liga a internet de um projeto), nunca no bundle.
        external: ['better-sqlite3', 'node-pty', 'sensive18', 'cm-tunnel', 'systeminformation', 'tools-llm', '@whiskeysockets/baileys', 'qrcode']
      }
    }
  },
  preload: {
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: {
          index: 'src/preload/index.js'
        },
        output: {
          // Electron's sandboxed preload loader (sandbox: true, set in
          // main/index.js webPreferences) cannot execute ESM — it runs
          // preload scripts through a loader that doesn't support
          // `import`/`export`. With the package-level "type": "module",
          // electron-vite's default preload output is `.mjs`, which
          // fails silently at runtime (window.api never gets exposed,
          // and every IPC-backed feature in the app breaks). Forcing a
          // CJS preload bundle fixes this without touching the main or
          // renderer builds (both ESM, unaffected).
          format: 'cjs',
          entryFileNames: '[name].js'
        }
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    build: {
      outDir: 'out/renderer',
      rollupOptions: {
        input: 'src/renderer/index.html'
      }
    }
  }
})
