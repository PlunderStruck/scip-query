# Command reference

<!-- Written by `npm run docs:commands`. Do not edit. -->

Every command, as `scip-query <command> --help` shows it.
[What to ask when](AGENT_GUIDE.md) says which one answers which question, and
[JSON output](CLI_JSON_OUTPUT.md) what the JSON looks like.

Every command also takes:

| Option                 | What it does                                           |
| ---------------------- | ------------------------------------------------------ |
| `--json`               | Print the whole result as JSON                         |
| `--result-only`        | JSON without what surrounds the result                 |
| `--json-output <path>` | Write the JSON result to a file instead of printing it |

## Find your way

### `map [target]`

The parts of the project or a folder and how they connect, or what a file declares and who uses it.

| Option   | What it does                                                |
| -------- | ----------------------------------------------------------- |
| `--full` | Print everything, not the largest parts and the first files |

```bash
scip-query map
scip-query map src/queries
scip-query map src/service.ts
```

### `trace <target> [to]`

What leads to some code and what it sets off, step by step across files, or the way from it to another.

| Option        | What it does                                                                       |
| ------------- | ---------------------------------------------------------------------------------- |
| `--depth <n>` | Steps to follow each way (default: as many as fit)                                 |
| `--full`      | Follow 2000 calls each way instead of 40, also into helpers the whole project uses |

```bash
scip-query trace parseConfig
scip-query trace 'POST /api/pay'
scip-query trace src/routes/pay.ts chargeCard
```

### `refs <symbol>`

Every line that uses a symbol, with its code when there are at most 40.

| Option   | What it does                        |
| -------- | ----------------------------------- |
| `--full` | Print every line, not the first 200 |

```bash
scip-query refs parseConfig
scip-query refs src/config.ts:42
scip-query refs react/useEffect
```

### `code <what...>`

The source of functions, types and other declarations by their names, or of lines.

| Option   | What it does                                  |
| -------- | --------------------------------------------- |
| `--full` | Print everything whole, also beyond 400 lines |

```bash
scip-query code parseRequest Store.load
scip-query code '/api/pay' src/web.ts:10-40
```

## Before and after a change

### `review [paths...]`

What the current changes did to functions, findings and imports, compared with a Git commit.

| Option                | What it does                                                                         |
| --------------------- | ------------------------------------------------------------------------------------ |
| `--base <ref>`        | Commit to compare the working tree with (default HEAD)                               |
| `--include-tests`     | Also tests, fixtures and benchmarks                                                  |
| `--include-generated` | Also generated files and copies of other projects                                    |
| `--coverage <path>`   | The coverage-final.json of a test run, to find complex functions with too few tests  |
| `-n, --limit <n>`     | Rows per list (default 20)                                                           |
| `--full`              | Print every row, what makes up each finding, and findings the change did not cause   |
| `--check`             | Exit 1 when a new or worse finding follows from the code alone and is not suppressed |

```bash
scip-query review
scip-query review --base main
```

## Clean up

### `health [paths...]`

Where the project is a mess and what to fix first: complex files, import circles, repeated code, broken rules.

| Option                | What it does                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `--only <rule>`       | Only one kind of finding: broken-dependency, architecture, dependency-cycle, complexity, crap, unfinished, duplication |
| `--include-tests`     | Also tests, fixtures and benchmarks                                                                                    |
| `--include-generated` | Also generated files and copies of other projects                                                                      |
| `--coverage <path>`   | The coverage-final.json of a test run, to find complex functions with too few tests                                    |
| `-n, --limit <n>`     | Findings per rule (default 5, or 40 with --only)                                                                       |
| `--full`              | Print every finding and what makes it up                                                                               |
| `--check`             | Exit 1 when a finding follows from the code alone and is not suppressed                                                |

```bash
scip-query health
scip-query health src/payments src/orders
scip-query health --only dependency-cycle --full
```

### `similar [target] [other]`

