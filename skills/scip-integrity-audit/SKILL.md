---
name: scip-integrity-audit
description: Check whether a feature really does what it promises - find code nothing reaches, checks that always pass, fallbacks that hide a failure, half-finished replacements and tests that prove nothing.
---

# Integrity audit

The question is "is this real?" Does the code that runs produce the result that its users rely on? A function with the right name, a class nobody constructs and a passing test of a mock can all look like a finished feature. `$scip-query` has the full table of commands.

Report what the code does. Do not guess at anybody's intentions.

## 1. State the promise

Write down which input should give which result, refusal or stored effect, and where that is promised: the task, the documentation, the interface, the callers. When the promise is unclear, say so. Do not invent a stronger one and report its absence.

## 2. Find what really runs

Start at the real entry, a command, a route or a worker, and follow it to the effect.

- `scip-query call-graph <symbol>` shows whether anything calls it, and from where.
- `scip-query refs <symbol>` shows every use. A use that is only an import, a re-export or a test does not make it live.
- `scip-query dead --exports <folder>` lists code nothing uses, code only tests use, and exports only their own file uses.
- `scip-query similar <symbol>` finds the other versions of the same logic. Find out which one runs.
- `scip-query review --base <commit>` lists functions a change left unfinished, and replacements that part of the callers never moved to.

## 3. Try it

Run the real entry. Decide the expected result before you look at the output.

| Suspicion                              | How to test it                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A check that never fails               | Give it something valid and something clearly invalid. Both must come out right.                            |
| It works only because of a fallback    | Make the primary way fail, then make sure it does not. Find out which one ran, and whether anybody is told. |
| A parser that knows only simple input  | Use real input: several lines, comments, strings that look like code, nesting, renamed imports.             |
| A replacement beside the old code      | Find an input where the two differ, and see which answer the user gets.                                     |
| A status or count that claims too much | Work out the right number another way. Include something missing, something broken and a partial result.    |
| Tests that share the mistake           | Break the code on purpose. A test that still passes tests nothing.                                          |

Take a replacement of a regular expression by a parser. The promise is that code inside comments and strings no longer counts. So put some there and run the command its users run. The parser may be installed, tested and never called, or call the old expression inside.

A regular expression is fine for text with a simple form. The defect is a promise that the method cannot keep.

## 4. Judge

Before you call something a defect, look for the best reason it could be right: another contract, a check that happens elsewhere, a version kept for old users, a weaker promise that is written down.

For each promise, record:

- what was promised, and where
- what runs, with file and line
- the input you tried, what you expected and what came out
- the verdict, and what you did not test

One good example does not prove a feature, and an empty list from a command does not prove a codebase.

When you are to fix it, plan with `$scip-plan`. Add a test that fails before the fix, repair the code that really runs, move its users and delete what it replaces.
