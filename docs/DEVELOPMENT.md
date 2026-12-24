# Development

You need Node.js 22 or newer, and git.

```bash
git clone https://github.com/PlunderStruck/scip-query
cd scip-query
npm install
npm run build:engine
npm run build
npm test
```

`npm run build:engine` downloads the two toolchains it needs, [Blood](https://blood-lang.org) and [Zig](https://ziglang.org), checks them against digests in the script, and keeps them in `vendor/toolchain/`. Nothing has to be installed. It runs on Linux and on macOS with Apple silicon. After that, a build takes a few seconds. `npm run build:engine -- --all` builds the engine for every platform on one machine.

## Where things are

| Folder          | What is in it                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------- |
| `engine/`       | The indexing engine, in Blood: `ts` parses, `project` finds files, `infer` works out types, `emit` writes the index |
| `src/platform/` | Files, processes, git, locks                                                                                        |
| `src/storage/`  | Reading the index                                                                                                   |
| `src/reindex/`  | Building and updating it                                                                                            |
| `src/symbols/`  | From what a person types to a symbol                                                                                |
| `src/analysis/` | What several queries need: entry points, roles of files, git history                                                |
| `src/queries/`  | The answers, one file for each command                                                                              |
| `src/runtime/`  | The command line: options, output, configuration, setup                                                             |
| `skills/`       | What `install-skills` installs                                                                                      |
| `tests/`        | [Property tests](PROPERTY_TESTING.md), and models of the locking protocol                                           |
| `benchmarks/`   | Tasks to try the tool on with real agents                                                                           |

`.scipquery.json` says which part may use which. `npx scip-query architecture` checks it, or in a checkout `node dist/cli.js architecture`.

## Checks

| Command                 | What it does                                                 |
| ----------------------- | ------------------------------------------------------------ |
| `npm run typecheck`     | Checks the types of the source and of the tests              |
| `npm run lint`          | Prettier and ESLint                                          |
| `npm test`              | All tests, in two minutes or less                            |
| `npm run api:check`     | Builds, and compares the public types with the recorded ones |
| `npm run audit:prod`    | Looks for known problems in the dependencies                 |
| `npm run docs:commands` | Writes the [command reference](COMMAND_REFERENCE.md) again   |

CI runs all of it on Linux, macOS and Windows, on x64 and ARM.

## The public types

Programs import `scip-query` and its subpaths. `docs/api/scip-query.api.json` records every type they can see, and `npm run api:check` fails when one changes. If the change is meant, accept it:

```bash
npm run api:update -- --classification additive --reason "Say how many rows were left out."
```

`additive` means that programs written before still work. `breaking` means that some do not. `compatible-correction` is for types that did not describe what the code does. The command writes a record to `docs/api/changes/`. Commit it with the change.

## The index format

Two numbers decide whether an existing index can be used: `INDEX_FORMAT` in `src/storage/index-record.ts`, and the version of the engine, a digest of its source that `npm run build:engine` writes. Raise the first when the tables change. The second takes care of itself. An index with another number is built again. There are no migrations.

## Release

```bash
npm run release:npm -- --dry-run
npm run release:npm
```

This builds all engines, runs every check, packs the package once, and publishes exactly what it packed. If it fails half way, run it again: it asks npm how far it got.

Before that, write the version into `package.json` and `package-lock.json`, and what is new into `CHANGELOG.md`.
