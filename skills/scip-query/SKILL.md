---
name: scip-query
description: Answer questions about how code fits together - who uses a symbol, what a change can break, what repeats, what is unused, what an edit did. Use before and after a change that reaches other files, and when text search returns too much or cannot tell two names apart.
---

# scip-query

`scip-query` resolves names and types in TypeScript and JavaScript the way the compiler does, and answers from that. Text search finds words. This finds uses: it tells two things with the same name apart, and follows a name through aliases, re-exports and inferred types.

Read files and search for text with your usual tools. Every command updates the index first, so there is nothing to start, wait for or refresh.

## Which command

| You want to know                                             | Command                                               |
| ------------------------------------------------------------ | ----------------------------------------------------- |
| What the parts of this project or folder are                 | `scip-query system [folder]`                          |
| What a file declares                                         | `scip-query outline <file>`                           |
| Everything relevant before changing a symbol, file or folder | `scip-query context <target>`                         |
| Every use of a symbol                                        | `scip-query refs <symbol>`                            |
| What calls a function and what it calls                      | `scip-query call-graph <symbol>`                      |
| Its users, their users, and so on                            | `scip-query affected <symbol>`                        |
| What a file depends on, or what depends on it                | `scip-query deps <file>`, `scip-query rdeps <file>`   |
| The source of several symbols or ranges at once              | `scip-query code <selectors...>`                      |
| Whether something like this exists already                   | `scip-query similar <file or symbol>`                 |
| What my changes did to complexity, repeated code and imports | `scip-query review`                                   |
| Which files use what I changed                               | `scip-query diff-impact`                              |
| Which files change together although no import connects them | `scip-query co-change [file]`                         |
| What is worth fixing                                         | `scip-query health`                                   |
| What nothing uses, and what can go with it                   | `scip-query dead [folder]`, `scip-query cleanup-plan` |
| Which files import each other in a circle                    | `scip-query cycles`                                   |
| Whether the project keeps its own dependency rules           | `scip-query architecture`                             |

`scip-query <command> --help` lists the options. Ask the one question you have. Running every command is not a method.

## Name a symbol

- `parseConfig`, `Server.start`, `src/config.ts/parseConfig` or `src/config.ts:42` all work. So does a package's export: `react/useEffect`.
- When a name fits several symbols, the answer says which one it took and lists the others. Ask again with the file if it took the wrong one.
- A target nothing matches ends with exit code 1.

## Around a change

1. Before: `context` on what you are about to change. It shows the source, the users and what it uses.
2. Before you write a helper: search for one that exists. After you wrote it: `similar <file>` shows whether it repeats something.
3. After: `review` for what the edit did to functions, findings and imports, and `diff-impact` for the files that use what you changed. Both compare with `HEAD`. Add `--base <commit>` when the work is committed already.
4. When files depend on each other in a new way: `architecture`.

Neither command runs anything. Run the project's own type check and tests too.

## What an answer means

- `refs`, `deps`, `call-graph` and the like are resolved uses. A name whose type cannot be worked out is missing, not guessed. This happens with values typed `any` and with some heavily generic library types.
- No command sees a use that happens only by name while the program runs: a file a framework loads by its place, a method called through a computed name, a string in a config. Before you delete what `dead` or `cleanup-plan` lists, search for the name as text.
- `similar` finds code with the same structure. Whether two functions mean the same is for you to judge.
- A finding of `health` or `review` is a fact about the code, such as a complexity of 23 where the limit is 10. Whether it deserves a change is a judgment.
- When an answer leaves something out, it says how much, and which option shows the rest.

Other languages work through their own indexers, with the commands that need only names and files. `scip-query status` says what this project's index covers.

## Findings

Fix a finding, or accept it with a reason:

```bash
scip-query suppress complexity:src/parse.ts:parse --reason "One branch per token; splitting it hides the grammar"
```

Commit the record this writes in `.scipquery/suppressions`. It holds until one of the files it is about changes. Then look again. Do not raise limits, widen architecture rules or suppress in order to get an empty report.

`review --coverage <path>` and `health --coverage <path>` also find complex functions that tests barely reach. The path is the `coverage-final.json` that vitest, jest, nyc or c8 writes.

## For programs

`--json` prints the whole result, `--result-only` leaves out what surrounds it, and `--json-output <path>` writes it to a file. `review --check`, `health --check` and `architecture` exit with 1 when they find a violation.

## Longer work

| Task                                       | Skill                       |
| ------------------------------------------ | --------------------------- |
| Understand how something works             | `$scip-explore`             |
| Plan a change across several files         | `$scip-plan`                |
| Judge or improve the structure of the code | `$scip-architecture-review` |
| Check that a feature does what it promises | `$scip-integrity-audit`     |
| Install, repair or remove the tool         | `$scip-setup`               |
