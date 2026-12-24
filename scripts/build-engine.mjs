#!/usr/bin/env node
/**
 * Build the indexing engine in `engine/` into `vendor/engine/`.
 *
 *   node scripts/build-engine.mjs            for this machine
 *   node scripts/build-engine.mjs --all      for every platform the package ships
 *   node scripts/build-engine.mjs linux-arm64 darwin-x64
 *
 * Blood turns the source into LLVM IR for each target and Zig compiles and
 * links it, so one machine builds all of them. Both toolchains are pinned,
 * checked against the digests below and kept in `vendor/toolchain/`.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { TARGETS, engineName } from './engine-targets.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'engine');
const output = join(root, 'vendor', 'engine');
const toolchain = join(root, 'vendor', 'toolchain');

/** `folders` is how many of them an archive puts around its content. */
const BLOOD = {
  version: '0.0.20',
  folders: 0,
  url: (host) => `https://github.com/anomalyco/blood/releases/download/v0.0.20/blood-0.0.20-${host}.tar.gz`,
  hosts: {
    'linux-x64': ['linux-x86_64', '84c56ebaf9043debfb346ecb1e1463bfe58f95ad533884f2b26b890d7d7d91c7'],
    'linux-arm64': ['linux-arm64', '0a743a752bc9577bb88f3b4a73ca159025f5397d893754c868adaec1799b280c'],
    'darwin-arm64': ['macos-arm64', '37dc883a2d77a5331526331da3afc10ed796ebaae739c5d676e05614f3cd4d92'],
  },
};
const ZIG = {
  version: '0.17.1',
  folders: 1,
  url: (host) => `https://ziglang.org/download/0.17.1/zig-${host}-0.17.1.tar.xz`,
  hosts: {
    'linux-x64': ['x86_64-linux', '3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a'],
    'linux-arm64': ['aarch64-linux', 'a1546d5646eb184437918d6635ca6b762a0e889eac09cef720ee7a1ed3fe7795'],
    'darwin-arm64': ['aarch64-macos', '75f1bc7a1e9852f17ec9a0c1895f767c4ec56d46bc8a834920eece1d0359dd8d'],
  },
};

const host = `${process.platform}-${process.arch}`;
const asked = process.argv.slice(2);
const names = asked.includes('--all') ? Object.keys(TARGETS) : asked.length ? asked : [host];
for (const name of names)
  if (!(name in TARGETS)) throw new Error(`Unknown target ${name}. Known: ${Object.keys(TARGETS).join(', ')}`);

