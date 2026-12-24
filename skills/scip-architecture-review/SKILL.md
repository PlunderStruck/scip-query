---
name: scip-architecture-review
description: Judge the structure of a codebase or a change by the mistakes it invites - rules decided in two places, callers that must know too much, dependencies in the wrong direction - and propose what to change.
---

# Architecture review

Good structure lets somebody change one behavior correctly without having to discover and edit several other places. That is the measure here. File size, folder names and a clean report are not. `$scip-query` has the full table of commands.

## Look around

1. `scip-query system` shows the parts of the project and what depends on what. `scip-query system <folder>` goes into one.
2. `scip-query architecture` checks the rules the project wrote down in `.scipquery.json`. Without rules, it has nothing to check.
3. `scip-query cycles` shows files that import each other in a circle.
4. `scip-query co-change` shows files that commits keep changing together although no import connects them. Each pair is a rule that lives in two places, or a coincidence. Read the commits to tell.
5. `scip-query health` and `scip-query similar` show complex functions and repeated code.

These find places to look at. None of them says that a design is good or bad.

## Look for these

| Problem                               | What shows it                                                                 | What would make it right                                  |
| ------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------- |
| Two owners of one rule                | Two live paths decide the same thing on their own, and a fix reached only one | They answer to different contracts, versions or platforms |
| Callers do the work                   | Several callers repeat the same preparation, order of calls or cleanup        | The caller owns the larger operation                      |
| An interface that leaks               | Callers must know a format, an order or a setting that belongs inside         | They need that control                                    |
| Unrelated things in one place         | Parts with their own state, users and reasons to change                       | They share a lifetime or a rule                           |
| Dependencies that point the wrong way | A rule of the business imports how it is delivered; a circle prevents a split | One part coordinates the others on purpose                |
| Machinery nobody needs                | A wrapper, registry or copy that must be updated along with what it wraps     | It keeps out something that really changes on its own     |

A module is deep when callers get a lot of behavior for little they have to know. Look at what the callers must know, not at how many functions there are.

## Make the case

Read the implementation and its users: `scip-query context <target>` gives both. Then complete this sentence:

> When an agent changes X, it must also discover or change Y because Z. This proposal removes that obligation by …

If you cannot complete it, you have a preference and not a problem.

Then argue against yourself. Look for the strongest reason the present design is right, and read the code that would show it. Similar code is not the same rule. Keeping the design is a valid result.

## Propose

For each problem: the code and its users, the mistake it invites, what speaks against the change, the new owner and what callers will see, what stays the same, what gets deleted, and the test that would notice a wrong move. Prefer the change that removes the most. Compare alternatives when they would treat callers or state differently.

Two symptoms of one scattered rule are one problem. When the same bug keeps coming back, name the rule that keeps being broken and look for other places that break it.

Plan larger changes with `$scip-plan`. After a change, `scip-query review`, `scip-query diff-impact` and `scip-query architecture` show what it did.

## Rules in `.scipquery.json`

Boundaries give folders a name, and `allowedDependencies` says which may use which. Write down the reason for a direction where people will read it. Do not copy today's imports into the rules, and do not widen a rule to silence a violation. When a rule no longer serves the project, say so and change it on purpose.

## Report

Findings with evidence, and what you could not settle. No grade.
