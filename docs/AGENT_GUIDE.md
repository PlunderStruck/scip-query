# What to ask when

`scip-query` answers questions about how TypeScript and JavaScript code fits together. It resolves names and types as the compiler does, so it knows that two functions called `parse` are different, and that a name imported under another name is the same.

Every command brings the index up to date before it answers. There is nothing to start and nothing to refresh.

Read files and search for text with your usual tools. The [command reference](COMMAND_REFERENCE.md) lists every option.

## I do not know this code

```bash
scip-query system
scip-query system src/payments
scip-query outline src/payments/service.ts
```

`system` shows the parts of the project and what depends on what. With a folder it shows the parts of that folder. `outline` shows what one file declares, with line ranges.

## I am about to change something

```bash
scip-query context chargeCard
scip-query context src/payments/service.ts
```

`context` is the one to start with. For a symbol, it prints the source, every place that uses it, what it uses, who is affected through those users, and how often the file changed lately. For a file, it prints what the file exports and who uses each export. It also takes a folder.

More on one point:

| Question                                                  | Command                                             |
| --------------------------------------------------------- | --------------------------------------------------- |
| Every use, with its kind: call, import, type, JSX         | `scip-query refs chargeCard`                        |
| Callers and callees, with the line of each call           | `scip-query call-graph chargeCard`                  |
| Who notices in the end, through any number of steps       | `scip-query affected chargeCard`                    |
| The same for whole files                                  | `scip-query deps <file>`, `scip-query rdeps <file>` |
| Files that past commits had to change along with this one | `scip-query co-change <file>`                       |

`co-change` finds what no import shows: a schema and the code that repeats it, a command and its documentation.

## I am about to write a helper

Search for one that exists. After you wrote yours, check it:

```bash
scip-query similar src/payments/format-amount.ts
scip-query similar formatAmount formatPrice
```

The first shows functions elsewhere that resemble the ones in the file. The second puts two functions side by side.

## I changed something

```bash
scip-query review
scip-query diff-impact
```

`review` compares the working tree with `HEAD`: which functions became more complex, what now repeats other code, which imports lead nowhere, which circles are new, and which functions still do by hand what a new helper does. `diff-impact` lists the symbols you touched and the files that use them. Both take `--base <commit>`.

Neither runs your code. Run the type check and the tests as well.

If the project declares boundaries, `scip-query architecture` checks them.

## I want to clean up

```bash
scip-query health
scip-query dead src/legacy
scip-query dead src/legacy --patch | git apply
```

`health` lists what is worth a look, such as complex functions, repeated code and broken imports.

`dead` lists the files and the code that nothing uses, together with everything that only they needed. It follows files that are loaded by a path the code puts together or lists, in a worker or in a process of their own. Next to that it says what you have to judge yourself:

- Files that nothing imports, but that a setting, a script or a comment names, with the place.
- Values that nobody reads although making them does something, such as `const app = register()`. They stay.
- What only tests use.
- Where code loads files by a path that only running it tells.

With `--patch` you get a patch for `git apply`, but only if the TypeScript compiler finds nothing missing afterwards. An import stays as `import './setup'` when nothing else loads that file and loading it does something.

No command sees a use that exists nowhere in the project: a route that a framework finds by its file name, a file that another repository loads. The tool knows the usual frameworks. For the rest there is [`entryRoots`](CONFIGURATION.md#code-that-something-outside-uses).

## Read an answer

```console
$ scip-query refs parseDate

9 lines in 5 files
  src/dates/
    index.ts  export 3
    range.ts  import 1; DateRange.from(): call 12, 19
  src/ui/calendar.ts  import 4; Calendar(): call 31
  src/dates/parse.test.ts  import 2; call 8, 15
```

- A name below a folder is a file in it, and a number is a line. Files that need no further words stand side by side: `src/ui/: calendar.ts, clock.ts`.
- A name with a colon after it is the declaration around the lines that follow. Without one, the lines are at the top level of the file.
- The most important rows come first, and tests last.
- `… 40 more files (--full)` says what is left out and how to get it. A default answer is at most about 2,500 tokens long, and 6,000 when it prints source.
- `(maybe)` marks a call of a member of an interface or a base class, where another implementation may run.

## Name a symbol

| You write               | It finds                                 |
| ----------------------- | ---------------------------------------- |
| `chargeCard`            | That name anywhere                       |
| `Gateway.charge`        | A member of a class, interface or object |
| `src/pay.ts/chargeCard` | The one in that file                     |
| `src/pay.ts:42`         | What is declared or used on that line    |
| `react/useEffect`       | Something a package exports              |

When a name fits several symbols, the answer says which one it took and lists the others.

## How sure an answer is

- A use that is listed was resolved, not guessed from its name.
- A use can be missing when its type cannot be worked out: a value typed `any`, or some heavily generic library types. Where it matters that nothing is missed, search for the name as text too.
- An answer from a command that failed is no answer: the exit code is 1.

[How it works](HOW_IT_WORKS.md#how-accurate-it-is) has measurements.
