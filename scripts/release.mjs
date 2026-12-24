#!/usr/bin/env node
/**
 * Publish the package to npm, or with `--dry-run` do everything but that.
 *
 * What gets published is one tarball, built and checked here. npm never
 * replaces a version, so the registry itself records how far a release got:
 * running this again after any failure continues from there.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGETS, engineName } from './engine-targets.mjs';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');
const CHECKS = [['build:engine', '--', '--all'], ['typecheck'], ['audit:prod'], ['lint'], ['api:check'], ['test']];
const ENGINES = Object.keys(TARGETS).map((name) => `vendor/engine/${engineName(name)}`);
const REQUIRED = ['dist/cli.js', 'dist/index.js', 'dist/index.d.ts', 'vendor/engine/VERSION', ...ENGINES];

/** What to do with a tarball, given what the registry holds under the same version. */
export function releaseStep(local, published) {
  if (!published) return 'publish';
  if (published === local) return 'done';
  throw new Error(`This version is on npm with other content (${published}, here ${local}). Raise the version.`);
}

/** Files that a tarball needs and does not have. */
export const missingFiles = (files) => REQUIRED.filter((path) => !files.includes(path));

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.npm_lifecycle_event === 'prepublishOnly') {
    console.error('Publish with `npm run release:npm`. It checks the package and publishes exactly what it checked.');
    process.exit(1);
  }
  const options = process.argv.slice(2);
  if (options.some((option) => option !== '--dry-run')) {
    console.error('Usage: npm run release:npm [-- --dry-run]');
    process.exit(2);
  }
  await release(options.includes('--dry-run'));
}

async function release(dryRun) {
  const revision = cleanRevision();
  for (const check of CHECKS) npm(['run', ...check], 'inherit');
  if (cleanRevision() !== revision) throw new Error('The checkout moved to another commit during the checks.');

  const folder = mkdtempSync(join(tmpdir(), 'scip-query-release-'));
  try {
    const [pack] = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', folder]));
    const missing = missingFiles(pack.files.map((file) => file.path));
    if (missing.length) throw new Error(`The package lacks ${missing.join(', ')}.`);
    const tarball = join(folder, pack.filename);
    const local = `sha512-${createHash('sha512').update(readFileSync(tarball)).digest('base64')}`;
    const name = `${pack.name}@${pack.version}`;
    console.log(`Packed ${name} from ${revision.slice(0, 12)}: ${(pack.size / 1024 ** 2).toFixed(1)} MB, ${local}`);

    const step = releaseStep(local, published(name));
    if (step === 'done') return console.log(`${name} is already on npm with this content.`);
    if (dryRun) return console.log(`Would publish ${name}.`);
    npm(['publish', tarball, '--ignore-scripts'], 'inherit');
    // The registry shows a new version a little later.
    for (let waited = 0; waited < 60; waited += 5) {
      if (published(name)) {
        releaseStep(local, published(name));
        return console.log(`${name} is on npm with this content.`);
      }
      await new Promise((done) => setTimeout(done, 5000));
    }
    throw new Error(`npm accepted ${name} but does not show it yet. Run this again to check it.`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function cleanRevision() {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const changes = git('status', '--porcelain');
  if (changes) throw new Error(`Commit or remove these first:\n${changes}`);
  return git('rev-parse', 'HEAD');
}

/** Digest of a version on npm, or nothing when it is not there. */
function published(name) {
  try {
    return JSON.parse(npm(['view', name, 'dist.integrity', '--json']) || 'null') ?? undefined;
  } catch (error) {
    if (`${error.stdout}${error.stderr}`.includes('E404')) return undefined;
    throw error;
  }
}

function npm(args, output = 'pipe') {
  const stdio = output === 'inherit' ? 'inherit' : ['ignore', 'pipe', 'pipe'];
  // On Windows npm is a script, which only a shell can start.
  return execFileSync('npm', args, { cwd: root, encoding: 'utf8', stdio, shell: process.platform === 'win32' });
}