Near-copies in the project or a folder, what resembles one symbol or the functions of a file, or two functions side by side.

| Option                 | What it does                                                            |
| ---------------------- | ----------------------------------------------------------------------- |
| `--min-similarity <n>` | Least share of code in common, 0-1 (default 0.8, or 0.65 with a target) |
| `--include-tests`      | Also tests, fixtures and benchmarks                                     |
| `--include-generated`  | Also generated files and copies of other projects                       |
| `-n, --limit <n>`      | Groups (default 15), or rows per function (default 5, or 3 for a file)  |
| `--full`               | Print every group and every function                                    |

```bash
scip-query similar
scip-query similar src/payments
scip-query similar src/new-helper.ts
scip-query similar createReader openReader
```

### `dead [paths...]`

Files and code nothing uses, with all that only they needed, and what only tests use.

| Option        | What it does                                                                           |
| ------------- | -------------------------------------------------------------------------------------- |
| `--patch`     | Print a patch for git apply that takes it out, once the compiler finds nothing missing |
| `--exports`   | Also exports only their own file uses                                                  |
| `--published` | Also what published packages offer and nothing here uses                               |
| `--full`      | Print every row, not only the largest of each kind, and what used each of them         |

```bash
scip-query dead
scip-query dead src/legacy --patch | git apply
```

### `architecture`

Whether the project keeps the boundaries and dependency rules in its .scipquery.json.

| Option   | What it does                                             |
| -------- | -------------------------------------------------------- |
| `--full` | Print every row, and every dependency between boundaries |

```bash
scip-query architecture
```

## Index and setup

### `setup`

Tell your agents about scip-query, build the index of this project, and say what is missing.

| Option              | What it does                                                                 |
| ------------------- | ---------------------------------------------------------------------------- |
| `--yes`             | Do what is recommended without asking, which it also does outside a terminal |
| `--install-missing` | Also install missing indexers of other languages, at reviewed versions       |
| `--global`          | Only install the skill, which tells your agents about it in every project    |

```bash
scip-query setup
scip-query setup --yes
scip-query setup --global
```

### `doctor`

What the index covers and leaves out, and what is wrong with it, the configuration or the indexers.

| Option                  | What it does                                                 |
| ----------------------- | ------------------------------------------------------------ |
| `--rebuild`             | First build the index anew; every query updates it by itself |
| `--trust-project-tools` | Rebuild, and allow indexers installed inside this project    |

```bash
scip-query doctor
scip-query doctor --rebuild
```

### `suppress <id>`

Accept a finding of health or review, with a reason, in .scipquery/suppressions.

| Option                       | What it does                                                                                                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--reason <text>`            | Why the finding does not call for a change (required)                                                                                                                                                              |
| `--reason-code <code>`       | The kind of reason (default accepted): accepted, entry-surface, generated-code, compatibility-shim, reflection-or-registration, test-fixture, intentional-twin, historical-coupling-ended, detector-counterexample |
| `--evidence <kind:referent>` | What else shows it, such as config:package.json; can be repeated                                                                                                                                                   |
| `--base <ref>`               | For a finding of review --base: the same commit                                                                                                                                                                    |
| `--expires-at <iso>`         | Until this date                                                                                                                                                                                                    |
| `--replace <revision>`       | Replace the earlier decision that has this revision                                                                                                                                                                |

```bash
scip-query suppress complexity:src/parse.ts:parse --reason "One branch per token; splitting it hides the grammar"
```

### `uninstall`

Remove the skill, or what setup wrote into this project.

| Option      | What it does                                                                           |
| ----------- | -------------------------------------------------------------------------------------- |
| `--global`  | Remove the skill                                                                       |
| `--project` | Remove its hooks, and the notes that older versions wrote into AGENTS.md and CLAUDE.md |
| `--dry-run` | Only say what would be removed                                                         |
| `--verbose` | Also list the skills of others that stay                                               |

```bash
scip-query uninstall --dry-run
scip-query uninstall --project
```
