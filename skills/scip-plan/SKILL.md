---
name: scip-plan
description: Plan a change across several files by tracing how it works today, finding what to reuse, and writing steps another agent can carry out. Skip it for one obvious edit.
---

# Plan

Agents tend to build a second version of something that exists. A plan prevents that by showing the existing path first and saying where the new behavior joins it. `$scip-query` has the full table of commands, and `$scip-explore` how to trace a path.

Save a plan that must outlive this session where the project keeps them, usually `docs/plans/YYYY-MM-DD-<change>.md`.

## 1. Trace what exists

State the outcome that somebody will be able to observe. Then trace how the operation works today, from what starts it to that result: the checks, the shared services, what is stored, what is sent, and what happens when it fails.

- `scip-query context <target>` shows a symbol, file or folder with its users and what it uses.
- `scip-query call-graph <symbol>` and `scip-query affected <symbol>` show who depends on it, directly and through others.
- `scip-query co-change <file>` shows files that past commits had to change together with it, though no import says so. They are easy to forget.

Then find a working feature that does something similar, also under another name. Search for the resource it uses: the table, the service, the registry. Trace it to its real users.

Before you conclude that nothing can be reused, look at the closest candidates and write down where you looked.

## 2. Write down what you found

Every plan has these sections before its steps:

- **Existing flow.** What happens today, in order, with a file and line for each step. Which component owns each rule and each piece of state. What happens on failure.
- **Comparable features and conventions.** The working examples you read, the shared code they go through, and the habits to follow: registration, errors, tests. When you found none, where you looked.
- **Reuse and ownership decisions.** What to call, extend or adapt, and where the new behavior joins the flow. For anything new that stands beside something existing: why extending that does not work. For a replacement: who has to move, and what gets deleted.

"Follow existing patterns" and "reuse the service" say nothing. Name the pattern, the service and the line.

## 3. Write the steps

| Step                | Code                              | Change                | Keep or remove                   | Check                                  |
| ------------------- | --------------------------------- | --------------------- | -------------------------------- | -------------------------------------- |
| One coherent change | The exact symbols and their users | What to edit, and why | Behavior to keep, code to delete | What fails if this is missing or wrong |

- Order the steps so that the project works after each one.
- Settle open questions instead of hiding them in "wire it up" or "add tests". When one stays open, say what it blocks.
- Check through a real user of the feature. A test of a new helper alone does not show that anything calls it. One check should fail if the new code goes around the shared path.

A plan does not need approval unless somebody asked for that. Go on with the work.

## 4. Carry it out

When the code turns out to be different from the plan, change the plan first.

After each larger step, run the tests, then `scip-query review` and `scip-query diff-impact`. Run `scip-query architecture` when files depend on each other in a new way, and `scip-query similar <file>` on new files.

At the end, trace the new path once more from start to result. Check that the real entry reaches it, that everybody who had to move has moved (`scip-query refs <old symbol>` lists nothing), and that the old code is gone. Report what works, how you checked it and what is left.
