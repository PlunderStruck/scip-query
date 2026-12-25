import fc from 'fast-check';
import type { AskingProgram } from './asking-program.js';

/** How code is written that waits for a name, with the function that it runs, and code that sends something by that name. */
interface System {
  waits: readonly ((key: string, work: string) => string)[];
  sends: readonly ((key: string) => string)[];
  /** Goes by any name, and not only by those that say much, such as `order.paid`. */
  knowsOwner?: true;
}

const SYSTEMS: Readonly<Record<string, System>> = {
  bus: {
    knowsOwner: true,
    waits: [
      (key, work) => `bus.on(${key}, () => ${work}());\n`,
      (key, work) => `bus.on(${key}, ${work});\n`,
      (key, work) => `export function start${work}() {\n  bus.once(${key}, async () => {\n    ${work}();\n  });\n}\n`,
      (key, work) => `export function start${work}() {\n  bus.on(${key}, ${work});\n}\n`,
    ],
    sends: [(key) => `bus.emit(${key}, { id })`, (key) => `bus.emit(${key})`],
  },
  decorator: {
    waits: [
      (key, work) => `export class On${work} {\n  @OnEvent(${key})\n  handle() {\n    return ${work}();\n  }\n}\n`,
      (key, work) =>
        `export class On${work} {\n  @OnEvent(${key}, { async: true })\n  async handle() {\n    ${work}();\n  }\n}\n`,
    ],
    sends: [(key) => `emitter.emitAsync(${key}, id)`],
  },
  tasks: {
    waits: [
      (key, work) => `export const job${work} = task({ id: ${key}, run: async () => ${work}() });\n`,
      (key, work) =>
        `export const job${work} = schemaTask({\n  id: ${key},\n  async run() {\n    ${work}();\n  },\n});\n`,
    ],
    sends: [(key) => `tasks.trigger(${key}, { id })`, (key) => `tasks.triggerAndWait<typeof job>(${key}, { id })`],
  },
  functions: {
    waits: [
      (key, work) =>
        `export const on${work} = inngest.createFunction({ id: '${work}' }, { event: ${key} }, async () => {\n  ${work}();\n});\n`,
    ],
    sends: [
      (key) => `inngest.send({ name: ${key}, data: { id } })`,
      (key) => `inngest.send({ data: { id }, name: ${key} })`,
    ],
  },
  workers: {
    waits: [
      (key, work) => `new Worker(${key}, async () => ${work}());\n`,
      (key, work) => `export const worker${work} = new Worker(${key}, async () => {\n  ${work}();\n});\n`,
    ],
    sends: [(key) => `new Queue(${key}).add('next', { id })`],
  },
  queues: {
    waits: [(key, work) => `queue.process(${key}, async () => ${work}());\n`],
    sends: [(key) => `queue.add(${key}, { id })`],
  },
};

/** What waits for a name in quotes that no variable could have. */
const table = (key: string, work: string): string =>
  `export const start${work} = () => listen({ ${key}: async () => ${work}() });\n`;

/** Names that say much, one in each way that people write them, and one that others may use for something else. */
const KEYS = ['order.paid', 'order/refunded', 'member-joined', 'memberLeft', 'team:renamed', 'saved'];

const some = fc.array(fc.nat(11), { maxLength: 2 });
const messages = fc.uniqueArray(
  fc
    .record({
      key: fc.constantFrom(...KEYS),
      system: fc.constantFrom(...Object.values(SYSTEMS)),
      waits: some,
      sends: some,
      /** Both sides go by a constant that holds the name. */
      isShared: fc.boolean(),
    })
    .filter(({ key, system }) => key !== 'saved' || system.knowsOwner === true),
  { minLength: 1, maxLength: 5, selector: ({ key }) => key },
);

/** A program with some messages, the functions that send them and those that run for them. */
export const messagePrograms: fc.Arbitrary<AskingProgram> = messages.map((all) => {
  const works: string[] = [];
  const links: AskingProgram['links'] = [];
  const waiting: string[] = [];
  const sending: string[] = [];
  for (const { key, system, waits, sends, isShared } of all) {
    const said = isShared ? `EVENTS.${key.replace(/\W/g, '_')}` : `'${key}'`;
    const ways = !isShared && /\W/.test(key) && system.knowsOwner ? [...system.waits, table] : system.waits;
    const runs = waits.map((way) => {
      const work = `work${works.length}x`;
      works.push(work);
      waiting.push(`function ${work}() {}\n${ways[way % ways.length]!(said, work)}`);
      return work;
    });
    for (const at of sends) {
      const name = `send${links.length}x`;
      const call = system.sends[at % system.sends.length]!(said);
      sending.push(`export async function ${name}(id: string) {\n  await ${call};\n}\n`);
      links.push({ name, runs: runs.toSorted() });
    }
  }
  const names = KEYS.map((key) => `  ${key.replace(/\W/g, '_')}: '${key}',\n`).join('');
  const shared = "import { EVENTS } from './events';\n";
  const workers = "import { bus, inngest, listen, OnEvent, queue, schemaTask, store, task, Worker } from 'jobs';\n";
  const senders = "import { bus, emitter, inngest, Queue, queue, tasks, type job } from 'jobs';\n";
  // The `saved` of another thing.
  const other = "function other() {}\nstore.on('saved', () => other());\n";
  return {
    files: {
      'src/events.ts': `export const EVENTS = {\n${names}} as const;\n`,
      'src/workers.ts': workers + shared + waiting.join('') + other,
      'src/senders.ts': senders + shared + sending.join(''),
    },
    links,
    works: [...works, 'other'],
  };
});
