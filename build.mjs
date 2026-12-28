// Bundles the tool into dist/, because a Check has no network to install packages.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';

await build({
  entryPoints: ['src/cli.mjs', 'src/child.mjs'],
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  legalComments: 'none',
  charset: 'utf8',
});

const parts = ['The files in dist/ include these packages.\n'];
for (const name of ['@babel/parser', '@eslint-community/regexpp', 'recheck']) {
  const { version, license } = JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8'));
  parts.push(`## ${name} ${version} (${license})\n\n${readFileSync(`node_modules/${name}/LICENSE`, 'utf8').trim()}\n`);
}
writeFileSync('THIRD-PARTY-LICENSES.md', parts.join('\n'));
