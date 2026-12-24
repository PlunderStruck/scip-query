# Command reference

<!-- Written by `npm run docs:commands`. Do not edit. -->

Every command, as `scip-query <command> --help` shows it.
[What to ask when](AGENT_GUIDE.md) says which one answers which question, and
[JSON output](CLI_JSON_OUTPUT.md) what the JSON looks like.

Every command but `init`, `setup-agent` and `install-skills` also takes:

| Option                 | What it does                                           |
| ---------------------- | ------------------------------------------------------ |
| `--json`               | Print the whole result as JSON                         |
| `--result-only`        | JSON without what surrounds the result                 |
| `--json-output <path>` | Write the JSON result to a file instead of printing it |

## Find your way

### `system [folder]`

The parts of a project or folder, and which part depends on which.

| Option   | What it does                                              |
| -------- | --------------------------------------------------------- |
| `--full` | Print every part and dependency, not the 40 and 5 largest |

```bash
scip-query system
scip-query system src/queries
```

### `outline <file>`

What a file declares, nested as in the file, with line ranges.

| Option         | What it does                                              |
| -------------- | --------------------------------------------------------- |
| `--signatures` | Also the start of each signature                          |
| `--full`       | Print every declaration, also in files with more than 200 |

```bash
scip-query outline src/service.ts
```

### `refs <symbol>`

Every line that uses a symbol, and how.

| Option   | What it does                        |
| -------- | ----------------------------------- |
| `--full` | Print every line, not the first 200 |

```bash
scip-query refs parseConfig
scip-query refs src/config.ts:42
scip-query refs react/useEffect
```

### `code <selectors...>`

The source of symbols, line ranges, or what files export.

| Option                      | What it does                                                                    |
| --------------------------- | ------------------------------------------------------------------------------- |
| `-C, --context <n>`         | Lines to add above and below (default 0)                                        |
| `--bindings`                | Also constants the source uses and does not show                                |
| `--local-calls`             | For a line range, also the functions of the same file that it calls             |
| `--members <exported\|all>` | For a file, what it exports and needs for that, or all of it (default exported) |
| `--full`                    | Print symbols and files whole, also beyond 400 lines                            |

```bash
scip-query code parseRequest handleRequest
scip-query code src/api.ts src/web.ts:10-40
```

### `call-graph <symbol>`

What calls a function and what it calls, with the line of each call.

| Option   | What it does                      |
| -------- | --------------------------------- |
| `--full` | Print every row, not the first 60 |

```bash
scip-query call-graph parseConfig
```

### `deps <file>`

The files of the project that a file depends on.

| Option   | What it does                       |
| -------- | ---------------------------------- |
| `--full` | Print every file, not the first 60 |

```bash
scip-query deps src/api.ts
```

### `rdeps <file>`

The files of the project that depend on a file.

| Option   | What it does                       |
| -------- | ---------------------------------- |
| `--full` | Print every file, not the first 60 |

```bash
scip-query rdeps src/api.ts
```

## Before and after a change

### `context <target>`

What to know before changing a symbol, file or folder: its source, who uses it and what it uses.

| Option               | What it does                                       |
| -------------------- | -------------------------------------------------- |
| `--impact-depth <n>` | How many steps of indirect users to follow         |
| `-s, --scope <path>` | Only indirect users in files at or below this path |
| `--full`             | Print every row and all of the source              |

```bash
scip-query context parseSymbol
scip-query context src/service.ts
scip-query context src/queries
```

### `affected <symbol>`

Everything that could notice a change to a symbol: its users, their users, and so on.

| Option               | What it does                                     |
| -------------------- | ------------------------------------------------ |
| `--max-depth <n>`    | How many steps to follow (default 5)             |
| `--full`             | Follow every step, and print every file and name |
| `-s, --scope <path>` | Only files at or below this path                 |

```bash
scip-query affected parseConfig
scip-query affected parseConfig --scope src/api
```

### `diff-impact`

The symbols the current changes touch, and the files that use them.

| Option         | What it does                                           |
| -------------- | ------------------------------------------------------ |
| `--base <ref>` | Commit to compare the working tree with (default HEAD) |
| `--full`       | Print every file and name, not the first 60 files      |

```bash
scip-query diff-impact
scip-query diff-impact --base main
```

### `co-change [file]`

Files that commits keep changing together although nothing in the code connects them.

| Option               | What it does                                                          |
| -------------------- | --------------------------------------------------------------------- |
| `--min-together <n>` | Commits that must have changed both files (default 4, for one file 2) |
| `-n, --limit <n>`    | Pairs to report (default 20)                                          |
| `--all`              | Also pairs that a dependency already connects                         |

```bash
scip-query co-change
scip-query co-change src/runtime/config.ts
```

### `review`

What the current changes did to functions, findings and imports, compared with a Git commit.

| Option                | What it does                                                                         |
| --------------------- | ------------------------------------------------------------------------------------ |
| `--base <ref>`        | Commit to compare the working tree with (default HEAD)                               |
| `-s, --scope <path>`  | Only files at or below this path                                                     |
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

### `health`

Broken imports, import circles, architecture violations, complex functions and repeated code.