const [blood, zig] = await Promise.all([install('blood', BLOOD), install('zig', ZIG)]);
mkdirSync(output, { recursive: true });
const scratch = mkdtempSync(join(toolchain, 'build-'));
// Blood asks for the version of a Clang even when it only writes IR, and Zig contains one.
const clang = join(scratch, 'clang');
writeFileSync(clang, `#!/bin/sh\nexec '${join(zig, 'zig')}' cc "$@"\n`, { mode: 0o755 });
try {
  for (const name of names) {
    const started = performance.now();
    const file = await build(name, TARGETS[name]);
    const size = (statSync(file).size / 1024 ** 2).toFixed(1);
    console.log(`${name}: ${size} MB in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  }
  writeFileSync(join(output, 'VERSION'), `${sourceDigest()}\n`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

async function build(name, { blood: triple, zig: target, cpu, link = [] }) {
  const modules = join(scratch, triple);
  if (!existsSync(modules)) {
    const env = {
      ...process.env,
      // Its caches would otherwise go to the home folder.
      HOME: join(toolchain, 'home'),
      BLOOD_CC: clang,
      ...(cpu && { BLOOD_CPU: cpu.blood }),
    };
    await run(join(blood, 'blood'), ['build', '--emit', 'ir', '--target', triple, '-o', modules], { cwd: source, env });
    prepare(modules, triple);
  }
  const file = join(output, engineName(name));
  const built = join(scratch, name);
  const env = {
    ...process.env,
    ZIG_GLOBAL_CACHE_DIR: join(toolchain, 'zig-cache'),
    ZIG_LOCAL_CACHE_DIR: join(scratch, 'zig-cache'),
  };
  const inputs = modulesIn(modules);
  const flags = ['-target', target, ...(cpu ? [`-mcpu=${cpu.zig}`] : []), '-O2', '-s', '-Wno-override-module'];
  await run(join(zig, 'zig'), ['cc', ...flags, ...inputs, ...link, '-o', built], { env });
  chmodSync(built, 0o755);
  // A process that runs the old one keeps it.
  renameSync(built, file);
  return file;
}

function modulesIn(folder) {
  const names = readdirSync(folder).filter((name) => name.endsWith('.ll'));
  return names.map((name) => join(folder, name));
}

/**
 * Make each module compile by itself. Messages about a trap refer to names
 * that another module defines by their distance, which the format of Intel
 * Macs cannot express, so every module gets its own copy.
 *
 * On Intel Macs the plain names of these functions still fill in the record
 * of before 2007, in which a file's kind is somewhere else.
 */
function prepare(folder, triple) {
  const modules = modulesIn(folder);
  const texts = modules.map((path) => readFileSync(path, 'utf8'));
  const names = new Map();
  for (const text of texts)
    for (const [, name, value] of text.matchAll(/^(@\.fn_[0-9a-f]+) = hidden unnamed_addr constant (.*)$/gm))
      names.set(name, value);
  for (const [at, path] of modules.entries()) {
    const own = (line, name) => (names.has(name) ? `${name} = private unnamed_addr constant ${names.get(name)}` : line);
    const text = texts[at].replace(/^(@\.fn_[0-9a-f]+) = external hidden constant .*$/gm, own);
    const isIntelMac = /^x86_64-.*(?:darwin|macos)/.test(triple);
    writeFileSync(path, isIntelMac ? text.replace(/@([fl]?stat|fstatat)\(/g, '@"$1$INODE64"(') : text);
  }
}

/** Names what the engine was built from, so an index knows when it has to be made anew. */
function sourceDigest() {
  const digest = createHash('sha256');
  const files = readdirSync(source, { recursive: true })
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => path.endsWith('.blood') && !path.startsWith('.blood/') && statSync(join(source, path)).isFile())
    .sort();
  for (const path of files) digest.update(`${path}\0`).update(readFileSync(join(source, path)));
  return digest.digest('hex').slice(0, 12);
}

/** Folder of a toolchain, downloaded the first time. */
async function install(name, { version, folders, url, hosts }) {
  if (!(host in hosts))
    throw new Error(`${name} has no build for ${host}. Use one of: ${Object.keys(hosts).join(', ')}`);
  const [archive, digest] = hosts[host];
  const folder = join(toolchain, `${name}-${version}`);
  if (existsSync(folder)) return folder;
  mkdirSync(toolchain, { recursive: true });
  const partial = mkdtempSync(join(toolchain, `${name}-`));
  const file = join(partial, 'archive');
  console.log(`Downloading ${url(archive)}`);
  const response = await fetch(url(archive));
  if (!response.ok) throw new Error(`${url(archive)} answered ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(file));
  const found = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (found !== digest) throw new Error(`${url(archive)} has digest ${found}, not ${digest}`);
  const content = join(partial, 'content');
  mkdirSync(content);
  await run('tar', ['xf', file, '-C', content, '--strip-components', String(folders)]);
  renameSync(content, folder);
  rmSync(partial, { recursive: true, force: true });
  return folder;
}

function run(command, args, options = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let told = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => (told += text));
    child.once('error', fail);
    child.once('close', (code) =>
      code === 0 ? done() : fail(new Error(`${command} stopped with ${code}\n${told.slice(0, 4000)}`)),
    );
  });
}
