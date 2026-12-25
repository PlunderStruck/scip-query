# JSON output

Every command that answers something takes `--json`:

```bash
scip-query refs RetryPolicy --json
```

```json
{
  "kind": "scip-query-result",
  "schemaVersion": 2,
  "producer": { "name": "scip-query", "version": "0.27.0" },
  "command": "refs",
  "args": ["RetryPolicy"],
  "options": {},
  "result": {
    "matched": true,
    "resolved": { "symbol": "…", "shortName": "RetryPolicy", "relativePath": "src/retry.ts", "startLine": 12 },
    "otherMatches": [],
    "totalMatches": 1,
    "references": [
      {
        "relativePath": "src/client.ts",
        "line": 40,
        "code": "const policy = new RetryPolicy(options)",
        "evidence": "indexed-occurrence",
        "use": "construct",
        "enclosing": "connect()"
      }
    ],
    "possible": [],
    "components": [],
    "related": []
  }
}
```

`result` is the answer. The rest says where it came from. A [JSON schema](schemas/cli-json.schema.json) describes the wrapper, and the type `CliJsonResult` in `scip-query/runtime` does too.

## Options

| Option                 | What it does                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------- |
| `--json`               | Print JSON, on one line                                                               |
| `--result-only`        | Print only `result`                                                                   |
| `--json-output <path>` | Write it to a file, which only you can read, and print one line that says where it is |

The file appears in one step. A program that reads it at the same time sees the old one or the new one, never half of it.

With `jq`, `--result-only` keeps the paths short:

```bash
scip-query refs RetryPolicy --json --result-only | jq -r '.references[] | "\(.relativePath):\(.line)"'
```

## What to rely on

- **Lines count from one**, as in an editor. The [TypeScript API](API.md) counts from zero.
- **Paths** are relative to the project and use `/` on every system.
- **`symbol`** is the full name of a declaration in the SCIP format. It stays the same until somebody renames or moves the declaration. It is `null` for code that has no name of its own, such as the code at the top level of a file or a handler written into `router.post('/pay', …)`. `name` and `shortName` are for people.
- **It is the whole answer.** The text of a command stops after the most important rows unless you add `--full`, and JSON does not. The exception is `trace`, which could go through half a project: it takes the same steps as in the text, and with `--full` up to 2,000 each way instead of 40. Where steps are left out, `omitted` says how many, and `why` whether they stand `elsewhere` in the tree, belong to a helper that everybody uses (`shared`), are behind a file of which only the path stands there (`path`), or found no more `room`.
- Standard output holds the JSON and nothing else. Notes and errors go to standard error.

`schemaVersion` goes up when a field of the wrapper changes its meaning or goes away. New fields can appear at any time, so ignore what you do not know.

## Exit codes

| Code | When                                                                                                                                                                               |
| ---: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  `0` | The command answered. No uses or no findings is an answer too                                                                                                                      |
|  `1` | It could not: the symbol or file does not exist, the configuration is wrong. Also when a check fails: `architecture`, `doctor`, `health --check`, `review --check`, `dead --patch` |

When a symbol does not exist, `result` still says so, with `"matched": false` and `suggestions` with names that are close.

## The results

