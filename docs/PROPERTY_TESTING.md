# Property tests

A property test makes up inputs and checks a rule that must hold for all of them. Nearly all tests here are of that kind: they generate whole projects, index them, and compare the answers with something that knows the truth.

| Test                       | What it makes up                                                                                                                                                                                               | What it compares with                                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index/typed-programs`     | TypeScript and JavaScript programs with classes, generics, overloads and callbacks, values written out for declared types, types that take long to work out, literals passed through functions, and long lines | The TypeScript compiler, for every name, every key of a literal and every overridden member                                                                           |
| `index/packages`           | Installed packages, what a project adds to them, workspaces, `exports`, `typesVersions`, module settings                                                                                                       | The TypeScript compiler, and the known source files                                                                                                                   |
| `index/tsconfigs`          | Projects whose `tsconfig.json` refers to others                                                                                                                                                                | The service of TypeScript that answers editors                                                                                                                        |
| `index/where-imports-lead` | Imports spelled in every way beside files of every ending, with `paths`, `rootDirs`, `moduleSuffixes` and `baseUrl`                                                                                            | The TypeScript compiler, for each import                                                                                                                              |
| `index/refresh`            | Sequences of edits: rename, move, delete, break, configure                                                                                                                                                     | A new index of the same files                                                                                                                                         |
| `index/processes`          | Several processes that index, ask, and are killed at random moments                                                                                                                                            | The same index made by one process in peace                                                                                                                           |
| `index/broken-source`      | Damaged files, deep nesting, arbitrary bytes                                                                                                                                                                   | The answers for the files around them                                                                                                                                 |
| `index/dropped-imports`    | Imports whose names only types use                                                                                                                                                                             | What the TypeScript compiler leaves out of the JavaScript                                                                                                             |
| `index/passed-on`          | Names that go through several `export … from` files                                                                                                                                                            | The TypeScript compiler                                                                                                                                               |
| `index/own-source`         | Nothing: it reads this repository                                                                                                                                                                              | The TypeScript compiler                                                                                                                                               |
| `queries/*`                | Programs of which the generator knows every call, import, circle and unused part                                                                                                                               | What the generator knows                                                                                                                                              |
| `queries/handed-functions` | Functions put into options, props, tables and assigned properties, and passed on through others                                                                                                                | What the generator knows about who calls what                                                                                                                         |
| `queries/loaded-files`     | Files that others load in thirteen ways without naming what they want of them, and that do something when they load, export by name and by default, and pass on what others export                             | What the generator knows about who runs what                                                                                                                          |
| `queries/mentions`         | Files named in settings and scripts by every kind of path, beside files of the same name in other packages                                                                                                     | What the generator wrote                                                                                                                                              |
| `queries/unbuilt-imports`  | Folders with a `.gitignore` and imports of files that are not there                                                                                                                                            | What the generator knows of each pattern                                                                                                                              |
| `queries/lookups`          | The programs of the other tests, with statistics as if they were a hundred thousand times as large                                                                                                             | The plans of SQLite: a question about one thing must not read a whole table                                                                                           |
| `queries/circles`          | Files whose functions, classes, constants and variables use each other, directly, through index files and through imports of whole files                                                                       | The TypeScript compiler: the plan of `health` is carried out on paper, and afterwards no file may need itself. The lines to move are compared with every other choice |
| `queries/cleanup`          | The same, with entry roots                                                                                                                                                                                     | The compiler: what is left must compile, and need nothing                                                                                                             |
| `queries/published`        | Packages, private or not, with `exports`, patterns, `main`, `files` and compiled code, and a program that uses some of it                                                                                      | What Node.js finds when somebody asks for a path of the package                                                                                                       |
| `queries/texts`            | Routes with parameters, beside functions of the same names                                                                                                                                                     | What the generator wrote, and which routes a URL fits                                                                                                                 |
| `queries/at-run-time`      | Programs that load modules by paths put together, from lists and folders, and in processes of their own                                                                                                        | What the program prints before and after `dead` took out what it names                                                                                                |
| `queries/related`          | Classes and interfaces that extend and implement each other, also through `Partial`, aliases and mixins                                                                                                        | What the generator knows about who inherits from whom                                                                                                                 |
| `cli/answers`              | Projects of up to 5,000 files where every list gets long                                                                                                                                                       | The JSON: no row is lost, what is left out is counted, and the text stays short                                                                                       |
| `cli/folders`              | Projects in folders, below repositories, ignored folders and settings                                                                                                                                          | The same command, asked at the root                                                                                                                                   |
| `cli/*`                    | Command lines, setups of a home folder, suppressions                                                                                                                                                           | What the documentation promises                                                                                                                                       |
| `models/*`                 | Every order of steps in the locking protocol, with [TLA+](https://lamport.azurewebsites.net/tla/tla.html)                                                                                                      | That no reader ever sees half an index                                                                                                                                |

## Run them

```bash
npm test
npx vitest run tests/index/refresh.test.ts
PROPERTY_RUNS=2000 npx vitest run tests/index/refresh.test.ts
```

Each property tries 60 cases, or as many as `PROPERTY_RUNS` says. Every run tries new ones, so a run that passes is no proof. CI tries 2,000 of each once a week.

## See a failure again

A failure prints a seed and a path:

```
{ seed: 597049123, path: "105", endOnFailure: true }
```

```bash
PROPERTY_SEED=597049123 PROPERTY_PATH=105 PROPERTY_RUNS=1 npx vitest run tests/index/refresh.test.ts
```

The test first looks for a smaller input that fails too, which can take minutes. `PROPERTY_SHRINK=no` skips that.

When it fails only on another system, start the "Test" workflow on GitHub by hand. It takes the test, the system, the seed and the path.

## Write one

- Generate what a user has, a project, and check what a user sees, an answer. Then the test survives a rewrite of what is in between.
- Get the expected answer from somewhere else: the compiler, a new index, or a generator that knows what it built. A test that repeats the calculation finds nothing.
- When you fix a bug, first make the generator able to produce it, and see the property fail.

The generators are in `tests/support/`.
