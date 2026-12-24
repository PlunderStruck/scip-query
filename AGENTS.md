<!-- scip-query:agent-setup:begin -->
## scip-query

`scip-query` knows how the TypeScript and JavaScript here fits together: it resolves names and types as the compiler does. Every command brings the index up to date first, so just ask. Use your usual tools to read files and to search for text.

- Before you change something, `scip-query context <target>` shows a symbol, file or folder with everything that uses it and what it uses.
- `scip-query refs <symbol>` lists every use, `affected <symbol>` the users of the users too, `call-graph <symbol>` the calls in and out. `deps <file>` and `rdeps <file>` do it for whole files.
- An answer needs no text search to confirm it: what it lists was resolved, and lines it is not sure of stand apart. For a member of a class or interface, `refs` also names the other types that declare it, which a rename has to change too.
- To find your way, use `scip-query system [folder]` for the parts and their dependencies, and `outline <file>` for one file.
- Before you write a helper, look for one that exists. After you wrote it, `scip-query similar <file>` shows whether it repeats something.
- After a change, run `scip-query review` for what it did to complexity, repeated code and imports, and `scip-query diff-impact` for the files that use what you changed. Add `--base <commit>` for changes that are already committed. Run `scip-query architecture` when files depend on each other in a new way.
- To clean up, start with `scip-query health` and `dead`. `scip-query dead --patch | git apply` takes out what nothing uses and what only that needed, once the compiler finds nothing missing. What something outside the code names, such as a setting or a comment, stands apart with the place.
- Name a symbol as `name`, `Class.method`, `src/file.ts/name` or `src/file.ts:42`. When a name fits several, the answer says which one it took and what the others are.
- `--json` prints any result for a program, and `scip-query <command> --help` explains a command.
- Fix a finding or accept it with `scip-query suppress` and the reason, and commit the record it writes. Do not raise limits or widen architecture rules to silence one.
<!-- scip-query:agent-setup:end -->

## Git workflow

- Work directly on `main` unless the user explicitly asks for a separate branch.
