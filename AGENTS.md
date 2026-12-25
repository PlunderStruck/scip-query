<!-- scip-query:agent-setup:begin -->
## scip-query

`scip-query` knows how the TypeScript and JavaScript here fits together: it resolves names and types as the compiler does. It answers in one call what takes many searches and opened files. Every command brings the index up to date first, so just ask. Use your usual tools to read files and to search for text.

To find your way:

- `scip-query map` shows the parts of the project, how they depend on each other and where it starts. `map <folder>` does the same inside a folder, and `map <file>` shows what a file declares, who uses that and what the file needs.
- `scip-query trace <target>` shows what leads to some code and what it sets off, step by step across files, also from a request to its route and from an event or a job to its handler. `trace <from> <to>` shows the way from one to the other. A route or a job goes by its text: `trace 'POST /api/pay'`.
- `scip-query refs <symbol>` lists every line that uses it, with the code. For a member of a class or interface it also names the other types that declare it, which a rename has to change too.
- `scip-query code <target>` prints one declaration instead of the whole file.

When you change something:

- Before, `trace` or `refs` it to see who depends on it. Before you write a helper, look for one that exists.
- After, `scip-query review` says what the change did to complexity, repeated code and imports, and which other files use what you changed. Add `--base <commit>` for committed changes. `similar <file>` shows whether it repeats something, and `architecture` whether files may depend on each other in this new way.

To clean up:

- `scip-query health` says where the code is a mess and what to fix first. `health <folder>` keeps to a folder. `health --only dependency-cycle --full` has every step that ends a circle of imports: which declarations to move where, by name and lines.
- `scip-query dead` lists what nothing uses, and `scip-query dead --patch | git apply` takes it out once the compiler finds nothing missing.
- Fix a finding or accept it with `scip-query suppress` and the reason, and commit the record it writes. Do not raise limits or widen architecture rules to silence one.

What an answer lists was resolved, so it needs no text search to confirm it. A `?` marks what may run through an interface or a base class. Name a symbol as `name`, `Class.method`, `src/file.ts/name` or `src/file.ts:42`. `--json` prints any result for a program, and `scip-query <command> --help` explains a command.
<!-- scip-query:agent-setup:end -->

## Git workflow

- Work directly on `main` unless the user explicitly asks for a separate branch.
