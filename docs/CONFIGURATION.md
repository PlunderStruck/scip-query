# Configuration

`scip-query` works without any configuration. It finds the languages, reads the `tsconfig.json` files and follows `.gitignore`.

The project is the nearest folder, from where you are upwards, that has a `.scipquery.json` or is a git repository. In a folder that the repository ignores, it is that folder. `SCIP_QUERY_PROJECT_ROOT` names another one.

A file `.scipquery.json` in the root of the project holds what it cannot find out: rules for the architecture, code that something outside uses, and a few settings. You write it by hand, and `scip-query doctor` checks it. An editor that knows JSON schemas completes the keys when `$schema` is set.

```json
{
  "$schema": "https://unpkg.com/scip-query/docs/schemas/project-config.schema.json",
  "schemaVersion": 2
}
```

## Architecture

Name the parts of the project and say which may depend on which. `scip-query architecture` checks it, and `health` and `review` report violations too.

```json
{
  "schemaVersion": 2,
  "architecture": {
    "boundaries": [
      { "name": "domain", "paths": ["src/domain"] },
      { "name": "storage", "paths": ["src/storage"] },
      { "name": "api", "paths": ["src/api", "src/server.ts"] }
    ],
    "allowedDependencies": {
      "domain": [],
      "storage": ["domain"],
      "api": ["domain", "storage"]
    },
    "requireAcyclic": true,
    "testPaths": ["tests"]
  }
}
```

A path is a file, or a folder with everything below it. `src/api/*` means only the files directly in the folder. Give each file one boundary: a file that two of them claim counts for neither, and the report lists it.

A boundary with a row in `allowedDependencies` may depend on what the row lists and on nothing else. A boundary without a row is only described, not checked.

More rules, all off unless you set them:

| Key                         | What it demands                                                              |
| --------------------------- | ---------------------------------------------------------------------------- |
| `requireAcyclic`            | No circle of dependencies between boundaries                                 |
| `requireResolvedBoundaries` | No circle between the folders inside one boundary either                     |
| `requireCompletePolicy`     | Every boundary has a row in `allowedDependencies`                            |
| `requireCompleteCoverage`   | Every source file that is no test belongs to exactly one boundary            |
| `requireMinimalPolicy`      | Every allowed dependency is used, so that the list does not outlive the code |
| `maxBoundaryFanOut`         | How many other boundaries one may depend on                                  |
| `maxBoundaryFiles`          | How many files one may have. `maxFiles` on a boundary sets it for that one   |

`subUnits` on a boundary says what `requireResolvedBoundaries` looks at inside it: `"directory"` (the default) or `"file"`.

The tool knows the usual names of test files, and `testPaths` adds more. A test needs no boundary, counts for no limit and closes no circle. What it may depend on goes by its place:

- A test in the folders of a boundary keeps to the row of that boundary.
- When a file such as `pay.test.ts` in one of the `testPaths` tests a single file, it may use what the boundary of that file may use, also through others, and what may use that boundary.
- Any other test may depend on anything.

`architecture` lists tests that go beyond that. `health` and `review` leave them out.

## Code that something outside uses

A framework loads a file by its name. Another repository imports a module. Nothing in the project shows it, so `dead` would call the code unused. (A path that is put together, as in ``import(`./pages/${name}.js`)``, is no such case: every file it fits counts as used.) `entryRoots` names it:

```json
{
  "schemaVersion": 2,
  "entryRoots": {
    "pathPrefixes": ["src/plugins/"],
    "files": ["scripts/nightly.ts"],
    "symbolPatterns": ["src/hooks/`.*`/on[A-Z].*\\(\\)\\.$"]
  }
}
```

| Key              | What it keeps                                                                      |
| ---------------- | ---------------------------------------------------------------------------------- |
| `pathPrefixes`   | Every file whose path starts like this, with its exports                           |
| `files`          | These files, with their exports                                                    |
| `symbolPatterns` | Declarations whose full name fits a regular expression. `--json` prints full names |
| `qualifiedVars`  | Clojure vars, such as `my.app/start`                                               |

What this code uses is in use as well. The tool finds many entries by itself: what `package.json` names, configuration files of common tools, scripts in HTML pages, and the file conventions of common frameworks.

For one declaration, a comment on the line above does the same:

```ts
// scip-query: ignore-dead - called by the native side
export function onResume() {}
```

## Files that change together on purpose

`health` lists files that commits keep changing together although no import connects them. Declare a pair that is meant to be like that, and it leaves the pair out:

```json
{
  "schemaVersion": 2,
  "declaredCouplings": [
    {
      "name": "wire format",
      "files": ["src/protocol.ts", "firmware/protocol.h"],
      "reason": "Both ends describe the same messages."
    }
  ]
}
```

## Other settings

| Key                          | What it does                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `languages`                  | Index only these, instead of what the project contains                                                             |
| `indexerConcurrency`         | How many languages other than TypeScript and JavaScript to index at the same time                                  |
| `dbPath`                     | A folder inside the project for the index, instead of the user's cache folder                                      |
| `indexer.clojure.configPath` | The configuration for the Clojure indexer                                                                          |
| `suppressions`               | Accepted findings. `scip-query suppress` writes them to [files of their own](FINDINGS.md#accept-a-finding) instead |

`watch`, `semantic`, `locality`, `coverageContracts` and `docs` belonged to features that no longer exist. A file that has them still works, and `doctor` names them.

## Environment variables

| Variable                         | What it does                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------- |
| `SCIP_QUERY_CACHE_DIR`           | The folder for the index of this project. Do not share one between projects                  |
| `XDG_CACHE_HOME`                 | Where `scip-query/projects/…` goes when nothing else is said. The default is `~/.cache`      |
| `SCIP_QUERY_PROJECT_ROOT`        | The project to answer about, instead of the one around the current folder                    |
| `SCIP_QUERY_INDEX_DB`            | Answer from this index file as it is, without bringing it up to date                         |
| `SCIP_QUERY_SKILLS_HOME`         | The home folder to install skills into                                                       |
| `SCIP_QUERY_UPDATE_CHECK=0`      | Do not ask npm once a day whether there is a newer version. `NO_UPDATE_NOTIFIER` does it too |
| `SCIP_QUERY_INDEXER_TIMEOUT_MS`  | How long the indexer of another language may take                                            |
| `SCIP_QUERY_INDEXER_CONCURRENCY` | The same as `indexerConcurrency`                                                             |
| `SCIP_QUERY_ENGINE`              | Another build of the indexing engine                                                         |
| `SCIP_QUERY_DEBUG=1`             | Print the stack of an error                                                                  |
