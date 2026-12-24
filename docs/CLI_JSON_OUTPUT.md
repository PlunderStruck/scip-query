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
        "evidence": "indexed-occurrence",
        "use": "call",
        "enclosing": "connect()"
      }
    ],
    "possible": []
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
- **`symbol`** is the full name of a declaration in the SCIP format. It stays the same until somebody renames or moves the declaration. `shortName` is for people.
- **It is the whole answer.** The text of a command stops after the most important rows unless you add `--full`, and JSON does not. Where a query itself has a limit, a field says how much it left out: `coverage` in `affected`, `omitted` in `co-change`.
- Standard output holds the JSON and nothing else. Notes and errors go to standard error.

`schemaVersion` goes up when a field of the wrapper changes its meaning or goes away. New fields can appear at any time, so ignore what you do not know.

## Exit codes

| Code | When                                                                                                                                                                                                  |
| ---: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  `0` | The command answered. No uses or no findings is an answer too                                                                                                                                         |
|  `1` | It could not: the symbol or file does not exist, the configuration is wrong. Also when a check fails: `architecture`, `doctor`, `config-validate`, `health --check`, `review --check`, `dead --patch` |

When a symbol does not exist, `result` still says so, with `"matched": false` and `suggestions` with names that are close.

## The results

| Command           | `result`                                                                                                                                                                                                                                                                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context`         | `{ matched, context }`. `context.kind` is `symbol`, `file` or `module`                                                                                                                                                                                                                                                                                   |
| `refs`            | `{ matched, resolved, references, possible, related }`. `possible` has the lines that call a method of that name on a value of unknown type: `[{ relativePath, line }]`. `related` has the same member in base (`above`) and derived (`below`) types, with the number of lines that use each                                                             |
| `code`            | `{ requested, matched, ambiguous, missing, entries, literalValues }`                                                                                                                                                                                                                                                                                     |
| `outline`         | A tree: `[{ symbol, shortName, startLine, endLine, signature, children }]`                                                                                                                                                                                                                                                                               |
| `call-graph`      | `{ matched, resolved, callGraph: { callers, callees } }`. `site` in each of them is where the call is, and `file` where the other function is declared                                                                                                                                                                                                   |
| `affected`        | `{ matched, resolved, affected: [{ symbol, shortName, file, depth }], coverage }`                                                                                                                                                                                                                                                                        |
| `deps`, `rdeps`   | `[{ relativePath, relation }]`                                                                                                                                                                                                                                                                                                                           |
| `system`          | `{ of, basis, files, parts: [{ name, files, dependsOn, usedBy }] }`                                                                                                                                                                                                                                                                                      |
| `cycles`          | `[{ kind, files, steps }]`, the largest first. Circles with tests only with `--include-tests`                                                                                                                                                                                                                                                            |
| `co-change`       | `{ file, commits, pairs, omitted }`                                                                                                                                                                                                                                                                                                                      |
| `diff-impact`     | `{ changedFiles, unindexedChangedFiles, changedSymbols, affectedConsumers, outsideSymbols, summary }`                                                                                                                                                                                                                                                    |
| `health`          | `{ files, functions, leftOut, findings, blocking, suppressions }`                                                                                                                                                                                                                                                                                        |
| `review`          | `{ base, files, otherFiles, findings, blocking, suppressions, importers, functions }`                                                                                                                                                                                                                                                                    |
| `similar`         | Without a target `[{ first, copies }]`, for a file or function `[{ name, file, startLine, endLine, copies, sameCalls }]`, for two functions `{ functions, alike, bothCall, lines }`                                                                                                                                                                      |
| `dead`            | `{ files, declarations, unread, mentionedFiles, testOnlyFiles, testOnlyDeclarations, openPackages, unknownLoads, totals }`. `unread` has values nobody reads although making them runs something, `mentionedFiles` files that only a setting or a comment names. With `--exports` also `needlessExports`, with `--patch` also `verification` and `patch` |
| `architecture`    | `{ configured, boundaries, edges, coverage, policyCoverage }` and one list for each rule, empty when it holds                                                                                                                                                                                                                                            |
| `status`          | `{ projectRoot, dbPath, freshness, stats, leftOut }`                                                                                                                                                                                                                                                                                                     |
| `doctor`          | `{ projectRoot, ok, configDiagnostics, readiness, freshness }`                                                                                                                                                                                                                                                                                           |
| `config-validate` | `{ diagnostics }`                                                                                                                                                                                                                                                                                                                                        |
