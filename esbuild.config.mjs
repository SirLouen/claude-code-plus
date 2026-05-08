// @ts-check
/**
 * Webview bundler. Produces media/main.js from src/webview/index.ts.
 * Runs in two modes:
 *   node esbuild.config.mjs           - one-shot build
 *   node esbuild.config.mjs --watch   - continuous rebuild
 *
 * The webview runs in an iframe with a strict CSP-with-nonce, so we emit a
 * single self-executing IIFE bundle (no module loader, no dynamic imports).
 */
import esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const minify = process.argv.includes('--minify');

const buildOptions = {
  entryPoints: ['src/webview/index.ts'],
  bundle: true,
  outfile: 'media/main.js',
  format: 'iife',
  // Modern target — VSCode's webview is a current Electron Chromium.
  target: 'chrome120',
  platform: 'browser',
  sourcemap: minify ? false : 'inline',
  minify,
  logLevel: 'info',
  // Anything we'd accidentally try to import from Node should fail loudly
  // rather than be silently shimmed.
  define: { 'process.env.NODE_ENV': JSON.stringify(minify ? 'production' : 'development') },
};

if (watch) {
  const ctx = await esbuild.context(/** @type {esbuild.BuildOptions} */ (buildOptions));
  await ctx.watch();
  console.log('[esbuild] watching webview…');
} else {
  await esbuild.build(/** @type {esbuild.BuildOptions} */ (buildOptions));
}
