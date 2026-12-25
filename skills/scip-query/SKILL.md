---
name: scip-query
description: Answer questions about how TypeScript and JavaScript code fits together - what the parts of a system are, how something works from start to effect, who uses a symbol, what a change can break, where the code is a mess and what can go. Use before and after a change that reaches other files, and when text search returns too much or cannot tell two names apart. Not needed when AGENTS.md or CLAUDE.md has a section about scip-query already, unless an answer looks wrong or that section leaves a question open.
---

# scip-query

Text search finds words. `scip-query` finds connections: it resolves names and types as the compiler does, tells two things with the same name apart, and follows a name through aliases, re-exports and inferred types.

Read files and search for text with your usual tools. Every command updates the index first, so there is nothing to start or refresh.

## Which command

| You want to know                                                 | Command                                    |
| ---------------------------------------------------------------- | ------------------------------------------ |
| The parts of a project or folder, how they connect, its starts   | `scip-query map [folder]`                  |
| What a file declares, who uses that, and what it needs           | `scip-query map <file>`                    |
| What leads to some code, and what it sets off                    | `scip-query trace <target>`                |
| How one thing leads to another                                   | `scip-query trace <from> <to>`             |
| Every line that uses a symbol                                    | `scip-query refs <symbol>`                 |
| The source of several symbols or lines at once                   | `scip-query code <a> <b> src/api.ts:40-80` |
| Whether something like this exists already                       | `scip-query similar <file or symbol>`      |
| What my change did, and which other files use what I changed     | `scip-query review`                        |
| Where the code is a mess, what to fix first, how to end a circle | `scip-query health`                        |
| What nothing uses, with all that only it needed                  | `scip-query dead`                          |
| Take that out, checked by the compiler                           | `scip-query dead --patch \| git apply`     |
| Exports only their own file uses                                 | `scip-query dead --exports`                |
| Whether the dependency rules of the project hold                 | `scip-query architecture`                  |

Ask the one question you have. Running every command is not a method. `scip-query <command> --help` lists the options.

Name a symbol as `parseConfig`, `Server.start`, `src/config.ts/parseConfig`, `src/config.ts:42`, or `react/useEffect` for what a package exports. Code that has no name goes by the text it is registered with, and what answers a request by `'POST /api/pay'`. When a name fits several, the answer says which one it took and lists the others.

## Read an answer

- A name below a folder is a file in it, and a number is a line. The most important rows come first. `… 40 more files (--full)` counts what is left out.
- What is listed was resolved, not guessed, so there is no need to confirm it with a text search. Lines that may use a method on a value of unknown type stand apart, below the rest.
- In a trace, `?` marks a call through an interface or a base class, so something else may run. `^` stands elsewhere in the tree with its calls. `[stripe]` is a package it calls, and `with db` a value the project makes once, such as a client or a table. `(by text)` leads from a request, an event or a job to what answers it, and `(by path)` from a link to its page.
- `Also declared by …` and `Uses may also go through …` name the same member in derived and in base types. Their uses are not in the list. A rename has to change all of them.
- No command sees a name that is only put together at run time or stands in a database: a computed method, the kind of a stored job. Search for it as text to get to the other side.

## Find out how something works

1. `map` for the parts, then `map <folder>` for the one that matters.
2. `trace` the route, command or function that starts it. What it sets off shows the packages and tables at the end, without opening a file.
3. `code` for the functions that decide something. A trace does not say what a condition checks.

Stop when you can say what starts it, what decides, what it changes and what comes back.

## Untangle code

1. `health` names the files to start with, what ends each circle of imports, and files that change together although nothing connects them. `health <folder>` keeps to a folder, and `health --only <rule>` prints all findings of one kind.
2. Take out first what nobody needs: `dead --patch | git apply`. Every line gone is one less to untangle.
3. For a circle, take the steps of `health --only dependency-cycle --full` in their order: point imports at the file that declares the name, give up the uses that go around, move the declarations. When all are done, no circle is left. A new file gets one name for what goes there together.
4. Work on one file at a time. `map <file>` shows who depends on what in it, which is where it can be split. `similar <file>` finds the copies to join.
5. After each step, `review`, the type check and the tests. `review` compares with `HEAD`; add `--base <commit>` for committed work. It does not run the code.

Fix a finding, or accept it with a reason and commit the record this writes:

```bash
scip-query suppress complexity:src/parse.ts:parse --reason "One branch per token; splitting it hides the grammar"
```

Do not raise limits or widen architecture rules to get an empty report.

## When an answer looks wrong

`scip-query doctor` says what the index covers and leaves out, and names the fix for each problem. If an answer contradicts the code, run `scip-query doctor --rebuild` and ask again.
