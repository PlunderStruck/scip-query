---
name: scip-setup
description: Install, check, repair or remove scip-query in a project. Use when a command fails, the index seems wrong, a language is missing, or somebody wants the tool set up or gone.
---

# Set up and repair

Queries need no setup. The first one builds the index, and every later one updates it, usually in well under a second. Nothing runs in the background.

## Set up a project

```bash
scip-query setup --yes
```

This installs the skills for the user, writes a short block about scip-query into the project's `AGENTS.md` and `CLAUDE.md`, builds the index, and says what is missing. Without `--yes` it asks first. `--no-skills` leaves the user's skills alone. `--install-missing` also installs indexers for other languages.

One step at a time: `scip-query install-skills`, `scip-query setup-agent`, `scip-query init` for a `.scipquery.json`, `scip-query reindex`.

TypeScript and JavaScript need nothing else. Other languages need the indexer that `scip-query doctor` names.

## When something is wrong

1. `scip-query status` says whether the index is up to date, when it was updated, which languages it covers and what it leaves out.
2. `scip-query doctor` checks the configuration, the indexers and the index, and names the fix for each problem.
3. `scip-query config-validate` checks `.scipquery.json` and the recorded suppressions.

| What you see                            | What to do                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A file is not in the index              | git may ignore it, or no file of its language was detected. `scip-query status` says what is left out.  |
| An import counts as broken but works    | Check `paths` and `baseUrl` in the tsconfig nearest to the file, and whether packages are installed.    |
| A language is missing                   | `scip-query doctor` names its indexer. `scip-query reindex --install-missing` installs it.              |
| "Another process is updating the index" | It waits by itself. A process that was killed does not leave a lock behind.                             |
| An answer contradicts the code          | `scip-query reindex --force`, then ask again. If it still does, it is a bug: report it with an example. |

An ordinary edit, a branch switch or an install of packages never needs a rebuild by hand.

## Where things are

- The index: `~/.cache/scip-query/projects/<id>/`, or `$XDG_CACHE_HOME/scip-query`. Each folder and each git worktree has its own. A new worktree starts from a copy. Deleting it is safe, and the next command builds a new one.
- `SCIP_QUERY_CACHE_DIR` names another folder for one project, and `dbPath` in `.scipquery.json` another file.
- In the project: `.scipquery.json` and `.scipquery/suppressions/`. Commit both.

## Remove it

```bash
scip-query uninstall --dry-run
```

`--project` removes what it wrote into `AGENTS.md` and `CLAUDE.md`, and `--global` the skills. Anything that somebody else wrote stays.