| Option                | What it does                                                                        |
| --------------------- | ----------------------------------------------------------------------------------- |
| `-s, --scope <path>`  | Only files at or below this path                                                    |
| `--include-tests`     | Also tests, fixtures and benchmarks                                                 |
| `--include-generated` | Also generated files and copies of other projects                                   |
| `--coverage <path>`   | The coverage-final.json of a test run, to find complex functions with too few tests |
| `-n, --limit <n>`     | Findings per rule (default 5)                                                       |
| `--full`              | Print every finding and what makes it up                                            |
| `--check`             | Exit 1 when a finding follows from the code alone and is not suppressed             |

```bash
scip-query health
scip-query health --scope src/queries --full
```

### `similar [target] [other]`

Near-copies in the project, what resembles one symbol or the functions of one file, or two functions side by side.

| Option                 | What it does                                                                     |
| ---------------------- | -------------------------------------------------------------------------------- |
| `--min-similarity <n>` | Least share of code in common, 0-1 (default 0.8, or 0.65 with a target)          |
| `-s, --scope <path>`   | Only files at or below this path; without a target, groups with a function there |
| `--include-tests`      | Also tests, fixtures and benchmarks                                              |
| `--include-generated`  | Also generated files and copies of other projects                                |
| `-n, --limit <n>`      | Groups (default 20), or rows per function (default 5)                            |
| `--full`               | Print every group and every function                                             |

```bash
scip-query similar
scip-query similar src/new-helper.ts
scip-query similar createReader openReader
```

### `dead [scope]`

Files and code nothing uses, or only tests use.

| Option          | What it does                                                                 |
| --------------- | ---------------------------------------------------------------------------- |
| `--min-loc <n>` | Leave out what is shorter than this many lines                               |
| `--exports`     | Also exports only their own file uses                                        |
| `--full`        | Print every row, not the 30 largest of each kind, and what imports the files |

```bash
scip-query dead
scip-query dead src/lib --min-loc 10
```

### `cleanup-plan [scope]`

What to delete: unused files and code, and everything only they needed.

| Option     | What it does                                                                          |
| ---------- | ------------------------------------------------------------------------------------- |
| `--verify` | Check that nothing left behind needs what goes, with the compiler and nothing written |
| `--patch`  | Check it, then print it as a patch for git apply                                      |
| `--full`   | Print every row, and what used each of them                                           |

```bash
scip-query cleanup-plan src/legacy
scip-query cleanup-plan --patch | git apply
```

### `cycles`

Files that import each other in a circle, with the shortest way around and its import lines.

| Option               | What it does                                                            |
| -------------------- | ----------------------------------------------------------------------- |
| `-s, --scope <path>` | Only circles with a file at or below this path                          |
| `--include-tests`    | Also circles with tests, fixtures and benchmarks                        |
| `--full`             | Also circles that do nothing while modules load, and every file of each |

```bash
scip-query cycles
```

### `architecture`

Whether the project keeps the boundaries and dependency rules in its .scipquery.json.

| Option               | What it does                                             |
| -------------------- | -------------------------------------------------------- |
| `-s, --scope <path>` | Only files at or below this path                         |
| `--full`             | Print every row, and every dependency between boundaries |

```bash
scip-query architecture
```

## Index and setup

### `setup`

Everything at once: skills for agents, project instructions, an index, and what is still missing.

| Option              | What it does                                                          |
| ------------------- | --------------------------------------------------------------------- |
| `--guided`          | Ask what to do, which it also does in a terminal without --yes        |
| `--yes`             | Do what is recommended without asking                                 |
| `--no-skills`       | Leave the skills out, which belong to the user and not to the project |
| `--install-missing` | Also install missing indexers, at reviewed versions                   |

```bash
scip-query setup
scip-query setup --yes --install-missing
```

### `reindex`

Update the index now; every query also does this itself.

| Option                      | What it does                                        |
| --------------------------- | --------------------------------------------------- |
| `-l, --language <lang>`     | Index only this language; can be repeated           |
| `--force`                   | Rebuild everything instead of updating what changed |
| `--allow-partial`           | Also write the index when a language fails          |
| `--trust-project-tools`     | Allow indexers installed inside this project        |
| `--install-missing`         | Install missing indexers, at reviewed versions      |
| `--indexer-concurrency <n>` | Languages to index at the same time                 |

```bash
scip-query reindex
scip-query reindex --force
```

### `status`

Whether the index is up to date, when it was updated, and what it leaves out.

### `doctor`

What is wrong with the configuration, the indexers or the index.

### `init`

Create a .scipquery.json for this project.

### `config-validate`

Check .scipquery.json and the recorded suppressions.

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

### `setup-agent`

Write how to use scip-query into AGENTS.md and CLAUDE.md.

### `install-skills`

Install the skills for Claude Code, Codex and other agents.

### `uninstall`

Remove the skills, or what setup wrote into this project.

| Option      | What it does                                      |
| ----------- | ------------------------------------------------- |
| `--global`  | Remove the skills                                 |
| `--project` | Remove what it wrote into AGENTS.md and CLAUDE.md |
| `--dry-run` | Only say what would be removed                    |
| `--verbose` | Also list the skills of others that stay          |

```bash
scip-query uninstall --dry-run
scip-query uninstall --project
```
