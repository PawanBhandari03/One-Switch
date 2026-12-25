const esbuild = require('esbuild');
const path = require('path');

const root = path.join(__dirname, '..');

Promise.all([
  esbuild.build({
    entryPoints: [path.join(root, 'src/renderer/app.js')],
    outfile: path.join(root, 'dist/app.js'),
    bundle: true,
    platform: 'browser',
    format: 'iife',
    sourcemap: 'inline',
    logLevel: 'warning',
  }),
  esbuild.build({
    entryPoints: [path.join(root, 'src/preload/preload.js')],
    outfile: path.join(root, 'dist/preload.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    logLevel: 'warning',
  }),
]).catch(() => process.exit(1));
