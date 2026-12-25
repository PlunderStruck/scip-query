<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/PlunderStruck/scip-query/main/docs/assets/scip-query-logo-dark.svg">
    <img src="https://raw.githubusercontent.com/PlunderStruck/scip-query/main/docs/assets/scip-query-logo.svg" alt="scip-query" width="360">
  </picture>
</h1>

<p align="center">
  <strong>Shows AI agents how your TypeScript and JavaScript fits together, and where it is a mess.</strong><br>
  What is here, what sets this off, what breaks if I change it, what can go?
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/scip-query"><img alt="npm version" src="https://img.shields.io/npm/v/scip-query.svg"></a>
  <a href="package.json"><img alt="Node version" src="https://img.shields.io/node/v/scip-query.svg"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/npm/l/scip-query.svg"></a>
</p>

A text search gives an agent names. How they are connected it has to find out by opening one file after another. `scip-query` resolves names and types as the TypeScript compiler does, and prints the connections, from one end of a system to the other:

```console
$ scip-query trace queueJob

queueJob()  packages/runtime-core/src/scheduler.ts:115-133
115  export function queueJob(job: SchedulerJob): void {
     …

What leads to it, besides 90 uses in tests
  doWatch()  packages/runtime-core/src/apiWatch.ts:149
    watchEffect()  :59
    watchSyncEffect()  :79
      useModel()  packages/runtime-core/src/helpers/useModel.ts:9
    watch()  :95
      createWatcher()  packages/runtime-core/src/componentOptions.ts:849
     …

What it sets off, in the order of the code
  findInsertionIndex()  :89
  queueFlush()  :135
    flushJobs() (passed on)  :294
      checkRecursiveUpdates()  :350
      callWithErrorHandling()  packages/runtime-core/src/errorHandling.ts:70
      flushPostFlushCbs()  :207
     …
```

That took 0.2 seconds in the repository of Vue, and no file had to be opened.

It goes on where the code says no more than a text: from `fetch('/api/pay')` to the route that answers it, also when that is a file of Next.js or Expo Router, from a link to its page, and from an event or a job [to what waits for it](docs/HOW_IT_WORKS.md#requests-links-events-and-jobs).

## Install

You need Node.js 22 or newer.

```bash
npm install -g scip-query
cd your-project
scip-query setup
```

`setup` builds the index and links a [skill](skills/scip-query/SKILL.md) for Claude Code, Codex and other agents, which tells them when to use which command. Your `AGENTS.md` stays as it is. `scip-query uninstall --global` takes the skill out again.

There is nothing to configure and nothing to keep running. Every command first brings the index up to date with the files as they are.

## What it answers

| To find your way                                                | Command                             |
| --------------------------------------------------------------- | ----------------------------------- |
| What parts does this have, how are they connected?              | `scip-query map`                    |
| What does this file declare, and who uses that?                 | `scip-query map src/pay.ts`         |
| What leads to this code, and what does it set off?              | `scip-query trace chargeCard`       |
| How does this route get to that function?                       | `scip-query trace '/pay' sendMoney` |
| Which lines use it?                                             | `scip-query refs chargeCard`        |
| What did my change make worse, and which files could it affect? | `scip-query review`                 |

| To untangle it                                                            | Command                                     |
| ------------------------------------------------------------------------- | ------------------------------------------- |
| Where is the mess, and what do I fix first?                               | `scip-query health`                         |
| What do I move where, so that files stop importing each other in circles? | `scip-query health --only dependency-cycle` |
| What is written twice?                                                    | `scip-query similar`                        |
| What does nobody use?                                                     | `scip-query dead`                           |
| Remove it, with everything only it needed                                 | `scip-query dead --patch \| git apply`      |
| Does the code keep our dependency rules?                                  | `scip-query architecture`                   |

There are [13 commands](docs/COMMAND_REFERENCE.md). [What to ask when](docs/AGENT_GUIDE.md) goes through them by situation. All of them print short text for agents and people, and [JSON](docs/CLI_JSON_OUTPUT.md) for programs.

## Fast enough to use on every edit

| Project                                         |  Files |     Lines | Whole index |  `map` | `trace` | `refs` after an edit |
| ----------------------------------------------- | -----: | --------: | ----------: | -----: | ------: | -------------------: |
| [Express](https://github.com/expressjs/express) |    142 |    22,046 |      0.13 s | 0.06 s |  0.06 s |               0.13 s |
| [Vue](https://github.com/vuejs/core)            |    534 |   178,987 |       0.3 s | 0.10 s |  0.14 s |               0.15 s |
| [VS Code](https://github.com/microsoft/vscode)  | 16,343 | 5,953,179 |       5.9 s |  1.1 s |   0.7 s |                0.4 s |

These are times for the whole command, on 16 threads of a Linux server. In VS Code, `trace` takes 0.7 seconds for a typical function, and up to 4 where a large part of the project leads to it. The commands that look at the whole project take longer there: `review` 1.0 s, `health` 1.4 s, `similar` 2.0 s, `dead` 6.7 s.

## Short enough to read

An agent pays for every word it reads. So the answers name a folder once and the files below it, put the most important rows first, and stop before they get long. What they leave out, they count, and `--full` prints it. No answer is longer than about 3,000 tokens, in a project of any size, unless you ask for source or for more.

Searching Vue for the word `track` gives 117 lines and 3,000 tokens. `scip-query refs Dep.track` gives the 7 lines that use that method, each with its code and the function around it, in 130 tokens.

## Accurate enough to act on

Compared with the TypeScript compiler, name by name, more than 99.8% of the names in Vue and VS Code lead to the same declaration. [How it works](docs/HOW_IT_WORKS.md#how-accurate-it-is) has the numbers and says which names are missing.

The tests write random programs, projects and edits, and compare the answers with the compiler, with the content of a new index, and with plain searches. [Property tests](docs/PROPERTY_TESTING.md) says how.

What it cannot see is what only happens at run time, such as a method called by a computed name, and what a framework loads by a rule of its own. The tool knows the conventions of common frameworks, and [`entryRoots`](docs/CONFIGURATION.md#code-that-something-outside-uses) declares the rest.

## Languages

TypeScript and JavaScript, with JSX, are what it is made for. A native engine in the package indexes them. In Vue, Svelte and Astro files it [finds what uses your TypeScript](docs/HOW_IT_WORKS.md#vue-svelte-and-astro), but does not read their own code.

For Java, Scala, Kotlin, Rust, Python, Go, Ruby, C, C++, C#, Visual Basic, Dart, PHP and Clojure it uses [other indexers](docs/HOW_IT_WORKS.md#other-languages) and answers the same questions about uses and dependencies. These are slower, and most need to be installed first. `health`, `review` and `similar` do not cover them.

It runs on Linux, macOS and Windows, on x64 and ARM.

## Your code stays here

`scip-query` runs on your machine and sends nothing about you or your code. [Security](docs/SECURITY_MODEL.md) lists what it reads, writes and runs.

## More

- [Documentation](docs/README.md)
- [Changelog](CHANGELOG.md)
- [Development](docs/DEVELOPMENT.md)

[Apache 2.0](LICENSE)
