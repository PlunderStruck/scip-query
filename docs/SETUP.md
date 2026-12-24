# Set up, repair and remove

Queries need no setup. The first one builds the index, every later one updates it, and nothing runs in the background. Setting up is about the agents: it tells them that the tool exists and when to use it.

```bash
scip-query setup
```

asks what you want and does it. `--yes` takes the usual choices without asking, and `--no-skills` leaves your home folder alone. Each step is also a command of its own.

## The skill

`scip-query install-skills` links one [skill](../skills/scip-query/SKILL.md) into the folders of Claude Code (`~/.claude/skills`), Codex (`~/.codex/skills`) and other agents (`~/.agents/skills`), where those exist. It says which command answers which question, how to read an answer, and how to use them to understand code and to change it. An update of the package updates it, because it is a link.

The command leaves alone any skill of the same name that it did not make, and removes links to skills that this package no longer has.

## Instructions and hook

`scip-query setup-agent` writes a short block about the tool into the project's `AGENTS.md`, and a line into `CLAUDE.md` that points to it. It keeps everything else in those files.

If the project declares [architecture rules](CONFIGURATION.md#architecture) and keeps them already, it also adds a hook for Claude Code and Codex. When an agent finishes, the hook checks the rules, and the agent hears about one it broke. The hook goes into `.claude/settings.local.json` and `.codex/hooks.json`, and `setup-agent` keeps both out of git. If git tracks one of them, it leaves that one alone.

## When something is wrong

`scip-query status` says whether the index is up to date, which languages it covers and what it leaves out. `scip-query doctor` checks the configuration, the indexers and the index, and names the fix for each problem. `scip-query config-validate` checks `.scipquery.json` and the recorded suppressions.

| What you see                            | What to do                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| A file is not in the index              | git may ignore it, or no file of its language was detected. `status` says what is left out             |
| An import counts as broken but works    | Check `paths` and `baseUrl` in the tsconfig nearest to the file, and whether packages are installed    |
| A language other than these two missing | `doctor` names its indexer, and `scip-query reindex --install-missing` installs it                     |
| "Another process is updating the index" | It waits by itself. A process that was killed does not leave a lock behind                             |
| An answer contradicts the code          | `scip-query reindex --force`, then ask again. If it still does, it is a bug: report it with an example |

## Remove it

```bash
scip-query uninstall --dry-run
```

`--project` removes what it wrote into `AGENTS.md`, `CLAUDE.md` and the hook files, and `--global` the skill. Anything that somebody else wrote stays. The index is in `~/.cache/scip-query`, and you can delete it whenever you like.
