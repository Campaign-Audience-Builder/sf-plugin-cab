#!/usr/bin/env node
// Checks the files that `npm publish` puts in the package tarball.
// The tarball must contain npm-shrinkwrap.json: `sf plugins install` then installs the locked
// dependency versions, not the newest versions in the package.json ranges.
// prepack copies package-lock.json to npm-shrinkwrap.json, postpack removes the copy.
// Run: npm run check:pack (CI runs it on Linux, because prepack uses cp and rm).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const required = ['package.json', 'npm-shrinkwrap.json', 'oclif.manifest.json', 'lib/index.js', 'messages/'];
const forbidden = ['package-lock.json', 'oclif.lock', 'src/', 'test/', 'skills/', '.github/'];

// prepack writes log lines (oclif manifest) to stdout before the JSON array of `npm pack --json`.
const out = execFileSync('npm', ['pack', '--dry-run', '--json'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  stdio: ['ignore', 'pipe', 'inherit'],
});
const start = out.search(/^\[/m);
if (start < 0) {
  console.error('npm pack --json did not return a JSON array.');
  process.exit(1);
}
const [pack] = JSON.parse(out.slice(start));
const files = pack.files.map((f) => f.path);

const has = (entry) => (entry.endsWith('/') ? files.some((f) => f.startsWith(entry)) : files.includes(entry));
const errors = [
  ...required.filter((entry) => !has(entry)).map((entry) => `The tarball does not contain ${entry}.`),
  ...forbidden.filter((entry) => has(entry)).map((entry) => `The tarball must not contain ${entry}.`),
];

// The shrinkwrap is a copy of package-lock.json, so the lock must belong to this package version.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
if (lock.name !== pkg.name || lock.version !== pkg.version) {
  errors.push(`package-lock.json is for ${lock.name}@${lock.version}, not ${pkg.name}@${pkg.version}.`);
}
const lockDeps = lock.packages?.['']?.dependencies ?? {};
for (const [dep, range] of Object.entries(pkg.dependencies ?? {})) {
  if (lockDeps[dep] !== range) {
    errors.push(`package-lock.json has ${dep}@${lockDeps[dep] ?? 'nothing'}, package.json has ${dep}@${range}.`);
  }
}

console.log(`${pack.id}: ${files.length} files`);
for (const f of files.filter((f) => !f.startsWith('lib/') && !f.startsWith('messages/'))) console.log(`  ${f}`);
if (errors.length) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
console.log('The tarball contents are correct.');
