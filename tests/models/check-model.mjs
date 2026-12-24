// Checks the model that comes in, in a process of its own: a check never waits for anything, and takes a while.
import { text } from 'node:stream/consumers';
import { check, compile } from 'tla';

const { status, violation } = await check(
  await compile({ source: await text(process.stdin), fileName: process.argv[2] }),
);
console.log(violation ? `${status}: ${violation.name}` : status);
