/**
 * Builds the app the way Electron Forge builds it for packaging, but without
 * packaging it.
 *
 * `electron-forge start` only emits main and preload; the renderer stays behind
 * a Vite dev server and its URL is baked into main.cjs as
 * MAIN_WINDOW_VITE_DEV_SERVER_URL. An end-to-end run wants neither a dev server
 * nor a two-minute `forge package`, so this reproduces Forge's production
 * output — renderer on disk, no dev server URL — in a few seconds.
 *
 * The options below mirror @electron-forge/plugin-vite's own configs. If a
 * Forge upgrade changes those, the packaged app and this build will disagree,
 * and the E2E suite is what will notice.
 */

import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { build, defaultClientConditions, defaultClientMainFields } from 'vite';

const root = fileURLToPath(new URL('../../..', import.meta.url));

// Electron and every Node builtin, in both bare and `node:` form.
const external = [
  'electron',
  'electron/common',
  ...builtinModules.flatMap((name) => [name, `node:${name}`]),
];

const RENDERER_NAME = 'main_window';

// Forge keeps `process.env` a runtime read in main and preload bundles.
const runtimeProcessEnv = {
  'process.env': 'process.env',
  'global.process.env': 'global.process.env',
  'globalThis.process.env': 'globalThis.process.env',
};

/*
 * Main-process targets (main and the dice roll worker) are built in Vite's
 * Node-first `ssr` environment as CommonJS, named `.cjs` like Forge names them.
 */
async function buildMainTarget(entry, define = {}) {
  await build({
    configFile: false,
    root,
    mode: 'production',
    define: { ...runtimeProcessEnv, ...define },
    ssr: { noExternal: true },
    build: {
      copyPublicDir: false,
      emptyOutDir: false,
      lib: {
        entry: path.join(root, entry),
        fileName: () => '[name].cjs',
        formats: ['cjs'],
      },
      minify: false,
      modulePreload: false,
      outDir: path.join(root, '.vite/build'),
      rollupOptions: {
        external: [...external, 'electron/main'],
        // An `ssr` build ignores `lib.fileName`; Forge renames the entry with a
        // plugin, which this single-entry build can do directly.
        output: { entryFileNames: '[name].cjs' },
      },
      sourcemap: true,
      ssr: true,
      ssrEmitAssets: true,
    },
  });
}

async function buildMain() {
  // Forge leaves this key undefined in a production build, which makes the
  // define plugin drop it and turns the identifier into a ReferenceError at
  // runtime. Replacing it with the literal `undefined` is what actually sends
  // main.ts down its loadFile branch.
  await buildMainTarget('src/main.ts', {
    MAIN_WINDOW_VITE_DEV_SERVER_URL: 'undefined',
    MAIN_WINDOW_VITE_NAME: JSON.stringify(RENDERER_NAME),
  });
}

async function buildDiceRollWorker() {
  await buildMainTarget('src/main/diceRollWorker.ts');
}

async function buildPreload(entryName = 'preload') {
  await build({
    configFile: false,
    root,
    mode: 'production',
    define: {
      ...runtimeProcessEnv,
      'process.env.NODE_ENV': JSON.stringify('production'),
      'global.process.env.NODE_ENV': JSON.stringify('production'),
      'globalThis.process.env.NODE_ENV': JSON.stringify('production'),
      // A sandboxed preload has no `__filename` or `__dirname`.
      'import.meta.url':
        '(typeof __filename === "string" ? require("url").pathToFileURL(__filename).href : undefined)',
      'import.meta.filename': '(typeof __filename === "string" ? __filename : undefined)',
      'import.meta.dirname': '(typeof __dirname === "string" ? __dirname : undefined)',
    },
    // Preloads run in a renderer and pull in browser packages, so they resolve
    // browser-first like Vite's `client` environment.
    ssr: {
      noExternal: true,
      resolve: {
        conditions: [...defaultClientConditions],
        mainFields: [...defaultClientMainFields],
      },
    },
    build: {
      copyPublicDir: false,
      emptyOutDir: false,
      minify: false,
      modulePreload: false,
      outDir: path.join(root, '.vite/build'),
      rollupOptions: {
        external: [...external, 'electron/renderer'],
        // Preload can pull in web assets, so Forge uses `input` rather than
        // `lib.entry` here.
        input: path.join(root, `src/${entryName}.ts`),
        output: {
          assetFileNames: '[name].[ext]',
          chunkFileNames: '[name].cjs',
          // A preload must be a single file.
          codeSplitting: false,
          entryFileNames: '[name].cjs',
          format: 'cjs',
        },
      },
      sourcemap: true,
      ssr: true,
      ssrEmitAssets: true,
    },
  });
}

async function buildRenderer() {
  await build({
    configFile: false,
    root,
    mode: 'production',
    // main.ts resolves the renderer with a relative loadFile, so the bundle has
    // to reference its own assets relatively too.
    base: './',
    plugins: [react()],
    resolve: { preserveSymlinks: true },
    build: {
      copyPublicDir: true,
      emptyOutDir: true,
      outDir: path.join(root, `.vite/renderer/${RENDERER_NAME}`),
      rollupOptions: {
        input: {
          detachedCharacter: path.join(root, 'detached-character.html'),
          main: path.join(root, 'index.html'),
        },
      },
    },
  });
}

// Sequential rather than parallel: main and preload share an outDir with
// emptyOutDir disabled, and concurrent writes there have no ordering guarantee.
await buildMain();
await buildPreload();
await buildPreload('detachedCharacterPreload');
await buildDiceRollWorker();
await buildRenderer();

console.log('E2E build complete: .vite/build + .vite/renderer/' + RENDERER_NAME);
