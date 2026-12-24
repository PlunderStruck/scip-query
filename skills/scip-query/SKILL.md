---
name: scip-query
description: Answer questions about how TypeScript and JavaScript code fits together - who uses a symbol, how something works from start to effect, what a change can break, what repeats, what is unused, what an edit did. Use before and after a change that reaches other files, and when text search returns too much or cannot tell two names apart. Not needed when AGENTS.md or CLAUDE.md has a section about scip-query already, unless an answer looks wrong or that section leaves a question open.
---

# scip-query

Text search finds words. `scip-query` finds uses: it resolves names and types as the compiler does, tells two things with the same name apart, and follows a name through aliases, re-exports and inferred types.

Read files and search for text with your usual tools. Every command updates the index first, so there is nothing to start or refresh.

## Which command

| You want to know                                             | Command                                    |
| ------------------------------------------------------------ | ------------------------------------------ |
| Everything relevant before changing a symbol, file or folder | `scip-query context <target>`              |
| Every use of a symbol                                        | `scip-query refs <symbol>`                 |
| What calls a function and what it calls                      | `scip-query call-graph <symbol>`           |
| Its users, their users, and so on                            | `scip-query affected <symbol>`             |
| What a file imports, or what imports it                      | `scip-query deps <file>`, `rdeps <file>`   |
| The parts of a project or folder                             | `scip-query system [folder]`               |
| What a file declares                                         | `scip-query outline <file>`                |
| The source of several symbols or ranges at once              | `scip-query code <a> <b> src/api.ts:40-80` |
| Whether something like this exists already                   | `scip-query similar <file or symbol>`      |
| What my changes did to complexity, repeated code and imports | `scip-query review`                        |
| Which files use what I changed                               | `scip-query diff-impact`                   |
| Which files change together although no import connects them | `scip-query co-change <file>`              |
| What nothing uses, with all that only it needed              | `scip-query dead`                          |
| Take that out, checked by the compiler                       | `scip-query dead --patch \| git apply`     |
| Exports only their own file uses                             | `scip-query dead --exports`                |
| What is worth fixing                                         | `scip-query health`                        |
| Import circles, and the project's own dependency rules       | `scip-query cycles`, `architecture`        |

Ask the one question you have. Running every command is not a method. `scip-query <command> --help` lists the options.

Name a symbol as `parseConfig`, `Server.start`, `src/config.ts/parseConfig`, `src/config.ts:42`, or `react/useEffect` for what a package exports. When a name fits several, the answer says which one it took and lists the others.

## Read an answer

```
src/ui/
  calendar.ts  import 4; Calendar(): call 31, 58
```

A name below a folder is a file in it, a number is a line, and a name with a colon is the declaration around those lines. The most important rows come first, tests last. `… 40 more files (--full)` counts what is left out. `--json` prints everything for a program.

- A listed use was resolved, not guessed, so there is no need to confirm it with a text search. Lines that may use a method on a value of unknown type stand apart, below the rest.
- `Also declared by …` and `Uses may also go through …` name the same member in derived and in base types. Their uses are not in the list. A rename has to change all of them.
- No command sees a use that happens only by name at run time: a file a framework loads by its place, a computed method name, a string in a config. `dead` looks for the names of files and methods in settings, scripts and strings, and lists what it finds apart.
- `similar` compares structure. Whether two functions mean the same is for you to judge.

## Find out how something works

1. Start from the text you have: a route, an error message, a name. Then `context` on the function that holds it.
2. Go towards the start through the callers, until you reach a command, a route, an event or an export.
3. Go towards the effect through the calls, until you see what is written, sent or returned. Read those functions: a relation does not say what a condition decides.
4. Queues, events and registries connect code by a name. Search for that name as text to get to the other side.

Stop when you can say what starts it, what decides, what it changes and what comes back.

## Change something

1. Before: `context` on what you are about to change. `co-change <file>` names files that past commits had to change along with it.
2. Before you write something new, find a working feature that does something like it, and extend what it goes through. After you wrote a helper, `similar <file>` shows whether it repeats something.
3. After: `review` and `diff-impact`. Both compare with `HEAD`; add `--base <commit>` for committed work. Run `architecture` when files depend on each other in a new way. None of them runs the code, so run the type check and the tests too.
4. After a replacement, `refs <old symbol>` finds nothing.

Fix a finding, or accept it with a reason and commit the record this writes:

```bash
scip-query suppress complexity:src/parse.ts:parse --reason "One branch per token; splitting it hides the grammar"
```

Do not raise limits or widen architecture rules to get an empty report.

## When an answer looks wrong

`scip-query status` says what the index covers and leaves out, and `scip-query doctor` names the fix for each problem. If an answer contradicts the code, run `scip-query reindex --force` and ask again.
