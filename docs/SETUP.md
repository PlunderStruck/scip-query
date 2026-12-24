# Set up, repair and remove

Queries need no setup. The first one builds the index, every later one updates it, and nothing runs in the background. Setting up is about the agents: it tells them that the tool exists and when to use it.

## For one project

```bash
scip-query setup
```

This builds the index and writes a short block into the project's `AGENTS.md`, and a line into `CLAUDE.md` that points to it. It keeps everything else in those files. Run it again after an update of `scip-query`, and it replaces the block with the current one.

In a terminal it first asks which of its steps you want. `--yes` takes the recommended ones without asking.

If the project declares [architecture rules](CONFIGURATION.md#architecture) and keeps them already, it also adds a hook for Claude Code and Codex. When an agent finishes, the hook checks the rules, and the agent hears about one it broke. The hook goes into `.claude/settings.local.json` and `.codex/hooks.json`, and `setup` keeps both out of git. If git tracks one of them, it leaves that one alone.

## For all your projects

```bash
scip-query setup --global
```

This links one [skill](../skills/scip-query/SKILL.md) into the folders of Claude Code (`~/.claude/skills`), Codex (`~/.codex/skills`) and other agents (`~/.agents/skills`), where those exist. It says the same as the block in `AGENTS.md` and more, and is there for projects that have no such block. An agent that already has the block does not need to read it. An update of the package updates the skill, because it is a link.

The command leaves alone any skill of the same name that it did not make, and removes links to skills that this package no longer has.

## When something is wrong

`scip-query doctor` says whether the index is up to date, which languages it covers and what it leaves out. It checks `.scipquery.json`, the recorded suppressions and the indexers, and names the fix for each problem.

| What you see                            | What to do                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A file is not in the index              | git may ignore it, or no file of its language was detected. `doctor` says what is left out              |
| An import counts as broken but works    | Check `paths` and `baseUrl` in the tsconfig nearest to the file, and whether packages are installed     |
| A language other than these two missing | `doctor` names its indexer and says how to install it                                                   |
| "Another process is updating the index" | It waits by itself. A process that was killed does not leave a lock behind                              |
| An answer contradicts the code          | `scip-query doctor --rebuild`, then ask again. If it still does, it is a bug: report it with an example |

## Remove it

```bash
scip-query uninstall --dry-run
```

`--project` removes what it wrote into `AGENTS.md`, `CLAUDE.md` and the hook files, and `--global` the skill. Anything that somebody else wrote stays. The index is in `~/.cache/scip-query`, and you can delete it whenever you like.
