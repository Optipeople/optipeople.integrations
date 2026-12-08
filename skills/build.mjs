// Builds the org skill package: copies the repo's docs, schemas, examples and
// AGENTS.md into skills/opti-integration/references/ (so the skill works without
// the repo) and zips the skill as dist/opti-integration.skill.
// Run from anywhere: node skills/build.mjs
// The copies are generated: edit the docs in docs/, not in references/.
import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
const skill = join(here, 'opti-integration');
const refs = join(skill, 'references');
rmSync(refs, { recursive: true, force: true });
mkdirSync(refs, { recursive: true });
for (const p of ['AGENTS.md', 'docs', 'schemas', 'examples']) {
  cpSync(join(repo, p), join(refs, p), { recursive: true, filter: s => !/node_modules|__pycache__|\.env$/.test(s) });
}
const dist = join(here, 'dist');
mkdirSync(dist, { recursive: true });
const out = join(dist, 'opti-integration.skill');
if (existsSync(out)) rmSync(out);
// A .skill file is a zip whose root is the skill folder.
if (process.platform === 'win32') {
  execFileSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${skill}' -DestinationPath '${out.replace(/\.skill$/, '.zip')}' -Force; Move-Item -Force '${out.replace(/\.skill$/, '.zip')}' '${out}'`], { stdio: 'inherit' });
} else {
  execFileSync('zip', ['-qr', out, 'opti-integration'], { cwd: here, stdio: 'inherit' });
}
console.log('built', out);
