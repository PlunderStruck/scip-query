# Security

A repository you check out is somebody else's data. `scip-query` reads it and does not run it.

## What it reads

The files of the project, its git history, and the declaration files of installed packages in `node_modules`. If a link in the project leads to a file outside it, commands refuse to show that file.

## What it writes

| What                                                                            | Who writes it                                                                                        |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Its cache folder, `~/.cache/scip-query/projects/<id>/`                          | Every command that needs the index                                                                   |
| `.scipquery.json`                                                               | `setup`, when you choose languages                                                                   |
| `.scipquery/suppressions/*.json`                                                | `suppress`                                                                                           |
| Links to its skill in `~/.claude`, `~/.codex`, `~/.agents`                      | `setup`, `uninstall --global`                                                                        |
| The hook settings of agents, in files that git ignores                          | `setup` in a project with [architecture rules](CONFIGURATION.md#architecture), `uninstall --project` |
| `AGENTS.md` and `CLAUDE.md`, only to take out what an older version wrote there | `uninstall --project`                                                                                |
| A file you name                                                                 | `--json-output`                                                                                      |

Nothing else in the project changes. `dead --patch` does not edit your code: it prints a patch.

Only you can read the cache: folders have mode `0700`, files `0600`. A folder with files that `scip-query` did not make is never used as a cache and never cleared. The index of a project folder that is gone is deleted when another project gets its first index. A configuration file cannot send the index outside the project.

## What it runs

- `git`, to list files and read history.
- Its own engine, from its own package.
- Indexers for [other languages](HOW_IT_WORKS.md#other-languages), if the project contains such a language. It takes them from your `PATH`, or from its own package for Python.
- For `dead --patch` in such a project: `cargo check`, `go build`, `ruff` or `python3`, and `clj-kondo`, on a copy.

Some of these run build tools, and a build tool runs what the project says. `rust-analyzer` and `cargo` run build scripts, and `scip-java` runs Gradle or Maven. Treat them like building the project. In a project of only TypeScript and JavaScript, nothing of the project runs, not even its compiler: `scip-query` brings its own.

Two options allow more, for one command:

- `--trust-project-tools` lets it use indexers from the project itself, such as one in `node_modules/.bin`.
- `--install-missing` lets it install missing indexers, at the fixed versions that it shows first.

## What it sends

Once a day it asks the npm registry for the newest version of `scip-query`. The request says nothing about you or your project. `SCIP_QUERY_UPDATE_CHECK=0` turns it off.

It sends nothing else. There is no telemetry, and no code leaves the machine.

## Hostile input

- Source files that are broken, cut off, or nested a hundred thousand levels deep are indexed as far as they make sense. A [test](PROPERTY_TESTING.md) damages real files at random to check that the engine survives.
- A source file or configuration file larger than 64 MiB is refused with a message, not read in part.
- A regular expression in the configuration can have 4,096 characters.
- Control characters in names, paths and messages are made visible before they reach the terminal. In JSON they are escaped.

## Report a problem

[Open an issue](https://github.com/PlunderStruck/scip-query/issues/new). Say which command, which system, and the smallest example that shows it. Issues are public, so leave out real credentials and private code.
