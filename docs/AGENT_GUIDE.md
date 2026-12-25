# What to ask when

`scip-query` answers questions about how TypeScript and JavaScript code fits together. It resolves names and types as the compiler does, so it knows that two functions called `parse` are different, and that a name imported under another name is the same.

Every command brings the index up to date before it answers. There is nothing to start and nothing to refresh.

Read files and search for text with your usual tools. The [command reference](COMMAND_REFERENCE.md) lists every option.

## I do not know this code

```bash
scip-query map
scip-query map src/payments
scip-query map src/payments/service.ts
```

`map` shows the parts of the project, what others use most of each, what depends on what, and where the project starts. With a folder it shows the parts of that folder. With a file it shows what the file declares, how many others use each of those, which files it needs and which need it, and which files keep changing together with it.

```bash
scip-query trace chargeCard
scip-query trace 'POST /api/pay'
```

`trace` follows one thing through the system: up to everything that leads to it, down to everything it sets off, step by step and across files. A request goes by its method and path, also when the code has the path in pieces, as in `@Controller('api')` and `@Post('pay')`. A job or a test goes by its text. A function that is handed over as a prop, an option or an entry of a table leads on to the code that calls it there. So does a request to the route that answers it, a link to its page, and an event or a job to the code that waits for it: a trace from a button goes on into the server. When you want to know how two things are connected, name both:

```bash
scip-query trace '/api/pay' sendMoney
```

So you can read a system from one end to the other, and open only the files that you are going to change. `scip-query code chargeCard Gateway.charge` prints the declarations that you do want to read, without the rest of their files.

## I am about to change something

```bash
scip-query trace chargeCard
scip-query refs chargeCard
```

`trace` says who depends on it, also through others. `refs` prints every line that uses it, which is the list to go through when you change its name or its parameters. For a member of a class or an interface it also names the other types that declare it, because those have to change too.

## I am about to write a helper

Search for one that exists. After you wrote yours, check it:

```bash
scip-query similar src/payments/format-amount.ts
scip-query similar formatAmount formatPrice
```

The first shows functions elsewhere that resemble the ones in the file. The second puts two functions side by side.

## I changed something

```bash
scip-query review
```

`review` compares the working tree with `HEAD`, or with the commit you name with `--base`: which functions became more complex, what now repeats other code, which imports lead nowhere, which circles are new, and which functions still do by hand what a new helper does. It also lists the files that use what you changed, so you know where to look.

It does not run your code. Run the type check and the tests as well. If the project declares boundaries, `scip-query architecture` checks them.

## This code is a mess

```bash
scip-query health
scip-query health src/payments
scip-query health --only dependency-cycle --full
```

`health` says where to begin: files that are hard to follow and change often come first, because they cost the most time. Then it lists what is wrong, each with its place:

- Files that import each other in a circle, and [what ends it](FINDINGS.md#the-way-out-of-a-circle): which imports to point at another file and which declarations to move where, with their lines.
- Functions that are too complex, functions that are written twice, and imports that lead nowhere.
- Files that commits keep changing together although no import connects them: a schema and the code that repeats it, a command and its documentation.

The answer shows the worst of each kind. `--only <rule>` prints one kind, and with `--full` everything about it.

A good order of work is to take out first and to change later, because what is gone needs no untangling:

```bash
scip-query dead src/legacy
scip-query dead src/legacy --patch | git apply
scip-query similar
```

`dead` lists the files and the code that nothing uses, together with everything that only they needed. It follows files that are loaded by a path the code puts together or lists, by the name of their folder, in a worker or in a process of their own. Next to that it says what you have to judge yourself:

- Files that nothing imports, but that a setting, a script or a comment names, or whose folder something may load as a whole, with the place.
- Values that nobody reads although making them does something, such as `const app = register()`. They stay.
- What only tests use.
- Where code loads files by a path that only running it tells.
- How much of what the published packages of the project offer nothing here uses. It stays, because others may use it. When you know that nobody does, `--published` treats it like the rest.

With `--patch` you get a patch for `git apply`, but only if the TypeScript compiler finds nothing missing afterwards. An import stays as `import './setup'` when loading that file does something and the program would not load it otherwise.

No command sees a use that exists nowhere in the project: a route that a framework finds by its file name, a file that another repository loads. The tool knows the usual frameworks. For the rest there is [`entryRoots`](CONFIGURATION.md#code-that-something-outside-uses).

`similar` lists functions that are the same or nearly the same, the ones that save most first. When the parts are clear, write down which may depend on which, and [`architecture`](CONFIGURATION.md#architecture) keeps it that way.

## Read an answer

```console
$ scip-query trace parseDate

parseDate()  src/dates/parse.ts:8-21
8  export function parseDate(text: string): Date {
   …

What leads to it, besides 3 uses in tests
  DateRange.from()  src/dates/range.ts:12
    Calendar()  src/ui/calendar.tsx:31
      App()  src/ui/app.tsx:9

What it sets off, in the order of the code
  splitDate()  :30
  Clock.now() ?Clock  src/dates/clock.ts:5
```

- Each step stands below the one it comes from. A line number without a file is in the file of the line above it.
- `(passed on)` is a function that is handed to somebody else, who calls it.
- `@Transactional` behind a function is a decorator of it. `trace` does not go into it, because it runs with the class and not with the call. `trace Transactional` does.
- `?` marks a call through an interface or a base class, where something else may run.
- `(by text)` is a step from a request, an event or a job to what answers it, and `(by path)` one from a link to its page. The code says only a path or a name there, and both sides have the same.
- `*`, `^` and `+3` say that steps are left out here: because the whole project uses that function, because its steps stand elsewhere in the tree, or because the answer got long. The last lines of the answer explain the marks it uses.
- In lists, a folder stands once with its files below it. The most important rows come first, and tests last.
- `… 40 more files (--full)` says what is left out and how to get it. A default answer is at most about 3,000 tokens long, and 6,000 when it prints source.

## Name a symbol

| You write               | It finds                                                               |
| ----------------------- | ---------------------------------------------------------------------- |
| `chargeCard`            | That name anywhere                                                     |
| `Gateway.charge`        | A member of a class, interface or object                               |
| `src/pay.ts/chargeCard` | The one in that file                                                   |
| `src/pay.ts:42`         | What is declared or used on that line                                  |
| `react/useEffect`       | Something a package exports                                            |
| `'POST /api/pay'`       | What answers this request, with `trace` and `code`                     |
| `'email.send'`          | A function that is registered under this text, with `trace` and `code` |

When a name fits several symbols, the answer says which one it took and lists the others.

## How sure an answer is

- A use that is listed was resolved, not guessed from its name.
- A use can be missing when its type cannot be worked out: a value typed `any`, or some heavily generic library types. Where it matters that nothing is missed, search for the name as text too.
- A step `(by text)` or `(by path)` goes by what the code says, and [some texts it does not connect](HOW_IT_WORKS.md#requests-links-events-and-jobs), such as the name of a job that stands in a database. When a trace ends at such a text, search for it, or go on from the other side with `trace 'POST /its/path'`.
- An answer from a command that failed is no answer: the exit code is 1.

[How it works](HOW_IT_WORKS.md#how-accurate-it-is) has measurements.
