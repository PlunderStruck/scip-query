---
name: scip-explore
description: Understand how existing code works, from what starts it to the result somebody sees, before answering a question about it or changing it.
---

# Explore

The aim is to know what really happens, from what starts an operation to the result its user sees, and to stop as soon as the question is answered. `$scip-query` has the full table of commands.

## Find the live path

1. **Start from what you have.** A file, a name, an error message, a route. Search for the text. In an unknown project, `scip-query system` shows the parts and which depends on which, and `scip-query system <folder>` goes one level down.
2. **Look at the piece.** `scip-query context <symbol>` gives its source, its users and what it uses in one answer. `scip-query outline <file>` shows what a long file holds.
3. **Go towards the start.** `scip-query call-graph <symbol>` lists the callers with their lines. Repeat until you reach the entry: a command, a route, an event, an export.
4. **Go towards the effect.** Follow the calls outward to what is written, sent or returned. Read those functions. Relations say what is connected, not what a condition decides.
5. **Cross the gaps by hand.** Queues, events, registries and frameworks connect code by a name or a file's place. Search for that name as text to find the other side.

When two implementations could be the one, compare who calls them: `scip-query refs` on each. The newer file or the better name proves nothing.

## Read for what matters

While reading, note what a change could break: who is allowed to do this, which input is refused, what is written and in which order, what is returned when it fails, what runs at the same time, who cleans up.

To compare how several callers use something, read them together: `scip-query code callerA callerB src/api.ts:40-80`.

Before you plan something new, find a feature that already does something like it and trace that one. It shows the shared code to extend and the habits to follow.

## Stop

Stop when you can say what starts it, what decides, what it changes and what comes back, or when you know exactly what you cannot find out. Do not read every file in a list, and do not run a command whose answer would change nothing.

## Answer

Explain it in the order it happens. Give a file and line for each claim that matters. Say what you read, what you only infer, and what you could not settle.