| Command             | `result`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `map`               | `{ kind, of, basis, files, leftOut, parts, offers, dependsOn, usedBy, starts }` for the project or a folder. A part is `{ name, files, offers, dependsOn, usedBy }`, and `starts` has the files that something else than an import loads: `[{ file, behind, reason }]`                                                                                                                                                                                                                                                                                                                                 |
| `map <file>`        | `{ kind, file, lines, declarations, imports, importedBy, history }`. `imports` and `importedBy` have `{ file, relation }`, where `relation` is `import`, `path` for a file that a string names, as for a worker, `symbol-use` when a third file passes on what is used, or `component` for a [Vue, Svelte or Astro file](HOW_IT_WORKS.md#vue-svelte-and-astro), found in its text. A declaration is `{ symbol, shortName, startLine, endLine, signature, usedBy, children }`. `history` counts recent commits and names the files that changed together with it (`partners`)                           |
| `trace`             | `{ matched, resolved, trace }`. `trace` is `{ symbol, name, file, startLine, endLine, source, decorators, callers, tests, callees, components }`, and each step in it `{ symbol, name, file, line, relationship, site, decorators, next }`. `site` is where the call or use stands. `components` has the lines of [Vue, Svelte and Astro files](HOW_IT_WORKS.md#vue-svelte-and-astro) that use the target or something that leads to it: `[{ name, symbol, uses }]`. [What `relationship` can be](#steps-of-a-trace)                                                                                   |
| `trace <from> <to>` | `{ matched, resolved, trace }`. `trace` is `{ from, to, relation, start, ways, complete, isNear }`: `ways` is a tree like above, from `start` on, and `complete` is false when there are longer ways, or more than there is room for. `isNear` says that only what is near was looked at, because too much leads to one of the two: a way farther away may be missing for `common` and `none`, and one from the first to the second for `led`. `relation` is `leads`, `led` when the second leads to the first, `common` when a third leads to both, or `none`                                         |
| `refs`              | `{ matched, resolved, references, unnamed, possible, components, related }`. `unnamed` has the lines that take it with its file and do not name it, such as `lazy(() => import('./page'))`: `[{ relativePath, line, code }]`. `possible` has the lines that call a method of that name on a value of unknown type: `[{ relativePath, line }]`. `components` has the lines of [Vue, Svelte and Astro files](HOW_IT_WORKS.md#vue-svelte-and-astro) that use it, found in their text. `related` has the same member in base (`above`) and derived (`below`) types, with the number of lines that use each |
| `code`              | `{ sources: [{ asked, symbol, name, file, startLine, endLine, source }], missing }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `review`            | `{ base, files, otherFiles, functions, findings, blocking, suppressions, affected }`. `affected` has the unchanged files that use what the change touched                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `health`            | `{ files, functions, leftOut, unbuiltImports, startWith, findings, blocking, suppressions, hiddenCouplings, commits }`. `unbuiltImports` counts imports of files that are not there and that git ignores. `startWith` has the files to begin with. The finding of a circle has `files`, all of them, and `wayOut`, [what ends it](FINDINGS.md#the-way-out-of-a-circle): `{ detours, loops, layers }`. `detours` are imports to point at the files in `to`, `loops` uses to give up, and `layers` the files in their order with what each `takes`                                                       |
| `similar`           | Without a target `[{ first, copies }]`, for a file or function `[{ name, file, startLine, endLine, copies, sameCalls }]`, for two functions `{ functions, alike, bothCall, lines }`                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `dead`              | `{ files, declarations, unread, mentionedFiles, testOnlyFiles, testOnlyDeclarations, openPackages, unknownLoads, totals }`. `unread` has values nobody reads although making them runs something, `mentionedFiles` files that only a setting or a comment names, or a place that may load all in their folder. `totals` has a `count` and `loc` for each list, and for `published`: what published packages offer and nothing here uses. With `--exports` also `needlessExports`, with `--patch` also `verification` and `patch`                                                                       |
| `architecture`      | `{ configured, boundaries, edges, coverage, policyCoverage }` and one list for each rule, empty when it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `doctor`            | `{ projectRoot, ok, problems, readiness, freshness, index }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### Steps of a trace

| `relationship`  | Between two steps                                                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `call`          | One calls the other                                                                                                                                             |
| `possible-call` | It calls a member of an interface or a base class, or a property, so something else may run. `through` names that                                               |
| `base`          | The other is a member of an interface or a base class that this one stands for                                                                                  |
| `use`           | One hands the other on, or reads its value                                                                                                                      |
| `part`          | One stands in the other                                                                                                                                         |
| `load`          | One has a file run, with `import './setup'`, `import('./page')` or `new Worker('./pool.ts')`, and may take its default export. The `name` of a file is its path |
| `path`          | Only the path of the file stands there, as in the configuration of a build, or a link leads to that page                                                        |
| `text`          | One asks for the other by its path or name: [a request, an event or a job](HOW_IT_WORKS.md#requests-links-events-and-jobs)                                      |
| `decorates`     | One is a decorator of the other. That runs once with the class                                                                                                  |
