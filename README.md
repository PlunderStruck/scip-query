<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/PlunderStruck/scip-query/main/docs/assets/scip-query-logo-dark.svg">
    <img src="https://raw.githubusercontent.com/PlunderStruck/scip-query/main/docs/assets/scip-query-logo.svg" alt="scip-query" width="360">
  </picture>
</h1>

<p align="center">
  <strong>Tells AI agents how your TypeScript and JavaScript fits together.</strong><br>
  Who uses this, what breaks if I change it, does it exist already, can it go?
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/scip-query"><img alt="npm version" src="https://img.shields.io/npm/v/scip-query.svg"></a>
  <a href="package.json"><img alt="Node version" src="https://img.shields.io/node/v/scip-query.svg"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/npm/l/scip-query.svg"></a>
</p>

An agent that searches for `parse(` finds every `parse` in the project, and none of the places that call it by another name. `scip-query` resolves names and types as the TypeScript compiler does. One command gives the agent the code, everyone who uses it, and what it uses itself:

```console
$ scip-query context queueJob

queueJob()  packages/runtime-core/src/scheduler.ts:115-133
115  export function queueJob(job: SchedulerJob): void {
116    if (!(job.flags! & SchedulerJobFlags.QUEUED)) {
117      const jobId = getId(job)
     …

Used by 6 in 6 files
  packages/runtime-core/src/
    apiWatch.ts:236 doWatch()  queueJob(job)
    componentPublicInstance.ts:421 publicPropertiesMap  queueJob(i.update)
    hmr.ts:177 reload()  queueJob(update)
    renderer.ts:1654 baseCreateRenderer()  effect.scheduler = () => queueJob(job)
  packages/runtime-core/src/components/BaseTransition.ts:240 BaseTransitionImpl  queueJob(job)
  packages/runtime-core/__tests__/scheduler.spec.ts:41  queueJob(job1)

Calls, first at line
  packages/runtime-core/src/scheduler.ts  getId 117, findInsertionIndex() 126, queueFlush() 131

Used through those by 110 more symbols in 34 files (scip-query affected queueJob)
  packages/runtime-core/src/: apiWatch.ts, component.ts, componentPublicInstance.ts, hmr.ts, …
```

That took 75 ms in the repository of Vue.

## Install

You need Node.js 22 or newer.

```bash
npm install -g scip-query
cd your-project
scip-query setup
```

`setup` builds the index, installs [skills](docs/SKILLS.md) for Claude Code, Codex and other agents, and writes a short note into `AGENTS.md` that says when to use which command. From then on the agent knows what to do. `scip-query uninstall` takes it all out again.

There is nothing to configure and nothing to keep running. Every command first brings the index up to date with the files as they are.

## What it answers

| Question                                             | Command                                        |
| ---------------------------------------------------- | ---------------------------------------------- |
| What do I need to know before I change this?         | `scip-query context chargeCard`                |
| Who uses it, and how?                                | `scip-query refs chargeCard`                   |
| Who notices in the end, through any number of steps? | `scip-query affected chargeCard`               |
| What parts does this project have?                   | `scip-query system`                            |
| What is in this file?                                | `scip-query outline src/pay.ts`                |
| Does a function like this exist already?             | `scip-query similar src/pay.ts`                |
| What did my change make worse?                       | `scip-query review`                            |
| Which files does my change reach?                    | `scip-query diff-impact`                       |
| What does nobody use?                                | `scip-query dead`                              |
| Remove it, with everything only it needed            | `scip-query cleanup-plan --patch \| git apply` |
| Does the code keep our dependency rules?             | `scip-query architecture`                      |

There are [28 commands](docs/COMMAND_REFERENCE.md). [What to ask when](docs/AGENT_GUIDE.md) goes through them by situation. All of them print short text for agents and people, and [JSON](docs/CLI_JSON_OUTPUT.md) for programs.

## Fast enough to use on every edit

| Project                                         |  Files |     Lines | Whole index | `context` | `refs` after an edit |
| ----------------------------------------------- | -----: | --------: | ----------: | --------: | -------------------: |
| [Express](https://github.com/expressjs/express) |    142 |    22,046 |      0.12 s |    0.06 s |               0.11 s |
| [Vue](https://github.com/vuejs/core)            |    534 |   178,987 |      0.55 s |    0.08 s |               0.16 s |
| [VS Code](https://github.com/microsoft/vscode)  | 16,343 | 5,953,179 |       6.2 s |    0.26 s |                0.4 s |

These are times for the whole command, on 16 threads of a Linux server. The commands that look at every function of a project take longer in VS Code: `health` 0.7 s, `dead` 2.0 s, `review` 2.2 s, `cleanup-plan` 4.3 s.

## Short enough to read

An agent pays for every word it reads. So the answers name a folder once and the files below it, put the most important rows first, and stop before they get long. What they leave out, they count, and `--full` prints it. No answer is longer than about 2,500 tokens, in a project of any size, unless you ask for source or for more.

Searching Vue for the word `track` gives 117 lines and 3,000 tokens. `scip-query refs Dep.track` gives the 7 lines that use that method, in 60 tokens.

## Accurate enough to act on

Compared with the TypeScript compiler, name by name, more than 99.8% of the names in Vue and VS Code lead to the same declaration. [How it works](docs/HOW_IT_WORKS.md#how-accurate-it-is) has the numbers and says which names are missing.

The tests write random programs, projects and edits, and compare the answers with the compiler, with the content of a new index, and with plain searches. [Property tests](docs/PROPERTY_TESTING.md) says how.

What it cannot see is what only happens at run time: a method called by a computed name, or a file that a framework loads by its name. The tool knows the conventions of common frameworks, and [`entryRoots`](docs/CONFIGURATION.md#code-that-something-outside-uses) declares the rest.

## Languages

TypeScript and JavaScript, with JSX, are what it is made for. A native engine in the package indexes them.

For Java, Scala, Kotlin, Rust, Python, Go, Ruby, C, C++, C#, Visual Basic, Dart, PHP and Clojure it uses [other indexers](docs/HOW_IT_WORKS.md#other-languages) and answers the same questions about uses and dependencies. These are slower, and most need to be installed first. `health`, `review` and `similar` do not cover them.

It runs on Linux, macOS and Windows, on x64 and ARM.

## Your code stays here

`scip-query` runs on your machine and sends nothing about you or your code. [Security](docs/SECURITY_MODEL.md) lists what it reads, writes and runs.

## More

- [Documentation](docs/README.md)
- [Changelog](CHANGELOG.md)
- [Development](docs/DEVELOPMENT.md)

[Apache 2.0](LICENSE)
