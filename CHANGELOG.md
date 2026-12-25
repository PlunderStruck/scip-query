# Changelog

All notable changes to `scip-query` are documented here. This file starts at 0.11.0; everything below covers behavior changes made since the 0.10.12 release.

## [0.27.0] - Unreleased

This version replaces most of the tool. It has 13 commands instead of 81, one for each question, a new indexing engine, and answers in tenths of a second where it took minutes. Please read [what you may have to change](#what-you-may-have-to-change).

### Two things it is for

- **To find your way.** `map` shows the parts of a project or a folder and how they depend on each other, or what a file declares and who uses that. `trace` follows one thing through the whole system: everything that leads to it and everything it sets off, step by step and across files, or the way from one place to another. `refs` lists the lines that use a symbol, with their code, and `code` prints single declarations.
- **To untangle it.** `health` says where the project is a mess and what to fix first, says for each import circle which declarations to move where so that nothing is left of it, and finds files that commits keep changing together. `similar` finds what is written twice, `dead` takes out what nobody uses, `architecture` keeps the rules between the parts, and `review` says what a change did to all of that.

### Indexing

- TypeScript and JavaScript are indexed by an engine of our own, written in [Blood](https://blood-lang.org), instead of `scip-typescript`. A full index of a project with 17,000 files took 11 minutes and takes less than 5 seconds.
- After an edit, only the files that can notice it are indexed again. That usually takes a few tenths of a second, also in large projects.
- The index of a folder that is gone, such as a removed git worktree, is deleted when the next project gets its first index. Until now nothing removed them.
- Nothing has to run in the background anymore. Each command first compares the files with the index and brings it up to date.
- The engine comes ready to run for Linux (glibc and musl), macOS and Windows, on x64 and ARM. Installing compiles nothing, and the package has far fewer dependencies.
- Imports are resolved by the rules of the installed compiler version, with `exports`, `imports`, `typesVersions`, `moduleSuffixes`, self references and assets. An import of a package of the same repository leads to its source, built or not, installed or not.
- A `tsconfig.json` that only refers to others, as the templates of Vite have it, is followed: each file goes by the one that an editor picks for it. Before, an import like `@/button` led nowhere in such a project.
- What a file adds to a package with `declare module 'react'` counts together with what the package has, also when the package says `export =`.
- CommonJS is understood: `require`, `module.exports`, `exports.name`.
- Constructor functions, methods on a prototype, and members that an object or function gets by assignment are declarations with uses of their own.
- In JavaScript, types written in JSDoc comments count as they do for the compiler: `@type`, `@param`, `@returns`, `@this`, `@template`, `@typedef`, `@callback`, `@overload`, `@extends`, `@import` and casts.
- Broken, cut off and extremely nested files no longer stop the indexing.
- Projects with very large types, such as unions made from a registry of a hundred kinds, take no longer than others. A type between angle brackets that takes long is only worked out when somebody asks for it. Minified files, bundles such as the one that Yarn keeps in a project, files with thousands of conditions or exports, and names that are declared in a thousand files take no longer than their size.
- A value of type `'a' | 'b'` keeps that type on its way through functions, variables and objects. `'a'` becomes `string` only where the compiler does that too.
- A constant that stands for a test counts as that test: after `const isText = typeof value === 'string'`, `if (isText)` says what `value` is. What stands behind `??` or `||` is left out where the first value can never be missing, unless `strictNullChecks` is off.
- The index holds each name once, and is a quarter smaller for that.
- A file that somebody writes while it is being indexed or read is taken as it is afterwards, also when it changed and changed back.
- A process that is killed at any moment leaves the old index whole. Several processes can index and ask at once. On Windows, a new index now takes its place while others still read the old one.

### Answers

- Names lead to the declaration the TypeScript compiler finds in more than 99.8% of cases in Vue and VS Code. Many callers, methods and uses that were missing or assigned to the wrong function are now right.
- `review` no longer leaves out changed files in projects with more than 10,000 files, and no longer reports files that nobody changed.
- Type tests (`.test-d.ts`) and benchmarks (`.bench.ts`, `__benchmarks__`) count as tests.
- `src/file.ts:42` finds the constant declared on that line. It used to answer for the whole file.
- `health` and `review` no longer call an import broken when it leads to a stylesheet or another asset, to data without its ending (`./en` for `en.json`), or to a file that git ignores, which a build or an installation makes. `health` says how many of those there are, since answers are only complete once they exist.
- Imports follow `rootDirs`, the closest of several `paths` patterns that fit, and files that exist per platform (`./button` for `button.ios.ts`) also when no `moduleSuffixes` say so. A file imported as `./sums?worker` or `./text?raw` counts as used.
- `dead` lists everything that can go together: what nothing uses and what only that needed. `cleanup-plan` is gone, and `dead --patch` prints its patch, once the compiler finds nothing missing. An import stays as `import './setup'` when loading the file does something and nothing else loads it.
- `dead` no longer reports what a program uses by name: files that code loads by a path it puts together, from a list or a folder, in a worker or another process; methods that a string or a template names; what the configured `entryRoots` use. A file that only a setting, a script or a comment names stands apart, with the place. The path has to lead to that file: `src/shape.ts` in the settings of one package says nothing about the `src/shape.ts` of another.
- `dead` sees when something loads files by the name of their folder: a function that gets `join(__dirname, 'jobs')`, a list of `src/**/*.entity.ts`, a setting that names `server/plugins`. It names the folder once, with the number of files and the place that says so. In 50 public projects that took about 3,300 of 4,250 files off the list of unused ones, among them hundreds of database migrations.
- `dead` knows more of what others load by name: numbered migrations and seeds, `export default defineJob(…)`, code in folders such as `.release`, the pages and themes of Docusaurus, Strapi, the documents of GraphQL Code Generator, frameworks whose configuration file is in another folder than their `package.json`, and programs without an ending that start with `#!`.
- `dead --patch` takes an import out that nothing needs anymore also when a comment names the same type of another file, as in `/** @type {import('./other').Item} */`.
- `dead` keeps what one platform needs on the others too: when `index.native.ts` exports a `Button` that is in use, so is the one that `index.web.ts` exports. It also follows a `.js` file with its types in a `.d.ts` beside it.
- `dead --patch` keeps an import when a program needs what loading the file does, also if another program still loads it.
- The check of `dead --patch` also notices names that go missing when a file has no import or export left. Before, the compiler took such a file for a script, whose names are known everywhere.
- `dead` leaves values alone whose making does something, such as `const app = register()`, and says how many there are.
- `dead` lists code that only tests use separately.
- `dead` follows what a package publishes: `exports` with its patterns, `main`, `files`, and compiled paths back to their source. A `"./*"` in `exports` no longer hides everything. Where a published package has no `exports`, `dead` says that others may load its files by path.
- What a private package of the project offers and nothing uses is dead as well: npm does not publish it, so nobody else can ask for it. For packages that are published, `dead` says how much of what they offer nothing here uses, and `dead --published` lists it and takes it out.
- `refs` names the lines that call a method of the same name on a value of unknown type, and `dead` does not report such a method.
- `refs` prints the code of each line, so that a second look is not needed. For a member of a class or interface it names the base and derived types that declare it as well, each with the number of its own uses.
- A file may import a type and declare a value of the same name. Uses of the value now lead to it, not to the import.
- A key of an object literal and an attribute of JSX count as uses of the property they fill, also inside generic calls, and so does `'name' in value`. `refs` calls them `key`.
- `trace` follows types and constants as well as calls, functions that are handed to somebody else, and handlers written in place: `trace '/api/pay'` starts from the route, and `trace '/members/:id'` names every method of it. It marks what runs only perhaps, through an interface or a base class.
- `trace` finds what answers a request, also when no text in the code has all of its path: `trace 'POST https://pay.dev/api/members/7/pay'` leads to the method below `@Post(':id/pay')` in the class below `@Controller('members')`, or to `router.post('/:id/pay')` in `src/routes/members.ts`. It names the method, and says which others fit as well. When nothing answers it, it says which routes are most like it.
- `trace` goes on where two sides share only a text: from `fetch('/api/pay')` or ``api.post(`/members/${id}/pay`)`` to what answers it, from `<Link href="/pay">` and `router.push('/pay')` to the page, and from `bus.emit('order.paid')` and `queue.add('send-email')` to what waits for that name. It does so from both ends, so a trace from a button goes on into the server, and one from a query goes up to the button. The path may have values put in, or stand in a constant or a table of paths. [How it works](docs/HOW_IT_WORKS.md#requests-links-events-and-jobs) says what it does not connect.
- `trace` and `code` know routes that a framework takes from the names of files: `trace 'GET /api/members/7'` leads to `app/api/members/[id]/route.ts`. That goes for Next.js, Expo Router, Remix and React Router, SvelteKit, Nuxt and Nitro, Astro, Medusa and SolidStart.
- `trace` finds the code of a route also when it is wrapped, as in `router.post('/pay', withAuth(async (request) => …))`.
- Next to `@Post('/pay')`, reports leave out what else decorates a method when they say how it is reached.
- `trace` follows functions that are put somewhere for others to call: into a prop such as `<Button onClick={save}/>`, an option, a table of actions, or a property that is assigned. It goes on from there to the code that calls the property, also when components in between only pass it on.
- `trace` follows files that are loaded as a whole: `lazy(() => import('./page'))`, `import './setup'`, workers and child processes, files that a path put together leads to, and namespaces that are handed on, as in `register(handlers)`. It says what runs when the file loads, and goes on to its default export. `refs` counts the lines that take something this way, without a name for it, and `map <file>` lists files that are named by their path.
- `trace` names the decorators of a function behind it, as in `UserService.save()  src/users.ts:12  @Transactional`. They no longer count as calls that it makes, because they run once with the class. In projects such as those with NestJS or Angular they took much of the room.
- `trace` takes `super.save()` for what it is, a call of the method above. It no longer marks it as one that may run something else, and no longer lists it among what may lead to other classes. `refs` calls it `super-call`.
- `trace` knows what making a class runs: what its fields start with, such as `private poll = every(refresh)`, belongs to its constructor. A function that waits in a field belongs to whoever calls it.
- `trace` stops after 40 calls each way, the nearest first, and with `--full` after 2,000. The list of Vue, Svelte and Astro components ends after about 40 lines as well.
- `trace <from> <to>` shows the longer ways too, as far as there is room, and more of them with `--full`. The shortest way is often a detour, such as the one an error takes. When one end is a file or a class, each way says what of it is used. A call through an interface counts as one step to what stands behind it. A way through a member that more than ten classes declare, such as the `run` of every command, only counts when there is no other. Where thousands of functions lead to one end, as with a logger, it looks at what is near and says so, and `--full` looks farther. From a test, it also goes through other tests. When it shows all the ways, it says so.
- The overloads of a function are one declaration, with the number of them behind the first.
- An import whose names are only used as types counts as a type import, as the compiler has it. Circles that are closed only by such imports, by an `import()` or by a `require()` inside a function do no harm and are not reported anymore. In VS Code that leaves 24 circles of 130.
- For each circle of imports `health` says what ends it: which imports to point at the file that declares the name, which declarations to move where, with their lines, and which uses have to go. It looks for the fewest lines to move. We checked the steps for all 179 circles of three or more files, up to 157, in 37 public projects with the TypeScript compiler: in 177 nothing was left of the circle. The other two are the same folder twice in one repository, which `health` mixes up.
- A source file that is a symbolic link is another name of the file it leads to. Imports of it count for that file, `dead` keeps that file, and a link that leads out of the project no longer stops a command.
- Every name and line that a report prints leads back to its code. `code src/app.ts:40` prints the callback that starts on that line instead of the whole function around it.
- Reports leave out code that a tool wrote or somebody else, wherever it is: files that say so in their first comment, as in `// Generated by …. Do not edit.`, files with the long lines of a bundle, the releases of Yarn, and what `.gitattributes` calls `linguist-generated` or `linguist-vendored`. Naming such a file, or `--include-generated`, brings it back. In a repository with bundles of Yarn, `health` listed 3,823 functions over the limits and now lists the 1,849 that somebody can fix. `map` still follows the imports through generated index files.
- `health --only <rule>` prints all findings of one kind.
- Files that a path put together leads to count as used: ``import(`./pages/${name}.js`)``, `require('./' + name)`, `import.meta.glob` and `require.context`.
- `map <file>` nests declarations as the file does, with the number of files that use each.
- `review` lists the files that use what a change touched.
- `refs`, `trace`, `map <file>` and `review` find what `.vue`, `.svelte` and `.astro` files use of your TypeScript, by their imports and in their text, also through aliases, index files and the automatic imports of Nuxt. They list it on its own. The code inside these files is not indexed anymore, and `doctor` says how many there are.
- `similar` finds repeated code in every kind of function and component. It takes a file, a symbol, or two symbols to compare.
- `map` draws the parts of a project from its folders and packages, with or without architecture rules, names what others use most of each, and where the project starts.
- `architecture` follows folders and simple patterns, and does not demand a boundary for tests.
- `health` and `review` report circles inside a boundary too when `requireResolvedBoundaries` is set. A boundary without a row in `allowedDependencies` no longer counts against the tests of its code.
- Python and Rust projects get better entry points, and fewer false findings in `dead`.

### Output

- Answers are short. They name a folder once with its files below it, put the most important rows first and tests last, and leave out what no reader needs.
- There are no pages to turn anymore. A list that gets long ends with how much more there is, and `--full` prints it. No answer is longer than about 3,000 tokens, or 6,000 with source, however large the project is.
- Building the first index as part of a question prints one line, or two when a language is left out. `doctor` says how to get what is missing.
- JSON always holds the whole answer. In `trace`, `site` names the file and line of each call.

### Speed

Times of whole commands in a project with 17,000 files, before and after: a full index 11 minutes and 4.4 s, `dead` 45 s and 3.5 s, `health` 44 s and 1.0 s, `similar` 113 s and 1.4 s, `architecture` 27 s and 0.6 s, and `affected`, now `trace`, 93 s and 0.3 s. `context`, which could hang, is `map` and `trace` now. `map` takes 0.9 s.

### What you may have to change

**Commands.** These are gone. Where another command answers the question, it is named:

| Gone                                                                                                                                                                                                         | Use                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `context`, `system`, `outline`, `deps`, `rdeps`, `imports`, `imported-by`, `members`, `methods`, `surface`, `fan-in`, `fan-out`, `coupling`, `dependency-depth`, `bottlenecks`, `entrypoints`, `entry-map`   | `map`: for the project, a folder or a file                                                |
| `call-graph`, `affected`, `context`, `inspect`, `change-surface`, `evidence`, `dependence-slice`                                                                                                             | `trace`                                                                                   |
| `hierarchy`                                                                                                                                                                                                  | `refs`, which names the other types that declare a member                                 |
| `diff-impact`, `incomplete-migration`, `drift`, `doc-drift`                                                                                                                                                  | `review`                                                                                  |
| `cycles`, `co-change`, `hotspots`, `complexity`, `not-implemented`, `react-large-component-pressure`, `vue-large-view-pressure`                                                                              | `health`                                                                                  |
| `duplicate-bodies`, `recent-duplicates`, `similar-files`, `similar-signatures`, `react-component-duplicates`, `react-hook-candidates`, `vue-component-duplicates`, `vue-composable-candidates`, `twin-drift` | `similar`                                                                                 |
| `cleanup-plan`                                                                                                                                                                                               | `dead`, `dead --patch`                                                                    |
| `status`, `config-validate`, `check-deps`, `capabilities`, `stats`                                                                                                                                           | `doctor`                                                                                  |
| `reindex`                                                                                                                                                                                                    | nothing: every command does it. `doctor --rebuild` starts anew                            |
| `init`, `setup-agent`                                                                                                                                                                                        | `setup`                                                                                   |
| `install-skills`                                                                                                                                                                                             | `setup --global`                                                                          |
| `search`, `files`, `by-kind`, `kind-counts`                                                                                                                                                                  | your editor or `git grep`, `map`                                                          |
| `passthrough-candidates`, `locality-candidates`, `slice-cohesion`, `decorative-checkers`, `redundant-reexports`, `unused-imports`, `unused-params`, `test-quality`                                           | nothing: they were wrong too often. ESLint and `tsc` report unused imports and parameters |
| `watch`, `augment-sources`, `session`                                                                                                                                                                        | nothing: not needed anymore                                                               |
| `augment-vue`                                                                                                                                                                                                | nothing: `refs` and `trace` search components themselves                                  |

**Options.** Gone are `--output-page-size`, `--output-cursor`, `--agent-output`, `--raw-json`, `--compact`, `--no-session`, `--help-all`, `refs --limit` and `--cursor`, `dead --include-tests`, `--include-members`, `--only-dead`, `--only-internal` and `--min-loc`, `--context`, `--bindings`, `--local-calls` and `--members` of `code`, `--max-files` and `--include-references` of `review` and `health`, `setup --guided`, `--no-skills` and `--no-parsers`, `suppress --check` and `--file`. The options of the commands in the table went with them. JSON is always on one line, as `--compact` made it.

**JSON.** The wrapper has `schemaVersion` 2, with the fields `kind`, `schemaVersion`, `producer`, `command`, `args`, `options` and `result`. Lines count from one everywhere. Several results have a new shape. [JSON output](docs/CLI_JSON_OUTPUT.md) describes them.

**Scopes.** `--scope` is gone. `health`, `review`, `similar` and `dead` take files and folders after their name, as in `scip-query health src/payments`. They mean the files at a path or below it, where some commands used to look for the text anywhere in a path. A path without files is an error now, where it used to look like a clean result.

**Exit codes.** A command that cannot find its target exits with 1.

**Configuration.** `watch`, `semantic`, `locality`, `coverageContracts` and `docs` do nothing anymore. `doctor` names them. `SCIP_QUERY_PROFILE` and `SCIP_QUERY_SESSION` are gone. The baseline file and the couplings of `architecture` are gone: `declaredCouplings` tells `health` which files change together on purpose.

**Agents.** `setup` writes nothing into `AGENTS.md` and `CLAUDE.md` anymore. The note that older versions left there names commands that are gone: take it out with `scip-query uninstall --project`. `setup` links the one skill that is left, `scip-query`, and removes the links to the old ones. `setup --global` does only that. The old skills mostly described how to think and not how to use the tool. The hook that checks the architecture when an agent stops is only installed where the project keeps its rules already, and stays silent when the index is not up to date.

**The TypeScript API.** It has one function for each command, under the names of the new commands. `scope` is `paths` now, a list. A definition has no `kind` anymore, which was always empty for TypeScript. `affected`, `callGraph`, `coChange`, `cycles`, `deps`, `rdeps`, `diffImpact`, `diffImpactPlan`, `repositoryContext`, `system`, `codeBatch`, `initProjectConfig`, `readBaseContents`, `createBaseContentReader`, `ProjectIndex`, `symbols`, `graphEvidence`, `testQuality`, `stats`, `dependenceSlice`, `createGitignoreFilter`, `checkArchitectureBaseline`, `ScipDatabase.db` and the types for receipts, claims, bindings and sessions are gone. [TypeScript API](docs/API.md) shows how to use the rest.

### Smaller changes

- `scip-query --help` groups the commands by what they are for, and `--help` of a command shows examples.
- Commands give the same answer in every folder of a project, and take paths from that folder as well as from the root. The project is the nearest folder with a `.scipquery.json` or a repository. A folder that the repository ignores is a project of its own.
- The daily check for a new version runs in the background and can be turned off with `SCIP_QUERY_UPDATE_CHECK=0`.
- `suppress` refuses a finding that does not exist and records the reason in a file of its own.
- `uninstall` removes exactly what `setup` wrote, and what older versions wrote into `AGENTS.md`.
- `dead --patch` takes `clj-kondo` from the `PATH` only, never from the project.
- Coverage reports in the usual formats work as they are. The coverage recorder is gone.
- The tests are new. They generate programs, projects, edits and command lines, and compare the answers with the TypeScript compiler. A TLA+ model covers the protocol for sharing the index.

## [0.26.0] - 2026-09-11

### Agent workflows and quality review

- `review --base <ref>` evaluates changed, new, and untracked TS/JS functions
  for complexity and duplication. Coverage-backed risk analysis requires
  coverage matched to the reviewed source.
- `system --source [module]` supplies current module files, exports, imports,
  consumers, policy, and findings without first building an index. `health`
  reports concrete source findings instead of an aggregate health score.
- Consolidated agent guidance into six workflows: `scip-query`, `scip-explore`,
  `scip-plan`, `scip-architecture-review`, `scip-integrity-audit`, and
  `scip-setup`. Planning requires documenting the existing end-to-end flow,
  comparable features, shared owners, and reuse choices before implementation.
  Use ordinary file tools for source reading and scip-query for relationships,
  architecture, quality findings, and change impact.

### Output and migration notes

- Oversized human output now saves the complete result to a temporary file
  and prints a preview and file location. Automatic continuation prompts and
  routine metadata footers are removed. Explicit pagination and the internal
  `continue` command remain available. Use `--json --json-output <path>` for
  programmatic filtering; human output is not a stable parsing interface.
- Source and graph additions are opt-in: for example, `inspect --bindings`
  requests binding details and `evidence --detail` requests detailed edges.
- Removed overlapping CLI commands: `trace`, `reference-neighborhood`,
  `value-flow`, `reference-reachability`, `isolated`, `similar-chains`,
  `extract-candidates`, `wrapper-candidates`, `stale-abstractions`,
  `complexity-hotspots`, and `self-audit`. Use `evidence` for explicit typed
  relationships, `refs` for reference sites, `dead` for unused-code candidates,
  `dependence-slice` / `slice-cohesion` for local flow questions, and
  `health` / `review` / `complexity` for quality findings. See
  [the current command inventory](docs/CURRENT_COMMANDS.md) for scope and
  [the command reference](docs/COMMAND_REFERENCE.md) for arguments.
- Removed obsolete JavaScript package subpaths under `scip-query/queries/`:
  `anchors`, `complexity-hotspots`, `convergence`, `dataflow`, `deep-chains`,
  `system-map`, `extract-candidates`, `isolated`, `plan-context`,
  `reference-neighborhood`, `reference-reachability`, `self-audit`,
  `similar-chains`, `slice`, `stale-abstractions`, `trace`, `twin-ab`,
  `value-flow`, and `wrapper-candidates`. Update imports to supported query
  entries; replacements are not necessarily signature-compatible.

### TypeScript accuracy and incremental indexing

- Corrected compiler identity and source binding handling across index
  partitions, anonymous/default exports, mutable bindings, and nested value
  reads. Graph results retain the distinction between established edges,
  derived observations, and candidates that require confirmation.
- Strengthened stale-input detection, source dependency tracking, cache
  invalidation, failed-publication recovery, and incremental compiler-state
  recovery. Failed compiler work does not publish a partially replaced index.
- Preserved watcher ownership through cleanup failures and made unavailable
  incremental-service recovery explicit. Configured rebuild policy and
  disabled watchers remain respected.
- Added reproducible property-based tests and state-transition coverage for
  indexing, caches, query inputs, and publication recovery, alongside
  independent known-answer graph tests. These tests do not establish complete
  TypeScript or runtime coverage.

### Indexing performance

- Reuse verified compiler documents and runtime analysis after incremental
  edits; avoid repeated reference preparation and runtime mount parsing.
- Share parsed TypeScript sources across bounded compiler batches and reuse
  focused source facts during graph analysis.
- On the recorded LaunchPoint backend snapshot, the final compiler-batch
  change reduced a cold index from 192.9 to 167.4 seconds and compiler work
  from 119.7 to 95.1 seconds. All 9,485 compiler documents and recorded
  runtime facts matched the preceding build. Peak process-tree memory rose
  from 11.8 to 12.5 GiB; the one-minute cold-index target remains unmet.
  Results are workload-specific, not a universal latency or memory guarantee.
- The Windows sidecar remains pinned to `scip-query-scip-windows@0.13.1`.
  Node.js 22 or later is still required.

### Release checks

- Build before the complete test suite so CLI contracts exercise the artifact
  that will be packed. Use the compiled CLI in the source-reading contract
  suites and share Node's compilation cache between release test subprocesses,
  with temporary-cache cleanup and explicit cache/coverage controls preserved.
- Reduce temporary SQLite journal churn in generated read-proof tests while
  retaining the separate reader, every edit checkpoint, and existing timeouts.
  Keep the two-worker test limit and all release checks.

## [0.25.0]

### Slice-based cohesion

- New `slice-cohesion [symbol]` command. For every value a TypeScript
  function hands out (its return value, each property of a returned object
  literal, an effect call, a write to a parameter or field, a throw) it
  takes the backward slice over the compiler-owned local flow graph and
  partitions the body by which outputs share statements. Outputs whose
  slices never meet are separate local computations; the largest cluster
  stays in place and every other qualifying cluster is reported as an
  extraction with its line ranges, the outputs it produces, and the
  parameters it would take. Exit-only guards (including branches that only
  log before leaving), shared setup derived only from inputs, and writes
  that reach a parameter through an alias (`bucket = map.get(k)`,
  `map.set(k, bucket)`) are modeled so that one-computation functions stay
  whole.
- The model keeps failure handling with the operation it protects: every
  statement in a `catch` or `finally` block depends on the try block it
  handles. A function's return value is one output no matter how many
  return statements produce it, and the same field on several returned
  object literals is one output, so alternate returns and guard clauses
  are not seams.
- React bodies are modeled by state ownership. A tuple state hook
  (`const [x, setX] = useState()`) makes `setX(...)` a write to `x` when it
  runs at render time or inside an effect callback (directly, through
  promise continuations and timers, or through a `useCallback` closure the
  effect calls), so later reads of `x` depend on it. Event handlers declared
  and passed away write nothing until invoked. Candidates carry an
  archetype (`calculation`, `react-component`, `react-hook`,
  `orchestration`), clusters carry a kind (`calculation`, `hook`,
  `effects`) and a role (`remainder`, `extraction`, `below-threshold`), and
  the recommendation names a pure calculation, custom hook, or effect
  sequence candidate rather than a generic function split.
- Guards are structural: a then-branch that only prepares or reports an exit
  (calls, local bindings, then a return or throw whose value is not computed
  in the branch or an enclosing loop) is an exit, so `return empty` after a
  shared constant, a log line before `return null`, and `return
suppress(params)` do not form clusters. Every unit also depends on the
  predicates that syntactically enclose it, so a strategy branch inside a
  `try` shares its branch with the fallback that follows. Shared setup is
  judged against the partition: a unit read by outputs of one cluster only
  returns to that cluster. Clusters that compute a result while awaiting or
  producing effects are `operation` candidates, not pure calculations.
- A keep-whole verdict explains what joins the outputs (statements feeding
  every output, statements feeding several, chaining through predicates or
  state writes, or setup-only reads) instead of a bare shared count, and
  bodies whose only extractions are effect sequences rank after
  calculations, operations, and hooks with an advisory note that
  orchestration may be intentional.
- Extraction interfaces count only what would become a parameter:
  function parameters, `this`, shared-setup bindings, and locals of an
  enclosing function. Imports, module-level names, globals, and JSX tags
  stay what they are. The `signal` tier requires a complete local model
  and at least one extraction within five parameters; the remainder never
  needs an interface. Orchestration roots (bodies whose value outputs are
  all calls) and code under scripts, tools, bin, or migration directories
  are reported at support tier and ranked last.
- Coverage names its scope: `coverage.model` is `function-local-flow`,
  `coverage.candidateEdgeEffect` records that candidate flow edges were
  treated as dependencies and can only merge clusters, and a partial model
  turns the recommendation into an inspection request. The JSON envelope
  reports one row per finding, a targeted symbol reports complete
  coverage, a scan without a cap reports complete coverage, and a capped
  scan reports what it omitted. Scan results omit per-unit listings and
  slice arrays (a targeted symbol keeps them), `--scan-limit <n>` bounds
  the analysis work independently of `-n`, help states that `--full` and
  `--limit` cannot be combined, and long scans report progress on stderr.
- Performance: the analyzer builds one in-memory compiler program per file
  and previously re-parsed the standard library, re-resolved every import
  and `@types` package, and looked for `@typescript/lib-*` replacements on
  each of them. Library and `@types` declaration files are now parsed once
  per process, imports resolve only when an `@types` package can back
  them, lib replacement lookup is off, property accesses are keyed by
  their receiver and member name instead of an inferred property symbol,
  reaching definitions and postdominators run as bit-set worklists in
  reverse postorder, and a scan evaluates a file's callables together so
  its flow graph and parse are shared. On a 7,900-file Next.js repository
  the `.tsx`-scoped scan went from 177 s to 8 s and the unbounded scan from
  more than 30 minutes to 33 s.

### Local flow models try, catch, and finally

- The TypeScript local flow CFG now builds try, catch, and finally regions
  instead of treating a try statement as one opaque node that invalidated
  every reaching definition. Any node inside a try block may raise, so the
  state before each of them flows to the catch entry; a `throw` inside the
  block lands in the catch; the catch binding is a definition; normal
  completion of either block continues through the finally block. A finally
  block after a return, break, or continue inside its try or catch is the
  one remaining disclosed gap. Control dependence is derived from predicate
  nodes only, so raise edges do not become spurious branches.

### Local flow covers destructuring, element writes, and loop variables

- The TypeScript local definition-use analysis now binds every leaf of an
  object or array pattern in parameters and declarations, feeds pattern
  defaults into the definition, records `container[index] = value` as a
  partial definition that does not kill earlier definitions of the
  container, draws a `for...of` or `for...in` variable from its iterable,
  and resolves a shorthand property (`{ value }`) to the local binding
  rather than the property it creates. Previously a destructuring statement
  or element write invalidated every reaching definition after it, which
  truncated `dependence-slice`, `value-flow`, and every consumer of the flow
  graph.

## [0.24.1]

### Solution-style tsconfigs and a live type checker

- A repository whose root `tsconfig.json` only references other projects
  (`files: []` plus `references`) crashed every compiler-backed command in
  0.24.0 (`Cannot read properties of undefined (reading 'flags')`): the
  root's empty program received each file as an ad hoc addition and the
  provider kept using a checker from the program before the addition. The
  root is now replaced by the projects it references, and the provider reads
  the current program's checker on every use.
- A function whose return type holds an object type literal
  (`): Promise<{ url: string }> {`) had its body read from the wrong brace;
  thin-forwarder, wrapper, twin, and duplicate-body checks now skip type and
  value literals when locating a body.

### Health counts cycles on the import graph

- The health report's circular-dependency axis counts real cycles on the
  import graph, where a cycle is a runtime dependency a reader can break.
  A component that cycles only through type or symbol references (the
  `cycles` command's default basis) is disclosed as a policy exclusion with
  its file count instead of being scored. On Launchpoint this turns one
  725-file symbol-reference component into a disclosure and no counted
  cycle.

### Detector calibration on a third and fourth repository

Label sets for SuplierScout (Express + React, solution-style tsconfig) and
Stable_Management (workspace monorepo, five tsconfigs) under
`docs/validation/labels/`. Only the rules those labels measured as an
improvement shipped.

- `similar`: two functions in one file sharing four or more callees at
  similarity 0.5 or more are direct findings whatever the vocabulary class
  (create/update/delete workflows, archive/restore pairs), because the file's
  own imports are the scaffolding vocabulary. A cross-file pair whose shared
  evidence mixes domain behavior with scaffolding is direct from similarity
  0.6. Precision holds at 1.0 on Launchpoint (recall 0.43 to 0.71) and on
  Stable_Management (recall 0.33 to 0.92); no labeled false row is promoted
  on any of the four repositories.
- `co-change`: a `<Name>.script.ts` companion is a single-file component's
  script block, so a view script changing with its model is model-view
  coupling rather than a schema-with-script sweep. Stable_Management recall
  0.82 to 1.0 at precision 1.0.
- `extract-candidates`: a selected region that is one statement (an awaited
  call with callback arguments, a resource or form declaration, a nested
  function) is support tier, because extracting it would only wrap that
  statement. SuplierScout precision 0.9 to 1.0 with recall unchanged; Vega
  unchanged.
- `extract-candidates`: every tier reason now names the line range it was
  decided on. The reason said "the largest region" while describing the most
  actionable region, which is often a different one.
- `passthrough-candidates`: a body whose parameter carries a default value
  reshapes its input and is not a literal passthrough (source-facts payload
  version 10).

## [0.24.0]

### Oversized compiler projects are served from file closures

- A tsconfig that lists more files than the semantic worker's heap can hold
  (by the same estimate that sizes the heap: 2,560 MB plus 1.25 MB per
  file) is no longer loaded whole and no longer declined. Its compiler
  program starts empty and grows by the import closure of each requested
  file, so callees, callee coverage, signatures, and import usage stay
  exact per file; references and hierarchies, which need every file, are
  declined per request and the cheap paths answer them. The service status
  and provider availability report `projectScope: file-closure`.

### Second-repository review: layering, facades, stubs, and configuration entry points

- A member that calls another member of its twin cluster leaves the cluster
  before pairing, so a facade method no longer pairs with its near-name
  siblings either; the delegation check follows one re-export hop, so a
  caller importing through a barrel is recognized. A thin forwarder whose
  single call has a different name than its own (a web client calling
  `apiClient.getData`, a vendor adapter) is a stub over its peer's concept,
  not a twin of it. Overrides of one abstract member and key-qualified
  lookup members (`getBySlug`, `findByEmail`) on unrelated classes are
  convention, not drift.
- A class whose methods forward to members of several collaborators is a
  composed-service facade even when no single collaborator receives three
  forwards. A body of the form `return handler(async () => {...})(req, res,
next)` is a curried handler, not a literal passthrough.
- A wrapper forwarding through a module-private variable
  (`return loadedLanguages.has(lang)`) is a boundary signal: inlining it
  would export the state it hides.
- Rendered extraction regions grow to element boundaries: a region cut
  inside a JSX element now reaches its closing tag or, when it only
  straddles two elements, fails the size rules instead of reporting a
  fragment. Growth stops at the function's own `return`, and the candidate's
  region is the largest extractable one rather than the largest one, so a
  smaller signal-tier region beside a region that holds the function's
  return is the advice.
- Concise arrow bodies are read past braces in parameter types and type
  arguments (`(x) => client.patchData<{ ok: true }>(x)`), so arrow-function
  wrappers, twins, and duplicate bodies see the real body. A file of
  wrappers that all forward through one receiver (a copy catalog, a client
  object) is a facade over it and its wrappers are signal tier.
- Co-change findings carry an action tier. Pairs whose shared commits were
  only broad sweeps, stale pairs with at most two focused co-changes, and
  configuration, schema, documentation, or generated partners are signal
  tier and no longer count toward the hidden-coupling score.
- Source files a root configuration names by path (`next.config.js`
  `images.loaderFile`, a `package.json` script running `src/scripts/x.ts`)
  are entry surfaces: their exports are invoked by the framework or tool,
  not dead.
- `duplicate-bodies --json` no longer prints policy-exclusion lines into
  the JSON document or export file; they remain in human output.
- Label sets for dead code, similar pairs, stale abstractions, complexity
  hotspots, large components, and co-change on Launchpoint, and for twin
  drift, wrappers, passthroughs, and extraction on Vega, live under
  `docs/validation/labels/`.

### Human output redirected to a file is complete

- When stdout is a regular file (`scip-query health --full > report.txt`),
  human output is written in full. Page cursors remain for terminals and
  pipes, where the reader is an agent whose context the page budget
  protects from a client that truncates long tool results.

### Call sites the grammar wraps are no longer dropped

- `await client.getData<T>(...)` parses with the `await` bound to the member
  expression, and `(a as B).run()`, `a!.run()`, and `(fn)()` wrap the target
  the same way. The call-site extractor now reads through those wrappers,
  so the occurrence and AST callee tiers see the call; source facts carry
  a new payload version. Found by the Vega self-audit's one oracle-only edge.

### Evidence products keyed by build

- File and project evidence rows are keyed by the running build's digest
  as well as their payload version, and rows another build wrote are pruned
  when the cache opens. A development build with changed analysis logic
  never reads a previous build's rows; compiler-derived callee and reference
  rows keep their schema-only keys.

### Dependency cycles classified by component content

- A cyclic component is classified by what remains after its barrels,
  tests, and entry files are removed: if the product files still cycle,
  that cycle is the finding and its witness is reported; if not, the
  component only cycles through module bookkeeping. Previously the
  verdict followed one witness path, which could run through a barrel that
  a genuine product cycle sat beside.

### Wrapper, passthrough, and twin-drift findings reviewed against source

- A wrapper is `forwarding`-shaped only when its body is exactly one call
  with plain-value arguments; a preparatory statement, a callback, a nested
  call, or a literal the body builds now makes it a helper (signal tier, not
  counted by health). The two-statement allowance had classified computed
  keys, reductions, and two-step operations as inline advice.
- Boundary-term evidence for wrappers and passthroughs reads owner-qualified
  leaf names (`BaseLogger log`) instead of path-qualified short names, so a
  directory both sides live in (`lib/auth/`, `social-providers/`) no longer
  reads as a boundary while an enclosing class still counts, and a term
  present on both sides (`toBaseRate` forwarding to `parseBaseRate`) is
  shared vocabulary rather than a reason to demote the finding.
- A twin-drift member that calls its same-name counterpart (an operations
  function over its use-case, a component over the function it renders)
  is a layer, not a parallel implementation; the delegation exclusion no
  longer requires the caller to be a thin forwarder, and an aliased import
  of the counterpart counts only under its alias.
- Reviewed label sets for the three detectors on `launchpoint-backend`
  live under `docs/validation/labels/launchpoint-backend/`; the label
  scorer understands the `direct | signal` tier vocabulary.

### The semantic worker loads one compiler project at a time

- Compiler projects are built lazily: a tsconfig's project exists only once a
  request needs one of its files, files are routed to the tsconfig that
  lists them, and a project that was never asked for costs nothing. The
  semantic worker now carries the same soft-memory retirement mark as the
  index worker, restarts once after a failure, and a batch whose worker died
  of memory is retried as file halves down to single files before the
  service counts as failed. Worker heaps are sized to the indexed document
  count, capped by physical memory or the container's cgroup limit,
  whichever is lower.

### Self-audit distinguishes what the compiler cannot see

- A cheap-path answer in a file outside every tsconfig (a test excluded from
  the build config) is reported as outside oracle coverage rather than as a
  false positive, and precision is measured over the rest.

### Health report cache keyed by build

- The cache key carries a digest of the running entry bundle, so two builds
  under one version string never serve each other's reports.

### Compiler callees resolve imported functions, and self-audit measures callee precision

- The compiler callee path bound an imported call to its import alias and then
  looked for a definition at the import statement, so every cross-file call to
  an imported function was dropped from the semantic callee product and from
  the self-audit oracle. Aliases now resolve to their declaration; cached
  compiler callees carry a new schema so they recompute.
- The compiler now also reports, per definition, how many call and render
  sites it resolved inside the repository, resolved to a library or ambient
  symbol, or could not bind at all. `self-audit` treats a definition with no
  unbound site as a complete oracle and measures callee and render precision
  over those symbols; a cheap-only answer next to a partial oracle stays
  unverified. Scores report `completeOracleSymbols`.

### Whole-project semantic passes stay inside memory

- `extract-candidates --full` (and every other full-mode semantic pass) sent
  the whole candidate set to the semantic service in one request; on a large
  repository the service's worker died at its heap limit and the command then
  loaded the compiler in-process and died at its own. Bulk callee requests are
  now sent in bounded per-file batches, a service failure on a large index
  disables semantic enrichment for the run instead of loading the compiler
  in-process (with a stderr notice), a service that merely lacks a request
  kind keeps serving the others, and the service sizes its compiler worker
  heaps from the indexed document count with a machine-memory ceiling.
  Decoded occurrence data is held in a bounded cache instead of per run.

### Extraction candidates require a real block and stay out of control flow

- A region must span eight lines, and a region holding a `return` statement
  of the function itself is support tier: it is the function's control flow,
  not a helper. Exclusive call spans inside one multi-line statement (a
  fluent query chain, a large literal) now form one region, since a region
  never cuts through a statement; rendered subtrees keep the proximity rule
  because a subtree is a legitimate cut inside a `return`. A reviewed
  Launchpoint label set
  (`docs/validation/labels/launchpoint-backend/extract-candidates.json`)
  scores against the current output.

### Carried publications keep the deferred-companion marker

- A publication that carried every language shard rewrote the metadata
  without the `scipCompanion` marker while its publication record still said
  `deferred`; the marker is now carried from the accepted generation.

### Health reports name the input they were computed from

- `health` now records provenance: the immutable index generation identity
  (with its publication time and mode when the generation store has them),
  the git HEAD, branch, and uncommitted-path count, and the computation time.
  The text report prints it as an `Input:` line under the file and symbol
  counts; `health --json` carries it as `provenance`. Two reports whose
  provenance differs were computed from different inputs, which the file and
  symbol counts alone could not show.

### Incremental TypeScript refresh survives a reused-shard publication

- A publication that reused the TypeScript shard (only non-TypeScript inputs
  changed) advances the project snapshot without writing a new overlay, so
  the next TypeScript edit looked for an overlay named by the new snapshot,
  found nothing, and every refresh failed with "deferred TypeScript SCIP
  base has no matching overlay generation" until an explicit
  `--allow-expensive-rebuild`. The incremental planner now bases the next
  overlay on the overlay generation the accepted publication carries, which
  is the overlay that exists.

### Extraction candidates are exclusive regions, not line coincidences

- `extract-candidates` now reports contiguous line ranges whose callees are
  used nowhere else in the function, grown over the enclosing block's opener
  and closer, and only when the range is at least five lines, at most three
  quarters of the body, and leaves the rest of the function with callees of
  its own. Callees used across the body (loggers, translators) are reported
  as ambient instead of gluing every region together. When the indexer
  emitted local-symbol occurrences, each region lists the bindings an
  extraction would take as parameters and hand back. The previous
  implementation keyed callee co-occurrence on a source line, so its
  "clusters" were names sharing one line and its isolation score was always
  100%; `ExtractCandidate.clusters` is replaced by `regions` and the kinds
  are now `call-region` and `render-region`.

### Callee edges start from the indexer's own bindings

- The cheap callee path now reads the compiler-resolved occurrence the index
  already stores for each call line before falling back to leaf-name
  resolution. Member calls through typed receivers (`this.service.method()`)
  resolve exactly, and a call the indexer bound to a library or ambient symbol
  is no longer guessed onto a same-named repository function. Occurrences are
  decoded per file from the chunk blobs, so no query loads the whole SCIP
  artifact. `CalleeRow.source` gains `scip-occurrence`, `graph` prints it as
  `O`, and `self-audit` reports cheap rows by evidence source. On a NestJS +
  Next.js monorepo, callee recall against the compiler moved from 0.29 to 0.98.

### Eight judgment skills restored to the bundled suite

- `install-skills` and `setup` now also link `principal-maintainability-review`,
  `scip-system-compression`, `scip-root-cause`, `scip-claim-audit`,
  `scip-probe-reachability`, `scip-twin-drift`, `scip-calibrate`, and
  `conductor` into Claude Code, Codex, and the shared agent root. Each is the
  last full version from this repository's history, ported to the current
  command surface: retired `diff-gate`, `cleanup-apply`, `plan-context`,
  `effectiveness`, and `symbols` references are replaced with `diff-impact`,
  `architecture`, `outline`, and the standalone detectors, and every
  `metadata.commands` template validates against the live descriptors.
- The repo-local `.agents/skills/principal-maintainability-review` and
  `.agents/skills/scip-system-compression` stubs are removed; the bundled
  skills supersede them.

## [0.23.0]

### Fresh installs work without Go or the scip binary

- The external `scip` binary is no longer required. SCIP is converted to
  SQLite in-process (since 0.22.0), but `reindex` and `setup` still refused to
  run without `scip` on PATH; a fresh machine therefore could not index at all
  unless Go was installed. The requirement now applies only when
  `SCIP_QUERY_SQLITE_CONVERTER=scip-cli` selects the legacy converter, and
  `check-deps` and the setup report say so instead of asking for consent.
- When the legacy converter is selected, `--install-missing` installs the
  reviewed `scip` release without Go: the pinned archive is downloaded into
  the scip-query cache, verified against its published SHA-256, and extracted;
  the cached reviewed binary then outranks any `scip` on PATH. A PATH binary
  reporting a different version than the pin is reported as unverified, and
  `--install-missing` replaces it with the reviewed release.
- Tree-sitter grammars and better-sqlite3 ship prebuilt binaries, so npm 11's
  install-script policy skipping their build scripts (which it reports as a
  warning on `npm install -g`) does not affect parsing.

### The watcher stops fighting manual refreshes

- The automatic resource budget is charged only to refreshes the watcher
  started itself (`watch-*` triggers). `setup` and manual `reindex` runs no
  longer pause the watcher: on a large repository the first setup build alone
  exceeded the 1 GiB write allowance and left the watcher "budget-paused,
  changes pending" for the whole window.
- When a generation the watcher did not produce is published while work is
  pending (dirty, cooldown, budget pause, or a debounce wait) and the index
  matches the working tree, the watcher drops the pending refresh, reports
  it as suppressed, and returns to idle, instead of holding "changes pending"
  until the budget window or cooldown expired and then re-running a refresh
  that would only be suppressed as fresh. The check runs on the Git poll
  interval and does not depend on a Git checkout.

### The full-health prewarm runs in parallel shards and parses each file once

- The prewarm's three per-file warm sweeps (definitions, imports and
  re-exports, source facts) parsed the repository twice; they are now one
  sweep that computes every product while the file's syntax tree is still
  cached, one parse per file.
- On a host that can hold several compiler programs, the prewarm now runs as
  parallel shard workers, each warming a deterministic slice of the indexed
  files (definitions, reference fragments, callees) with a 12 GB heap, and
  the parent writes the completion marker once every shard reports its slice
  warm. The plan takes the memory left after an 8 GB host reserve divided by
  14 GB per worker, capped by cpu count minus one and by four
  (`SCIP_QUERY_HEALTH_PREWARM_SHARDS` overrides it); a machine that cannot
  host two workers runs the single worker as before.

### The fragment warm pass stops recomputing hierarchy targets per batch

- Profiled on a 7,800-file repository, the prewarm's reference scans spent
  258 s across 61 batches, of which 63 s was the per-file scan; the rest was
  building the class-hierarchy target map, about 20 s per compiler session,
  and the pass discarded its session under heap pressure thirteen times.
  The map depends only on the sources and the definition set, so it is now
  memoized per session and persisted per project generation as the
  `typescript-hierarchy-targets` product; a rebuilt session reads it back.
  A new profile span, `typescript.references-map.hierarchy-targets`, records
  each computation and whether it was a hit.
- The prewarm's default isolated heap may now reach 16 GB on machines with
  at least 32 GB of memory (it stays at half of physical memory below that),
  so a large compiler program crosses the pressure threshold, and rebuilds
  its session, far less often.

### Immutable SCIP shards are hard-linked where reflinks are unavailable

- Every reindex staged its SCIP shards into the cache and back with byte
  copies on filesystems without copy-on-write (ext4: ~325 MB per rebuild).
  Cached shards and published index files are never opened for writing, so
  they are now shared by hard link when a reflink is refused; a SQLite
  candidate, which is patched in place, is still a real copy. Every clone
  now removes its target first so no method ever writes through an inode
  another generation still reads. Hard links count as shared bytes in the
  reindex write telemetry, like reflinks.

### Complexity reads branch counts from source facts

- The source-facts walk now counts branch points per callable (a branch
  inside a nested function counts toward each enclosing callable, as the
  complexity query's own AST pass defined it), and the facts payload version
  is 7. The complexity phase uses that count for every definition whose
  range matches a callable and parses only the rest, so on a warm cache it
  parses nothing; it parsed 4,287 files before.
- Caller-file evidence is memoized per symbol within a process. The two
  repository scans behind consumer provenance (indexed callsites and
  source-fallback attribution) answer per symbol independently of which
  other symbols were asked for, so a later call scans only for symbols it
  has not seen; the wrapper phase asked three times.

### Health phases stop rebuilding the compiler program

- Measured per child on a 7,800-file repository (cold cache, no watch
  service): three phase children each spent about 17.5 seconds building the
  TypeScript program to compute 118, 8, and 2 callee cache misses, and the
  complexity phase held 1,975 parsed trees at exit because its per-definition
  source-facts reads parsed every cold file synchronously.
- The prewarm now persists every file's source-facts product in collecting,
  yielding batches, and its callee pass covers the production-callable
  definition sets the phases use (which add interface and class member
  fallback rows the catalog does not carry), so phase children read the
  cache and parse nothing.

### Setup reports what is actually missing

- A cold start on a fresh home directory (npm 11, no caches, a fresh clone)
  installed in 7 seconds, indexed 7,780 TypeScript files in 123 seconds, ran
  the full health audit, and answered search, evidence, and diff-impact in
  about 2 seconds each. Its verdict was still `partial`, because setup
  reported two consent skips for things that were not missing and counted
  demand-started watching and an absent Rust toolchain as unavailable.
- Without consent, the AST parser step now probes which selected-language
  parsers load and reports "nothing to install" when all do; the consent skip
  remains only for a parser that does not load, naming it. Indexer
  remediation reports "nothing to install" when every detected language has a
  runnable indexer. Demand-started watching (the default) is a configured
  state, and its smoke row and the absent-Rust row are optional, so a
  TypeScript repository with everything present reaches `ready`.
- A wait on a path-change wake also compares each watched path's
  modification time with the last one it settled on, so a change that
  already happened resolves immediately even when the filesystem event
  arrives late.

### Children keep the parent's NODE_OPTIONS

- Isolated analysis children (the health prewarm, health phases, diff-impact
  batches) replaced `NODE_OPTIONS` wholesale with their heap bound, dropping
  any `--require` preload, inspector flag, or user-set option the parent
  carried. They now replace only the heap bound, the way reindex already did;
  the helper is shared.
- The reindex runtime-boundary sweep collects before each of its event-loop
  turns, so the trees it parses are freed as it goes.
- Callee cache scans now record a sample of miss identities in the profile,
  so a profile can say which definitions a warm pass did not cover.
- The CLI-spawning contract suites allow 30 seconds per test; they spawn the
  built CLI and timed out under load at the 5-second default.

### Whole-project parses no longer hold every syntax tree at once

- A parsed Tree-sitter tree is native memory behind a wrapper of a few bytes.
  V8 never feels its weight, so it rarely collects the wrapper, and the
  finalizer that frees the tree runs only after a collection has found the
  wrapper dead and the event loop has turned. A whole-project parse therefore
  held every tree it made: on a 7,800-file repository the full-health prewarm
  reached 14,000 trees and ~8.5 GB outside the V8 heap while `heapUsed` sat at
  160 MB. Measured on the same box, forcing a full collection at each batch
  boundary and yielding once keeps a 3,000-file sweep flat at 139 MB across
  three passes; a minor collection frees almost nothing.
- The prewarm now persists every file's import and re-export products in
  batches that end with a full collection and one event-loop turn, before the
  semantic provider builds, so the provider's synchronous dependency-graph
  build reads products and parses nothing. A non-incremental reindex does the
  same for the previous generation before the affected-set shadow builds its
  graph, and only when that shadow will build one.
- The native-pressure estimate behind every parse assumed a tree costs 10x its
  source bytes; measured, it is about 23x, so forced collections came several
  gigabytes too late. The estimate is now 24x.
- The prewarm's first stage read every file's definitions synchronously, and a
  file whose definition product is cold is parsed to compute them: 6,978 trees
  were alive 43 seconds in, before any other stage ran, setting a ~4.7 GB
  high-water mark the process never gave back. Candidate definitions are now
  read in the same collecting, yielding batches; the per-file product they
  persist makes the health phases' later synchronous reads parse nothing.
- The dependency-graph sweep parsed each file twice, once for imports and
  once for re-exports; the import parse now goes through the exact-bytes tree
  cache, so the re-export pass reuses the same tree.
- Freed tree memory stays reusable inside the process but is not returned to
  the OS by glibc; the resident high-water mark is now set by one batch plus
  the bounded tree cache rather than by the repository.

### Faster full health and a durable dossier

- `health --full` phases run in a memory-gated pool instead of strictly one
  at a time: one isolated child per ~7 GiB of half the machine's memory, at
  most four (`SCIP_QUERY_HEALTH_FULL_CONCURRENCY` still overrides). A 61 GiB
  host runs four phases at once; a 16 GiB laptop keeps one. The pool starts
  the heaviest phases first (wrapper candidates, complexity hotspots,
  passthrough candidates, stale abstractions, similar/extract), so the last
  worker does not finish alone. Measured on a 7,800-file repository with
  warm caches and no watch service: 4:20 → 1:29, peak 5.8 GiB.
- The health dossier is published atomically, so an interrupted setup leaves
  the previous complete dossier in place instead of a half-written one. Each
  audit first records an attempt marker (`health-dossier.attempt.json`, run
  id, start time, index generation) that is cleared only after the dossier
  is written; a later setup reports an interrupted audit instead of letting
  the older dossier pass as current, and the dossier names the index
  generation and attempt it completed.
- The project-wide TypeScript reference map assembled from persisted
  fragments is now kept per database for the life of the process, so a child
  that runs several health phases (or `isolated`, `dead`, and consumer
  evidence in one command) builds it once instead of once per consumer.

### Architecture policy is clean again

- The file-access recorder moved from `platform` to `domain` (it has no
  dependencies and is consumed by analysis, symbols, and source code), and the
  compiler-shard planner reads bounded files through the `platform` re-export,
  so `scip-query architecture` reports no forbidden edges and the setup-installed
  Stop hook passes again. Both edges were introduced by the 0.22.0 performance
  work.

### Setup no longer replaces symbolic links or misreports configured projects

- `setup` (and every other revision-aware file mutation: agent guidance,
  hook files, config, suppressions) now writes through a symbolic link to its
  target instead of renaming a regular file over the link. A repository with
  `CLAUDE.md -> AGENTS.md` keeps the link and receives the guidance block once,
  in `AGENTS.md`; previously the link was silently replaced by a regular copy
  (git mode 120000 → 100644). A dangling link is resolved to the path it names
  so the file is created there.
- A TypeScript-only project no longer gets a `partial` setup verdict because
  the Rust semantic session was inapplicable, and `watch.enabled=false` or
  `watch.autoStart=false` is reported as a configured state rather than
  incomplete setup. Skips that still mean incomplete setup (no supported
  language, config errors, an incomplete initial refresh) keep `partial`.

### Bounded full-health semantic prewarm

- `health --full` no longer assembles the project-wide TypeScript reference
  map inside its isolated prewarm child. The prewarm persists reference
  fragments file by file (existence-checked without reading payloads, written
  one provider batch at a time), materializes the remaining per-definition
  references in persisted file batches, and yields between batches so native
  memory is reclaimed. Those fragment rows are the evidence the health phases
  read, so the warm state is unchanged; only the transient multi-gigabyte map
  is gone. On a ~7,800-file TypeScript repository with no watch service
  running (for example during `setup --health`), the child previously grew
  past 17 GiB and aborted with SIGABRT.
- Heap-pressure relief forces a collection before deciding to discard the
  compiler session, so batch garbage is no longer mistaken for live pressure,
  and the release threshold is 75% of the isolated heap.
- The prewarm child's default heap is derived from physical memory (half of
  RAM, bounded to 2–8 GiB) instead of a fixed 8 GiB;
  `SCIP_QUERY_HEALTH_SEMANTIC_PREWARM_HEAP_MB` still overrides it.
- Every consumer of TypeScript reference fragments (health phases,
  `diff-impact` batches, the prewarm) now relieves heap pressure between
  persisted fragment batches: measure after a forced collection, and discard
  the in-process compiler session when live state still exceeds 75% of the
  isolated heap, so the next batch resolves a fresh session. A cold cache with
  no watch service previously failed `diff-impact` on a large repository with
  "JavaScript heap out of memory" because one batch child hosted the whole
  compiler program without ever releasing it.
- `diff-impact` batch children also run with a bounded isolated heap (half of
  RAM, bounded to 2–6 GiB; `SCIP_QUERY_DIFF_IMPACT_BATCH_HEAP_MB` overrides
  it) instead of Node's default old-space limit, and get the full-health phase
  time budget (10 minutes; `SCIP_QUERY_DIFF_IMPACT_BATCH_TIMEOUT_MS` overrides
  it) instead of the generic 3-minute analysis timeout.
- A diff-impact batch no longer computes a whole project's reference fragments
  in-process. When more than 256 files have cold fragments and no watch
  service is running, the semantic consumer tier is reported as failed with
  the remedy (`scip-query health --full` once, or `scip-query watch
--daemon`) and the source-fallback tier still runs; on a 7,800-file
  repository the in-process computation took longer than the 10-minute batch
  budget while the service or the prewarm warms the same rows in the
  background. With warm fragments the same diff-impact takes seconds.

## [0.22.0]

### Bounded indexing for large TypeScript repositories

- Single-project TypeScript repositories above ~3,000 compiler inputs are now
  indexed as balanced compiler shards: path-sorted, byte-weighted partitions,
  each running as its own scip-typescript process in a memory-gated pool and
  streamed together byte-for-byte. A repository whose monolithic program
  exceeded the default child heap now indexes with every child bounded near
  5 GB. Shard planning also learns from measured shard durations
  (`typescript-shard-costs.json` in the cache directory), so partitions
  converge toward equal wall time rather than equal bytes.
- `reindex --force` now rebuilds everything by design: cached language shards,
  per-project shards, and incremental materialization are all bypassed, and
  the force flag implies the whole-project rebuild permission.
- The reindex coordinator no longer deserializes the whole SCIP index to
  sanitize, read metadata, or rebase project roots — those paths stream over
  the protobuf wire format, so forced full reindexes complete within the
  default Node.js heap.

### SCIP to SQLite conversion in-process

- The external `scip expt-convert` binary is no longer required: a streaming
  converter ports the Go tool's exact relational output (canonical occurrence
  ordering, chunking, mentions, enclosing ranges, byte-identical schema) and
  runs in-process, faster than the spawned CLI. Set
  `SCIP_QUERY_SQLITE_CONVERTER=scip-cli` to restore the previous behavior.

### Bounded and faster health analysis

- `health --full` semantic prewarm computes callee evidence in persisted file
  batches and releases its compiler session only under measured heap
  pressure, so the prewarm converges across runs instead of losing all work
  to one out-of-memory crash. Consumer classification reads its persisted
  usage product before parsing, and whole-repository sweeps use cursor
  traversal, keeping every health phase worker bounded.

### Runtime-boundary extraction reuse

- Direct per-file extraction results persist as a content-addressed evidence
  product that names every consulted file (imported constants, resolved call
  targets, definition owners) with its content hash and revalidates them on
  every read. Warm full rebuilds skip the extraction sweep entirely, and the
  cross-file staleness hole in incremental per-file reuse is closed.
- Extraction yields the event loop during whole-repository sweeps so
  tree-sitter's native memory is released mid-sweep instead of at phase exit.
- A forced rebuild with an unchanged input snapshot no longer runs the
  affected-set shadow's whole-index digest oracle, which could misreport tool
  drift as predictor failure; reused indexes keep their drift oracle.

### Watch service resilience under edit churn

- Rapid consecutive edits could fill the TypeScript index-service mailbox
  with responses whose cancelled requesters would never read them, and the
  resulting backpressure fatally stopped the watch service. Responses now
  expire shortly after their requester's deadline, capacity pressure reclaims
  abandoned responses and sheds individual completions instead of stopping
  the service, and a requester that stops waiting removes its own pending
  request.

## [0.21.1]

### Query service resource efficiency

- Concurrent cold clients now elect one startup owner per query-service lane
  before spawning Node.js. This prevents duplicate contenders from loading the
  full query runtime while the lane's durable server state is still being
  published.
- The default query-service pool is capped at four lanes instead of six. The
  `SCIP_QUERY_QUERY_SERVICE_POOL_SIZE` override remains available for workloads
  that deliberately trade additional memory for higher parallel throughput.

## [0.21.0]

### Faster indexing and warm queries

- A bounded persistent query service now keeps common navigation, reference,
  dependency, graph, and source reads warm across CLI invocations. Repeated
  commands reuse generation-scoped graph and source products instead of
  reconstructing them in every process.
- Cold reindexing reuses language and workspace shards more aggressively,
  scopes invalidation to affected compiler inputs, and records per-language
  cost. Incremental TypeScript publication inserts newly added documents and
  no longer rewrites the complete SCIP artifact for ordinary edits.
- Git inventory, worktree identity, project fingerprints, syntax ranges, and
  repeated graph projections are cached or batched. Query startup lazily loads
  expensive TypeScript and Vue components and avoids unnecessary durability
  work for recomputable mailbox traffic.
- Watchers use bounded warm compiler sessions, settle edit bursts, retire idle
  or orphaned processes reliably, and clean up records for removed worktrees or
  reused process identifiers.

### Exact, bounded exploration evidence

- `search`, `outline`, `entrypoints`, `evidence`, `inspect`, and `code` form the
  canonical exploration workflow. Typed projections cover execution, data
  flow, runtime crossings, state, temporal ordering, contracts, identity,
  ownership, and static dependencies without inferring task relevance.
- System maps and connected behavior packets preserve predicates, sibling
  outcomes, call and value-flow evidence, runtime participants, and exact
  source identities while keeping graph and source budgets independently
  recoverable.
- Large human outputs use immutable `scip-query continue` cursors. Source
  snippets retain ordinary indentation and line numbers, repeated evidence can
  use generation-bound receipts, and recovery output is grouped instead of
  emitting hundreds of one-line commands.

### Index and navigation correctness

- Exact file paths now fail closed instead of falling back to unrelated files
  with the same basename. `outline`, `inspect --at`, and graph roots no longer
  merge or relabel symbols from a different module.
- Caller discovery follows named import aliases and rejects same-file callee
  guesses unless call shape and receiver ownership agree.
- Candidate publication verifies exhaustive TypeScript and JavaScript document
  coverage while respecting compiler-target exclusions from providers such as
  Rust. Disk-backed search and source reads remain usable from an existing
  index when refresh fails, with explicit stale-evidence disclosure.
- CLI failures are concise by default, continuation commands use the installed
  executable form, and source/index freshness is disclosed consistently across
  navigation and health commands.

### Workflow and compatibility

- The primary skills now teach the bounded cursor protocol and the canonical
  evidence loop directly. Setup, architecture hooks, and watcher lifecycle
  commands share the same worktree-aware cache and cleanup rules.
- The old `symbols` CLI spelling is replaced by `outline`. Materialized graph
  evidence requires explicit edge family, direction, depth, and edge budget.
- Autonomous work-state, outcome-journal, blocking diff-gate, and cleanup-apply
  subsystems were removed. scip-query now owns repository evidence; the calling
  agent owns task state, mutation authorization, and completion judgment.

### Release reliability

- The default test command caps Vitest at two workers, matching the repository's
  proven memory envelope and preventing release preflight worker RPC timeouts.
- Release calibration exercises TypeScript, Python, and Rust repositories with
  source-backed assertions for reindex, outline, code, references, call graphs,
  complexity, data flow, and slices.

## [0.20.0]

### Maintained native SQLite distribution

- `better-sqlite3` is upgraded to 13.0.2, whose N-API binaries ship inside
  the dependency tarball. New installs no longer resolve the abandoned
  `prebuild-install` helper. The repository explicitly denies npm's inferred
  `node-gyp rebuild` fallback because the bundled binary needs no lifecycle
  setup.
- The public runtime floor is now Node.js 22, matching the required native
  dependency instead of advertising the obsolete Node 18 contract; every
  published bundle now targets the same runtime floor. Install output and the
  README recommend Node.js 24 LTS while distinguishing it from the supported
  minimum.
- Runtime-contract tests and a Node 22/24/26 CI matrix exercise a real SQLite
  database, while install guidance distinguishes bundled SQLite binaries from
  the remaining Tree-sitter lifecycle scripts.

## [0.19.10]

### Safer setup and removal

- Real uninstall now requires an explicit global or project scope, while a
  scope-free dry run safely previews both. Project-hook removal no longer
  depends on resolving an install-only command identity, and ordinary
  uninstall output summarizes retained personal skills unless `--verbose` is
  requested.
- Guided setup requires an interactive terminal and rejects conflicting JSON
  or automatic modes. Hook removal has a non-writing preview, rejects
  installation-only force semantics, and reports removal-specific outcomes.
- Watch timing options are explicitly process-local: status and stop reject
  them, and an already-running daemon refuses overrides it cannot apply.

### Honest outcomes and recoverable evidence

- Partial reindex results identify every skipped language and reason. Project
  initialization and agent setup derive their messages from actual
  written/unchanged/skipped results instead of reporting categorical success.
- Suppression receipts disclose their effective scope, reason code, evidence
  count, expiration, and revision.
- Verified cleanup application has a same-plan `--dry-run` that names exact
  files, symbols, ranges, deleted lines, and the verification oracle before
  the source-mutation boundary.
- The final human pagination marker now names transport completion separately
  from command-result coverage, preventing a fully retrieved bounded or
  sampled result from being mistaken for complete semantic evidence.

## [0.19.9]

### Agent-readable command output

- Human output is now the default evidence format for agents. `code` renders
  only the resolved path, one-based range, symbol identity, language, and
  whitespace-preserved numbered source; complete output no longer receives a
  pagination wrapper merely because a page size was supplied.
- Every public JSON-capable command exposes the same `--json`,
  `--result-only`, and `--compact` modes. The stable envelope remains
  compatible for programs, while result-only output removes transport
  metadata and `code` returns a minimal ordered line representation.
- Partial human pages retain multiline hierarchy and split at complete line
  boundaries whenever possible. Exact resumable continuations remain
  mandatory for genuinely partial output, and malformed numeric flags now
  fail explicitly instead of accepting a numeric prefix.
- Bundled Claude, Codex, and shared-agent skills prefer ordinary output,
  reserve JSON for programmatic consumers, and no longer preselect page sizes
  or recommend compact JSON for model-readable evidence.

### Durable state and concurrency

- Atomic file replacement, committed outcome and suppression records,
  generation pointers, shared-cache leases, watcher refresh requests, and
  semantic mailboxes now preserve explicit operation identity across crashes,
  retries, concurrent owners, stale completions, and partial legacy records.
- SQLite and SCIP publication use immutable generation artifacts with
  conservative recovery, retained-reader protection, corruption detection,
  and bounded garbage collection. Incremental publication rejects incomplete
  affected sets and preserves rich metadata owned by unaffected documents.
- Stop hooks and diff-gate runs share bounded evidence leases and execution
  deadlines. Automatic suppression requires versioned policy evidence,
  expiration and content-hash checks, and anomaly escalation instead of
  treating repository-writable metadata as independent authority.

### Query performance and evidence integrity

- SQL-backed navigation, graph-risk, file-resolution, coupling, and re-export
  analysis reuse prepared data products, parameterized scopes, bounded
  batches, and indexed lookup paths instead of repeated broad scans. Recorded
  before/after ledgers preserve command-output equivalence alongside the
  measured latency gains.
- Watch refreshes distinguish rebuilt and reused work, suppress redundant
  requests, preserve cache ownership, and avoid competing manual reindexes.
  Diff-gate containment now completes the current repository-wide change in
  seconds rather than allowing duplicate long-running detector processes.
- Public configuration, reindex metadata, committed records, TypeScript
  declarations, schemas, command documentation, and downstream consumer
  fixtures were evolved together with explicit compatibility handling.

## [0.19.8]

### Complete agent evidence

- Every descriptor-backed command now supports resumable output pages backed
  by one immutable private snapshot. Pages report exact character totals,
  bind cursors to the original invocation and content hash, and emit the exact
  continuation command without rerunning a nondeterministic query.
- Incomplete machine-readable and human pages identify themselves as
  incomplete evidence. Generated project guidance requires agents to retrieve
  every page before drawing a conclusion, changing evidence commands, or
  reporting completion.

### Diff-gate containment

- CLI and Stop-hook gates now share a per-project single-flight lease, so
  overlapping agents report the live owner instead of multiplying detector
  work.
- Gate evaluation runs in an owned child with a finite 60-second deadline, or
  180 seconds with `--full`. Timeout terminates and reaps the child and fails
  closed.
- Historical finding reconciliation replays at most one comparison base per
  foreground gate, runs only the detectors needed for that base, and leaves
  deferred findings open with exact counts.

### Security and operational hardening

- Repository-controlled paths, tools, regular expressions, persisted records,
  subprocesses, and output now cross explicit containment, size, time, and
  trust boundaries. Terminal text is rendered inert, and destructive cache
  operations require verified ownership.
- Watchers and semantic mailboxes back off while idle, suppress redundant
  refreshes, and preserve one canonical source identity across filesystem
  aliases.
- Production dependency audit and release preflight now reject high-severity
  production advisories; the shipped production dependency tree is clean.

## [0.19.6]

### State and process resilience

- Index publication now binds SQLite, SCIP, metadata, cursors, semantic
  sessions, and retained generations to one immutable generation identity.
  Shared-cache hydration and lease updates preserve current ownership across
  concurrent writers and crash recovery.
- Watch/reindex locks, refresh requests, TypeScript and Rust mailboxes,
  evidence counters, suppressions, and outcome records now use explicit
  operation identities, bounded queues, durable publication, conservative
  owner reclamation, retry-safe transitions, and versioned compatibility
  readers.
- Child processes, workers, verified downloads, and Rust LSP framing have
  finite time, byte, output, and shutdown budgets with typed timeout,
  overflow, cancellation, and recovery outcomes.

### Public and durable contracts

- CLI JSON, project configuration, reindex metadata, committed suppression and
  outcome files, and Rust durable-session messages have explicit current,
  legacy, malformed, and future-version policies. Incomplete history and
  partial metadata disclose their reduced capabilities instead of silently
  acting current.
- The published TypeScript declaration surface is checked across all 72
  export paths and 871 declarations, including transitive declaration chunks
  and a downstream consumer compile fixture.

### Windows sidecar and npm release

- The Windows sidecar carries a versioned provenance manifest binding its
  immutable SCIP source commit, pinned Go toolchain, build contract, PE
  machines, sizes, and SHA-256 hashes. Build, sidecar pack, and release all
  reject stale, partial, swapped, or unverifiable binaries.
- Existing npm versions are accepted only after local pack reports, registry
  metadata, downloaded tarball hashes, package coordinates, and provenance
  bytes agree. Only an explicit npm `E404` authorizes first publication;
  ambiguity and concurrent different-content winners fail closed.
- `npm run release:npm` owns the complete two-package workflow: test/build/API
  preflight and both packs from one clean, unchanged Git revision precede
  registry mutation, the sidecar publishes and verifies first, the main
  package publishes and verifies last, and a durable schema-versioned local
  state record binds the canonical HTTPS registry, source revision, and exact
  artifacts so every partial state is observable and safely retryable. Direct
  `npm publish` is guarded because it cannot provide that cross-package
  recovery contract.

## [0.19.5]

### Agent evidence and workflows

- Every public command now declares an agent-facing contract describing its
  inputs, returned units, evidence class, and default coverage. JSON envelopes
  report whether results are complete, bounded, sampled, or unknown; compact
  summaries preserve the identities agents need without blind line clipping.
- `refs` supports stable, index-generation-bound pagination with explicit
  totals and continuation cursors. Heavy navigation, planning, and diff-gate
  commands expose compact machine-readable output and concise agent summaries.
- Claude Code hooks reject unsafe `head`, `tail`, and line-range truncation when
  a compact or paginated alternative exists, and provide one context-window
  reminder to reconsider native text search for relationship and completeness
  questions. Shared guidance is expressed as moment-based evidence gates.
- The bundled planning workflow now has a short ordinary path and a separate
  high-assurance certificate. Skill descriptions use problem-language trigger
  phrases, and native file reads remain available for literal source facts.

### Architecture and release operations

- Architecture enforcement distinguishes production ownership from tests,
  preserves boundary-specific file ceilings, and detects additional coarse
  cycles without weakening the repository's declared layer policy.
- The main npm publish lifecycle invokes the Windows sidecar publisher directly
  while keeping dry runs and validation paths registry-safe.

## [0.19.3]

### Performance and operations

- Watchers now suppress a queued cooldown reindex when the completed index's
  fingerprint proves the queued file events are already represented. Stale or
  unavailable freshness still preserves the follow-up refresh.
- A bounded two-segment activity ledger powers rolling 24-hour watch status
  counts for rebuilt, reused, failed, and suppressed refreshes plus estimated
  logical artifact bytes. The estimate is explicitly not physical SSD writes.
- Source watching retries with 500 ms polling only when the host refuses an
  event-backed subscription with `EMFILE`, preserving refresh correctness
  without adding polling I/O to the normal path.

## [0.19.2]

### Fixes

- Watch-service reuse no longer reports a startup warning when a sandboxed
  client cannot update the optional activity timestamp in the user cache.
- Reindexing now removes abandoned staging workspaces under the exclusive
  reindex lock. Affected-set history stores compact calibration summaries and
  rotates at 8 MiB with one previous segment instead of appending unbounded
  full records; the complete latest status record is unchanged.

## [0.19.0]

### Architecture coherence

- New `architecture` query and CLI command evaluates compiler-resolved imports and reexports against a declared layer policy, reporting forbidden, undeclared, reciprocal, and cyclic dependencies with machine-readable evidence.
- Architecture policy can require complete file classification and an acyclic layer graph. `diff-gate` now ratchets architecture findings so changed code cannot introduce new boundary violations.
- The scip-query repository now enforces a complete 14-layer target architecture: all source files are classified, every allowed relationship is explicit, and architectural cycles and implicit dependencies are rejected.

### Internal boundaries

- Project inputs, indexer toolchains, cache layout, watcher state, file resolution, and semantic evidence now have focused domain, platform, source, query, and symbol contracts instead of depending on mixed runtime or resolution modules.
- Git worktree-aware watcher behavior and shared-generation cache reuse retain their existing operational contracts while their host mechanisms move behind the platform boundary.
- Architecture guidance, planning records, command documentation, skills, tests, and committed outcome/suppression records now describe and protect the target structure.

## [0.18.0]

### Skills (semiformal reasoning certificates)

- The skill suite now enforces a semiformal certificate discipline calibrated against a 14-ticket plan→implement→review retrospective: `scip-concrete-plan` produces contextual definitions, numbered premises with complete state-authority writer/reader enumeration, counterexample attacks with permanent `HOLE`/`HELD` outcomes, a coverage matrix, per-step deployability declarations, and a derived verdict with hole counts. `scip-verify` refutes a PASS with executed probes before claiming it; `scip-debug` requires a rival hypothesis and an executed discriminator for cross-file root causes; `scip-integrity-audit` attempts the defense before filing an accusation and derives a counted verdict; `scip-maintainability` requires a unifying definition plus a strongest-dissenter check before consolidation; `scip-cleanup-audit` refutes deletions against known blind spots; `scip-claim-audit` and `scip-api-impact` gain completeness counts and consumer disposition tables; `scip-explore` distinguishes descriptions (citations) from conclusions (discriminators).
- New skill `scip-root-cause`: diagnose the design flaw behind a family of recurring bugs — source-traced bug-family table, falsifiable flaw hypothesis with a rival kill-list, retrodiction plus executed latent-instance hunts, and a four-rung minimal-invasiveness remedy ladder that hands off to `scip-concrete-plan`.

### Fixes (Windows indexer spawn)

- Language indexers no longer fail with `spawn EFTYPE` on Windows. Resolved `.js`/`.cjs`/`.mjs` bin targets (the bundled `@sourcegraph/scip-typescript` bin) now run through the current Node executable, Windows binary resolution only accepts real `.exe`/`.com` executables from `where` (npm's `.cmd`/sh shims fall through to the bundled bin), and npm auto-install runs through the shell on Windows. Mechanism-verified with unit tests and a macOS smoke run; not yet confirmed on a Windows machine.

## [0.17.2]

### Performance (agent command latency)

- `code`, `outline`, and `refs` now load leaf command descriptors instead of initializing the complete command catalog, while invocation-scoped Git/worktree context and generation freshness are reused across command setup. The measured navigation campaign records stable output contracts across clean, dirty, and watcher-backed runs.
- `affected` batches compiler-backed caller evidence once per breadth-first frontier. `plan-context` reuses those batched callers, single-file dependency edges already computed by `system`, and the invocation's resolved Git HEAD instead of repeating equivalent graph and Git work.
- `diff-impact` derives changed names, line ranges, renames, and deletions from five shared Git reads instead of nine overlapping subprocesses. The final campaign snapshot reduced warmed medians from 1,722 ms to 802 ms for `plan-context`, 941 ms to 304 ms for `affected`, and 1,342 ms to 575 ms for `diff-impact`; same-build A/B runs preserve byte-identical output for each retained change.

### Fixes (worktree freshness and watcher reuse)

- Worktree identity, shared-generation leases, CLI preparation, and watch-service reuse now carry one resolved Git context through the invocation. Cache trust is rejected when committed trees or worktree ownership differ, while unchanged generations avoid redundant hashing and subprocess probes.

## [0.17.1]

### Fixes (worktree watcher isolation)

- Automatic refresh now persists and validates the Git worktree identity of each daemon. Every default-managed worktree starts or reuses its own watcher, watches only its own checkout, and sends reindex output only to its own writable cache; portable source subscriptions detect ordinary unstaged edits on Node 18 Linux, Git polling independently detects `HEAD` and index changes, and `watch --status` reports the bound root and worktree ID.

## [0.17.0]

### Performance (Git worktree warm starts)

- Clean Git worktrees at the same repository snapshot now warm-start from one immutable shared index generation while retaining separate writable local caches. Concurrent cold worktrees coordinate one generation build, dirty edits stay isolated to their checkout, safe content-keyed evidence reads through a bounded repository database, and managed caches for removed worktrees are reclaimed automatically. `SCIP_QUERY_SHARED_CACHE=0` disables the behavior, and explicit cache/database overrides remain private.
- Shared-generation reuse now verifies producer compatibility, complete peer artifacts, SQLite state, and full source stability. Hydration rolls back the complete prior local cache on failure; cleanup coordinates with lease writes and protects live watcher/build/hydration processes, ownership checksums, and physical path containment.

### Accuracy (effectiveness verification)

- Effectiveness events now preserve the resolved Git comparison commit. After `HEAD` advances, a clean gate run replays the original comparison before marking a finding fixed: committed defects remain open, committed repairs receive verified credit, moving refs cannot change the baseline retroactively, and dirty or unavailable replays remain pending. Legacy events stay readable and retain their existing conservative classification.

## [0.16.1]

### Fixes

- Outcome history now uses one committed `.scipquery/events/*.json` file per event instead of appending to `.scipquery/ledger/events.jsonl`. This makes concurrent branch writes touch independent paths. The reader remains backward compatible, and the next gate write migrates valid legacy records before removing the old file and its scoped merge rule.

## [0.16.0]

### Notable (setup and automatic indexing)

- **`setup` is now an interactive project wizard.** In a terminal, `scip-query setup` presents a keyboard-controlled checklist for detected language indexers, detected Tree-sitter AST parsers, bundled agent skills, checkout-local hooks, automatic refresh, and the optional initial health audit. `--yes` accepts the recommended defaults for automation, while `--json` remains non-interactive. The redraw logic keeps the checklist anchored while moving with the arrow keys.
- **Detected AST parser packages can be installed by setup.** Setup installs the Tree-sitter runtime and detected language grammars using the versions pinned by `scip-query`, then probes them again and reports any recovery action. Developers no longer need to discover the package-specific npm commands themselves.
- **Automatic indexing is demand-started and project-local.** Setup enables automatic refresh unless an existing project explicitly opted out, starts or reuses the checkout's watch service, and verifies the service deadline and language capabilities. The service wakes when the project is used, idles when there is no work, and keeps hook preferences in ignored checkout-local files rather than repository records.
- **Setup guidance now describes the optimal TypeScript and Rust paths.** The bundled `scip-setup` skill and README cover TypeScript SCIP indexing, persistent `ts-morph` semantics, conditional workspace project shards, Rust SCIP indexing through `rust-analyzer`, durable demand-started Rust semantic sessions, Tree-sitter fallbacks, capability verification, and the distinction between committed records, checkout preferences, and user-environment changes.

### Performance (eliminating repeated work)

- **Incremental TypeScript SCIP documents and semantic fragments.** TypeScript indexing persists per-document SCIP fragments, computes a conservative affected-file closure, and republishes only affected documents into generation-based SQLite indexes. Shadow-mode measurements expose predicted versus actually changed documents before the affected-set optimization is trusted for a project.
- **Persistent TypeScript semantic sessions.** Repeated semantic queries reuse loaded TypeScript projects and exact caller/reference fragments across requests and processes. Workspace mode updates only the owned project and invalidates dependent projects when necessary; a single-project repository continues to use the compiler project's own incremental behavior rather than being artificially split.
- **Generation-based SQLite publication and repair.** Incremental index updates publish an immutable generation and atomically make it current, retain a recovery generation, and diagnose or repair damaged generation state instead of forcing every refresh through a full rebuild.
- **Durable Rust semantic reuse.** Rust semantic queries reuse complete `rust-analyzer` responses through a readiness-aware durable session, with ordered protocol barriers, deadline-bounded synchronization, stale-response rejection, and worker fallback. A stopped durable session in `status` means demand-idle, not unavailable.
- **Faster cold TypeScript dead analysis and `twin-drift`.** Exact TypeScript caller resolution is batched and cached, while full `twin-drift` scans prune impossible candidates earlier and use indexed lookup paths.
- **New repeated-work instrumentation.** Work identities and `work-audit` profiles attribute repeated computation to subsystems so optimization candidates can be selected from measured reuse misses instead of command-level wall time alone.

### Accuracy and credibility

- **TypeScript detector certification.** Factual dead-code evidence and TypeScript graph, architecture, React, and Vue signals gained calibrated fixtures and evidence contracts. Vue reference identities are qualified correctly, navigation callers exclude reference-only edges, and capability output distinguishes syntax-only checks from semantic verification.
- **Rust detector hardening.** Dead-code evidence now preserves implicit imports and excludes trait requirements, trait implementations, convention-driven twins, and trait wrappers where the apparent duplicate or unused symbol is part of Rust's language contract. Signature candidates are restricted to cases the available evidence can support.
- **Python detector hardening.** Python liveness now preserves runtime exports, protocol hooks, and model/framework conventions that consume symbols indirectly.
- **Investigatory health findings are labeled as candidates.** Composite health output discloses capability limits and keeps heuristic findings investigatory instead of presenting them as automatically actionable facts. Accuracy roadmaps now record which detector families were calibrated, certified, unsupported, or deliberately limited.

### Fixes and maintenance

- Setup now applies automatic-refresh defaults consistently and keeps local setup preferences separate from committed repository records.
- Full-result query limits remain within SQLite's parameter limits instead of failing on large candidate sets.
- The repository's own actionable health findings were resolved; remaining reviewed signals are recorded as explicit suppressions rather than silently ignored.

## [0.15.0]

### Breaking (behavior change for one command)

- **`suppress` writes one file per suppression instead of appending to `.scipquery.json`.** New suppressions land in `.scipquery/suppressions/<finding-id>.json` (check-level suppressions get a stable `CHECK-<hash>.json` name), stamped with `createdAt`. One-file-per-suppression makes concurrent branches merge without conflict and stops the config file from churning on every acceptance. Existing `suppressions[]` entries in `.scipquery.json` keep working (the gate reads both stores, identical matching semantics) — they are just no longer written. Commit the suppression files with your change.

### Notable (new capabilities)

- **`setup` now completes automatic-indexing installation instead of only describing it.** A project with no prior watch decision gets `watch.enabled: true`; an existing explicit `false` remains an opt-out, and `setup --guided` presents enablement as a recommended consent choice. Setup starts or reuses the project service after reindexing, verifies its published clean-idle deadline, and reports Rust's final durable/worker transport, lifecycle state, and fallback after the health audit. The status read itself is passive; semantic health work may legitimately wake rust-analyzer. `init` now writes the same enabled demand-started default.
- **Committed outcome-event ledger.** Hook-mode `diff-gate` runs now mirror finding transitions (caught / resolved / suppressed / reopened) into `.scipquery/ledger/events.jsonl` — an append-only, one-event-per-line log stamped with the HEAD commit and, when known, the finding's SCIP symbol. A scoped `.gitattributes` (`merge=union`) is written alongside it, so concurrent appends from different branches merge without conflict; read-side dedupe by `(check, findingId, event, commit)` absorbs replays. Unlike the per-machine `evidence.db` ledger, this file is meant to be committed: outcome history survives re-clones and aggregates across every machine and agent working the repo. Ledger writes never block the hook — failures degrade to a stderr note.
- **New command: `effectiveness`.** Reads the committed event ledger and reports, per diff-gate check: findings caught, fixed by code changes (disappeared without a suppression), suppressed, still open, reopened, `moved` (rename noise — a resolved id whose symbol was re-caught under a new id at the same commit), precision (fixed ÷ concluded), and median days-to-fix. `--since 30d|12w|<ISO date>` windows by when the finding was caught, `--check <name>` filters, `--json` emits the standard envelope. This is the tool keeping score on itself: suppressions count against a detector's precision, fixes count for it.
- **Setup now reports and enforces ownership scopes.** Guided actions and setup results identify repository records to commit, checkout preferences to keep local, and user-environment changes. Project hooks always target `.codex/hooks.json` and `.claude/settings.local.json`, are excluded through `.git/info/exclude`, and refuse to alter an already tracked target. `--shared` remains accepted as a deprecated compatibility flag but no longer writes tracked Claude settings. Guided indexer consent now controls the installer, and the decorative parser-runtime question was removed.
- **Installed Stop hooks now update effectiveness history.** The normal `hook-stop` path shares the same caught/resolved/suppressed/reopened recorder as legacy `diff-gate --hook`, including clean runs that resolve earlier findings. Generated agent guidance requires committing suppression and outcome records while forbidding commits of checkout hook files; project uninstall names those shared records as intentionally preserved.

### Breaking (behavior change for one config key)

- **A non-empty `indexer.typescript.projects` list is now authoritative.** When set, exactly the listed projects are indexed: automatic tsconfig discovery does not run and the repo root is no longer re-added alongside the list (even when the root tsconfig covers subdirectories). Files covered only by an excluded root tsconfig (e.g. shared ambient `.d.ts` files) drop out of the index — pick the list deliberately. An empty or absent list falls back to full discovery, unchanged. Previously the configured list was merged additively with discovery, which made it impossible to exclude a whole-repo root shard.

### Notable (new capabilities)

- **Per-project TypeScript shard caching in workspace mode.** With `indexer.typescript.projectMode: "workspace"`, each tsconfig project shard now has its own fingerprint and cached SCIP artifact (`language-indexes/typescript-projects/`); a reindex after an edit reruns only the changed projects and their dependents instead of every shard. Dependency edges come from workspace `package.json` dependencies and tsconfig `paths`/`references` targets (resolved through `extends` chains); unparseable manifests fail toward depend-on-everything, so the cache can over-invalidate but never serve a stale shard. Every per-project reuse decision appears in `reindex --json` shard diagnostics with an explicit miss reason (`typescript:<project>` entries). Metadata stays v3-additive: older binaries ignore the new field, and older metadata simply classifies every project as a miss. Measured on a 2,438-file four-package monorepo: full rebuild 57s (single mode) → 27s; reindex after an edit in a leaf package 35s → 9.5s.

## [0.11.0]

### Breaking (one-way doors — read before upgrading)

- **`npm install` no longer installs anything beyond the package itself.** Postinstall used to symlink skills into your home directory and could shell out to `brew`/`go install` for missing toolchains. It now prints exactly one line — `scip-query installed -- run 'scip-query setup' in a repo to enable skills, hooks, and the index.` — and does nothing else. Run `scip-query setup` explicitly in a project to get skills, hooks, and a first index.
- **Project hooks are checkout-local.** `scip-query setup` (and `setup-hooks`) write Codex and Claude Code hooks to `.codex/hooks.json` and `.claude/settings.local.json`, exclude both through `.git/info/exclude`, and will not mutate a path Git already tracks. A teammate's agent tooling preferences therefore do not land in Git. The old `setup-hooks --shared` input is deprecated and now has the same local behavior. `setup-hooks --remove` writes an ignored decline tombstone so a later `setup` won't silently re-add hooks you removed; `--force` overrides it.
- **Suppression IDs use a new stable hash.** `.scipquery.json` suppression `id`s are now derived from `(check, symbol, file)` only, not the full match set, so an unrelated new similar function elsewhere no longer silently un-suppresses an accepted finding. Existing legacy-format IDs still match (dual-matching) — nothing in your config needs to change today — but `config-validate` now prints an info diagnostic naming the stable replacement for each legacy entry.
- **Windows no longer ships a vendored `scip.exe`.** The 39 MB vendored binary is gone. Windows installs now receive the binary through `scip-query-scip-windows`, a universal (x64 + arm64) os-gated optional npm dependency fetched only on Windows; resolution order is PATH → `SCIP_QUERY_SCIP_BIN` env → sidecar package → printed instructions. Publishing the main package auto-builds and auto-publishes the sidecar (`prepublishOnly`). Set `SCIP_QUERY_SCIP_BIN` to a local `scip.exe` to override.
- **`convergence` is deprecated.** Use `similar <symbol1> <symbol2> --plan` instead. `convergence` still works (as a thin alias) but is not the documented path going forward.
- **`drift`'s pattern-deviation channel is now opt-in.** The "only sibling in this directory depends on X" noise channel used to run by default; it now requires `--patterns`. `drift` also gained `-n/--limit <n>` (default 50) — previously unbounded output could reach hundreds of KB on a large repo. Unused-import and layer-violation findings are unaffected and still run by default.
- **`doc-reference` findings are now split by citation granularity.** Only line-anchored citations (`file.ts:123`) or citations of a file that was deleted/renamed still block `diff-gate`. A bare file-mention citation (no line anchor) is now advisory: it prints and is suppressible but never fails the gate by itself.
- **`tla verify` groups findings by default.** Human-mode output now prints findings grouped by `(category, modelElement)` with a count and up to 3 exemplars per group, instead of every finding individually — one Vega-scale model previously produced 10,724 lines of output from a handful of root causes. Pass `--full` to get the old ungrouped behavior. `--json` is unaffected except for a new `findingGroups` summary alongside the still-complete `findings` array.

### Notable (new capabilities)

- **New commands:** `duplicate-bodies` (finds byte-identical small callable bodies across files — the "same helper copy-pasted into seven files" shape `similar`'s shape-based scoring is too coarse to catch), `twin-drift` (finds same-name or near-name functions across files whose bodies have diverged — a signal one side got a fix the other never received), `uninstall` (reverses `install-skills`/`setup-hooks`, with `--dry-run`), and the `tla` model-checking family: `tla scaffold` (draft a TLA+ spec/config/mapping from indexed code), `tla instrument` (generate a trace recorder plus wiring sites), `tla trace-check` (prove a recorded execution is a legal model transition via the real TLC checker), and `tla fetch-tools` (download the sha256-pinned `tla2tools.jar`). This release also adds `tla verify`/`trace-check --timeout-ms` and `tla verify --full`.
- **`tla verify` actually verifies now.** Declared `reads` are checked against a static scan (not just parsed and ignored); variable/action referents that resolve to a type instead of a value produce a hard error; every waiver requires a reason and is counted in the output; the checker's config `INVARIANT`s are cross-checked against the mapping's declared invariants. A PASS with unwaived findings is no longer possible, and the proof summary is itemized (`writes: N verified, M waived`, etc.) instead of a single overclaiming sentence.
- **Two new `diff-gate` checks:** `twin-partner` (advisory — a changed symbol has a same-name twin elsewhere that this diff left untouched) and `coverage-contract` (a configured `.scipquery.json` `coverageContracts` entry drifted from its ground-truth source — enumeration rot).
- **Three new lens skills:** `scip-twin-drift`, `scip-claim-audit` (classify whether an "available"/"verified"/"safe"/"PASS" claim is derived from a real check or merely asserted), and `scip-probe-reachability` (prove whether a parser/AST branch is actually reachable by running the real parser on minimal inputs).
- **Skill set consolidated.** `scip-adoption`/`scip-query-setup` merged into `scip-setup`; the four-skill cleanup family collapsed into `scip-cleanup-audit` (report-only, three modes) and `scip-cleanup-improve` (autonomous fixing loop); every workflow now closes out through a single `scip-verify` skill instead of duplicated inline postchecks.
- **Skill set standardized on the `scip-` prefix.** `concrete-plan` → `scip-concrete-plan` and `tla-model-system` → `scip-tla-model-system`; `install-skills` prunes the old symlinked names automatically on the next run, no manual cleanup needed. `_shared` is the one intentional exception (reference infrastructure loaded by other skills, not user-invoked).
- **New skill: `scip-conductor`.** Bundles the previously user-global-only "conduct a multi-phase program" method (plan, delegate, verify handoffs, close, with pre-registered benchmarks) as a first-class installed skill, routed from the `scip-query` router with a tie-break against `scip-concrete-plan` (one change vs. a program of changes with delegation).
- **README documents every bundled skill.** A new "Bundled skills" table in README.md lists all 25 installed skills with a one-line essential-difference summary each, explicitly disambiguating the clusters that are easy to confuse (`scip-concrete-plan` vs `scip-conductor`, `scip-cleanup-audit` vs `scip-cleanup-improve`, `scip-verify` vs `scip-integrity-audit` vs `scip-maintainability` vs `scip-twin-drift`, `scip-directory-architecture` vs `scip-maintainability`).
- **`analysisBudget` JSON disclosure extended to every budgeted command.** Previously only `diff-gate --json` disclosed when a large-index scan cap engaged. Now `change-surface`, `incomplete-migration`, `dataflow`, `slice`, `plan-context`, `complexity`, `dead`, `extract-candidates`, `locality-candidates`, `cleanup-plan`, `recent-duplicates`, and every command built on the generic list/report/table command builders (`refs`, `imports`, `trace`, `similar`, `drift`, `isolated`, `unused-params`, and more) include an `analysisBudget` field in their JSON envelope whenever a cap engaged (omitted otherwise) — a reduced-coverage pass no longer presents as a full one to a JSON consumer.
- **Every command's evidence tier is now architectural, not per-command artisanal.** Human output prints a heuristic disclaimer and `--json` stamps an `evidence: "graph-fact" | "heuristic" | "mixed"` field for every command, driven by the descriptor registry rather than five different disconnected mechanisms. "Safe to delete" language is gone everywhere except compiler-verified (tier-4) output — cleanup findings now read "deletion candidates; confirm with cleanup-plan --verify."
- **`cleanup-plan --verify` reads the real checker exit status.** The banner is now `VERIFIED (<oracle>)` (naming `tsc`, `go build`, `ruff`, `python-compileall`, `clj-kondo`, or `cargo check`) instead of a blanket "COMPILER-VERIFIED", and it discloses when working-tree files outside the plan were dirty at verification time.
- **`finding-outcome ledger` and precision reporting.** `diff-gate` now tracks each check's resolution/suppression rate over time; low-precision checks surface a nudge in `--hook` mode, and `health --json` reports `detectorPrecision` per check.
- **Snapshot-doc policy.** `.scipquery.json`'s `docs.snapshotPaths` globs (or an inline `<!-- scip-query: snapshot -->` marker) exempt dated ledger/report docs from `doc-reference`/`doc-drift` findings, eliminating a recurring wall of false doc-drift positives on append-only docs.
- **Health dogfood: 97 → 100.** The layer policy gained `runtime → tla` (the CLI layer importing its own query module, the established pattern) and `src/core` is now a legal dependency for `source`, `semantic`, `runtime`, `tla`, and `language-parsers`. `escapeRegex` moved to a new zero-dependency `src/core/regex-utils.ts`, restoring the documented invariant that `src/semantic` never imports `src/source`. `binaryAvailable` moved to `src/core/command-availability.ts`; the shared download/checksum/cache primitive both `tla fetch-tools` and the Windows `scip.exe` fetcher needed now lives in `src/core/verified-binary-fetch.ts`, letting three prior "we'd extract this but `src/core` isn't reachable yet" suppressions be deleted outright. Four duplicate-body pairs were consolidated into shared helpers; three were left as documented intentional variation (React/Vue parity functions, echo/baseline remediation text) rather than force-merged.

### Fixes (accuracy / false-positive)

- **Three false-dead archetypes fixed.** Symbols consumed only via `import type` across a `tsconfig` path alias are no longer reported dead. pnpm-workspace cross-package consumers are now resolved via a new workspace-package resolver (this also fixed a real bug — `fanInBySymbolId.get(id) === 0` treated an _absent_ symbol the same as a zero-reference one, suppressing semantic enrichment broadly, not just for the workspace case). Vue `<script setup>` composable consumers were verified already correct and gained a regression fixture. Where the remaining gap couldn't be closed this release (an ambiguous leaf name across an unresolved barrel re-export hop), the finding is now labeled `unconfirmed` instead of asserted `dead`.
- **`diff-gate` fails closed.** A git-diff-unavailable condition (diff too large for the exec buffer, a bad `--base`, or a git error) now exits nonzero having run zero checks, instead of silently passing.
- **`doc-drift` epoch-0 timestamp bug fixed.** A doc whose only commit touched it as part of a >50-file bulk sweep now falls back to file mtime instead of being reported as "last changed at the Unix epoch."
- **SANY XML export was silently dead code.** `-o <path>` on the SANY invocation meant "offline mode," not "output path" — the real-parser XML export path never actually ran. Fixed the invocation and rewrote the XML grammar parser against real `tla2tools` v1.8.0 output.
- **`tla verify`/`trace-check` timeout misclassification fixed.** `spawnSync`'s own timeout kill has no `ETIMEDOUT` error shape — only `signal: 'SIGTERM'` — so a genuine timeout was previously reported as an ordinary `failed` run. A SIGTERM landing at or after the requested `timeoutMs` boundary is now classified `timed-out`.
- **Calibration retunes from external repo validation:** `duplicate-bodies`' default `--min-loc` raised from 1 to 3 (kills 1-line forwarding-stub noise); `twin-drift` excludes synthetic constructor-style leaves and test-only groups; `co-change` exempts locale/i18n sibling resource files from hidden-coupling findings; `stale-abstractions`/`wrapper-candidates` gained an explicit false-positive-rate caveat and were demoted from the default `cleanup-audit` sweep to an opt-in deep-dive.
- Assorted smaller fixes: parameterized SQL in a scope filter (injection-shaped hygiene, no known exploit), fan-in/hotspot queries no longer counting a symbol's own defining file as a consumer, AST-based cyclomatic-complexity counting, nested `.gitignore` support, and Vue single-file-component script extraction unified across the codebase.

[0.17.2]: https://github.com/PlunderStruck/scip-query/releases/tag/v0.17.2
[0.17.1]: https://github.com/PlunderStruck/scip-query/releases/tag/v0.17.1
[0.17.0]: https://github.com/PlunderStruck/scip-query/releases/tag/v0.17.0
[0.11.0]: https://github.com/PlunderStruck/scip-query/releases/tag/v0.11.0
