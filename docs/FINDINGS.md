# Findings

`scip-query health` looks at the whole project and says where to begin. `scip-query review` compares it with a commit, `HEAD` unless you name another with `--base`, and shows what the change made better or worse. Both use the same rules.

| Rule                | What it reports                                                                                                                                          | Certain |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `broken-dependency` | An import of a project file that leads to nothing, unless git ignores that file                                                                          | no      |
| `architecture`      | A dependency that the [rules of the project](CONFIGURATION.md#architecture) forbid                                                                       | yes     |
| `dependency-cycle`  | Files that import each other in a circle while they load                                                                                                 | yes     |
| `complexity`        | A function with a cyclomatic complexity over 10 or a cognitive complexity over 15                                                                        | yes     |
| `crap`              | A complex function that tests barely reach. Needs a [coverage report](#coverage)                                                                         | yes     |
| `unfinished`        | A function that says itself that it still has to be written, such as one that only throws "not implemented"                                              | no      |
| `duplication`       | Functions with the same body, also after renaming. In `review` also a new function that nearly repeats another, or whose calls others still make by hand | no      |

"Certain" findings follow from the code alone. Whether the others are a problem depends on what the code is for: a missing file may be one that a build step generates, and two equal functions may answer to different rules.

`--check` makes the command exit with 1 when there is a certain finding that nobody accepted. For `review` it counts only what the change caused or made worse, which suits a continuous integration job:

```bash
scip-query review --base origin/main --check
```

## What is looked at

Code that ships. Tests, fixtures and benchmarks are left out unless you add `--include-tests`, and generated or vendored files unless you add `--include-generated`. The answer says how many files that was. Paths after the command narrow it to files and folders, `--only <rule>` to one kind of finding, and `--full` prints every row and what makes up each finding.

These two commands read TypeScript and JavaScript only.

## How the numbers come about

**Cyclomatic complexity** counts the ways through a function: one, plus one for each `if`, loop, `case`, `catch`, `&&`, `||`, `??` and conditional expression.

**Cognitive complexity** counts how hard it is to follow: a branch inside a branch weighs more than two side by side.

A function inside another one counts on its own, not for the one around it.

**Duplicated functions** have bodies of at least 50 tokens. Two bodies are the same when they differ only in the names they declare themselves. `scip-query similar` also finds near-copies, which share at least 80% of their tokens in the same order.

**An import circle** matters when it is needed while the modules load. Circles that exist only through types, or through an `import()` or a `require()` inside a function, do no harm and are left out. An import whose names are only used as types counts as a type import, also without the word `type`, because the compiler takes it out.

## The way out of a circle

For each circle `health` says what to do so that nothing is left of it. `scip-query health --only dependency-cycle --full` prints every step:

```console
Files that import each other in a circle: 2
  2 files in src/shop/: cart.ts:1 → price.ts:1 → cart.ts
    Move 1 declaration, 3 lines, so that each file needs only those above it:
      cart.ts ← renderPrice 10-12 from price.ts
    id dependency-cycle:src/shop/cart.ts+src/shop/price.ts
  2 files in src/shop/: index.ts:3 → order.ts:2 → index.ts
    Point 1 import at the files that declare what they bring:
      order.ts:2 index.ts → cart.ts
    id dependency-cycle:src/shop/index.ts+src/shop/order.ts
```

- **Imports to point somewhere else.** They go through a file that only passes a name on, such as an `index.ts`. Many circles exist only because of those. `(import type)` after one means that it brings only types and the word `type` ends it.
- **Uses to give up.** A function in one file calls one in another, and that one calls the first. When both are short, the plan puts them into one file. When they are not, it names the use that has to go: hand in what the function calls as a parameter, for example.
- **Declarations to move,** with the lines they have now. When there are several files, they stand in an order in which each needs only those above it. `(new file)` holds what belongs together there and has no place yet. `without` names static members of a class that stay behind.

The plan moves as few lines as it can find, and only what is declared at the top level of a file or as a static member of a class. What a file runs when it loads stays where it is.

## What to start with

`health` begins with a short list of files. A file stands high when its functions are far over the limits and when many of the last commits changed it, because a file that is hard to follow costs time whenever somebody has to work in it. Without a git history only the first counts.

After the findings it lists files that commits keep changing together although no import connects them. Such a pair often repeats something that should be in one place. When it is meant to be like that, [say so](CONFIGURATION.md#files-that-change-together-on-purpose).

## Coverage

A complex function with good tests is a smaller risk than one without. To include that, give the command the report of a test run:

```bash
npx vitest run --coverage --coverage.reporter=json
scip-query health --coverage coverage/coverage-final.json
```

Vitest, Jest, nyc and c8 all write this file (`coverage-final.json`, the Istanbul format). The score is CRAP, from "change risk anti-patterns": complexity² × (share of lines not tested)³ + complexity. A function from 30 up is a finding. With all lines tested, that takes a complexity of 30. With none tested, 5.

A file that changed after the tests ran is not rated, because the report no longer describes it. The output says how many functions were measured and how many files were left out for that reason or because the report does not mention them.

## Accept a finding

Fix it, or say why it is right as it is:

```bash
scip-query suppress complexity:src/parse.ts:parse \
  --reason "One branch per token; splitting it hides the grammar"
```

This writes a small file into `.scipquery/suppressions`. Commit it. It records the reason, the kind of reason (`--reason-code`), and the content of the files it is about.

- When one of those files changes, the record no longer counts, and the finding comes back with a note. Look again, then run the command with `--replace`.
- `--evidence config:package.json` names another file that supports the reason, and `--expires-at` sets a date.
- `health` and `review` say how many findings are accepted.

A comment can do the same in place, for `dead`:

```ts
// scip-query: ignore-dead - loaded by name from the plugin folder
export function setup() {}
```

Do not raise limits or accept findings only to get an empty report. Then the report tells nobody anything.
