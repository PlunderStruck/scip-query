# Skills

`scip-query setup` and `scip-query install-skills` link six skills into the folders of Claude Code (`~/.claude/skills`), Codex (`~/.codex/skills`) and other agents (`~/.agents/skills`), where those exist. They are links, so an update of the package updates them.

| Skill                                                                   | When an agent uses it                                                     |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [scip-query](../skills/scip-query/SKILL.md)                             | To pick the right command, and around any change that reaches other files |
| [scip-explore](../skills/scip-explore/SKILL.md)                         | To find out how something works, from what starts it to its result        |
| [scip-plan](../skills/scip-plan/SKILL.md)                               | To plan a change on top of what exists instead of beside it               |
| [scip-architecture-review](../skills/scip-architecture-review/SKILL.md) | To judge a structure by the mistakes it invites                           |
| [scip-integrity-audit](../skills/scip-integrity-audit/SKILL.md)         | To check that a feature does what it promises                             |
| [scip-setup](../skills/scip-setup/SKILL.md)                             | To install, repair or remove the tool                                     |

`install-skills` leaves alone any skill of the same name that it did not make, and removes links to skills that this package no longer has. `scip-query uninstall --global` removes its links and nothing else.

## Instructions and hook

`scip-query setup-agent` writes a short block about the tool into the project's `AGENTS.md`, and a line into `CLAUDE.md` that points to it. It keeps everything else in those files.

If the project declares [architecture rules](CONFIGURATION.md#architecture) and keeps them already, it also adds a hook for Claude Code and Codex. When an agent finishes, the hook checks the rules, and the agent hears about one it broke. The hook goes into `.claude/settings.local.json` and `.codex/hooks.json`, and `setup-agent` keeps both out of git. If git tracks one of them, it leaves that one alone.

`scip-query uninstall --project` takes all of it out again.
