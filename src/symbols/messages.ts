/** Code that sends something by a name, such as `bus.emit('order.paid')` and `tasks.trigger('send-email')`, and code that waits for it. */
import { groupBy } from '../domain/group-by.js';
import type { ScipDatabase } from '../storage/db.js';
import { createPerDbValue } from '../storage/per-db-cache.js';
import { QUOTED } from './places.js';
import { IS_CALLED, isTest, ONLY_ASKS, readCalls, type TextCall } from './text-lookup.js';

/** More of them than this wait for something else that is called the same. */
const MOST = 25;

const lastOf = (name: string): string => /\w*$/.exec(name)![0];

/** Functions that send something to whoever waits for its name. */
const SENDS =
  /^(?:emit\w*|\w*[tT]rigger\w*|send\w*|publish|dispatch|enqueue|add|addJob|createJob|notify|broadcast|schedule|invoke|signal|produce|startWorkflow|now|Queue)$/;
/** Calls and decorators that have code wait for a name. */
const WAITS =
  /^(?:on|once|on[A-Z]\w*|On\w*|\w*(?:[lL]isten|[pP]rocess|[hH]andle|[sS]ubscri|[cC]onsum|[wW]ork|[tT]ask|[jJ]ob|[eE]vent|[mM]essage|[qQ]ueue|[sS]chedule|[dD]efine|[rR]egister)\w*|createFunction|command|cron|every|receive)$/;

/** `order.paid` and `orderPaid`, unlike `paid`, are hardly what two things call an event each. */
const SAYS_MUCH = /[a-zA-Z\d][.:/_-][a-zA-Z\d]|[a-z][A-Z]/;
/** What streams, sockets and the like call their events. */
const SAYS_NOTHING =
  /^(?:abort|change|close|complete|connect|connection|data|default|disconnect|done|drain|end|error|exit|finish|load|message|open|pause|readable|ready|request|response|resume|start|stop|timeout|update)$/;

/** Whether a call sends something by a name, unlike one that asks for a path. */
export const isSent = ({ hands, name, key }: TextCall): boolean =>
  hands === 0 && SENDS.test(lastOf(name)) && !/^\/|[\s{]|:\/\//.test(key);

/** The calls that wait for the name that one sends. */
export function waitingFor(db: ScipDatabase, call: TextCall): TextCall[] {
  const { name, key, file } = call;
  if (!isSent(call)) return [];
  const isQueue = lastOf(name) === 'Queue';
  const isMeant = (one: TextCall): boolean =>
    ownerOf(name) !== '' && ownerOf(name) === ownerOf(one.name) && (file === one.file || !SAYS_NOTHING.test(key));
  const waiting = (messages(db).waiting.get(key) ?? []).filter((one) => {
    if (isQueue) return lastOf(one.name) === 'Worker';
    return SAYS_MUCH.test(key) || one.hands === IS_CALLED || isMeant(one);
  });
  return waiting.length <= MOST ? waiting : [];
}

/** `bus` for `this.bus.emit`. What `this` is nobody knows here. */
const ownerOf = (name: string): string => /(\w+)\.\w+$/.exec(name)?.[1]?.replace(/^this$/, '') ?? '';

/** All calls that send something by a name. */
export const sent = (db: ScipDatabase): readonly TextCall[] => messages(db).sent;

interface Messages {
  sent: TextCall[];
  /** What waits for those names, by them. */
  waiting: ReadonlyMap<string, readonly TextCall[]>;
}

const messages = (db: ScipDatabase): Messages =>
  MESSAGES.get(db, () => {
    const isName = "key NOT LIKE '/%' AND key NOT LIKE '% %' AND key NOT LIKE '${%'";
    const calls = readCalls(db, `k.key IN (SELECT key FROM keyed_calls WHERE ${ONLY_ASKS} AND ${isName})`);
    const isWaiting = ({ hands, name, file }: TextCall): boolean =>
      (name === QUOTED || (hands !== 0 && WAITS.test(lastOf(name)))) && !isTest(file);
    return {
      sent: calls.filter(isSent),
      waiting: groupBy(calls.filter(isWaiting), ({ key }) => key),
    };
  });
const MESSAGES = createPerDbValue<Messages>();
