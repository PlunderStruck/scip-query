# How it works

`scip-query` keeps an index of the project: which declarations there are, where each name is used, and what every file imports. A command looks its answer up there, so it does not have to read the project again.

## What happens when you run a command

1. It asks git which files the project has: tracked files, and new ones that `.gitignore` does not exclude. Without git it walks through the folder.
2. It compares their size and times with what the index was built from, and reads only the files that differ.
3. If something changed, it brings the index up to date. If there is no index yet, it builds one.
4. It answers.

No process stays behind. There is nothing to start, to stop, or to wait for.

`HEAD` can move, branches can change, a build can write files: the comparison is with the files as they are, so none of that matters. `scip-query doctor` says when the index was updated and what it leaves out.

## The engine

A native program in the package indexes TypeScript and JavaScript. It parses all files at once on all processors, connects names with their declarations, finds the file behind each import, and works out types where a name needs one: in `order.customer.name`, `name` can only be found through the type of `customer`.

It works out no more types than that, and it does not check the code. This is where the time goes when the TypeScript compiler indexes a project, and why the engine is much faster. The price is that it can miss a name that takes the whole type system to resolve. [How accurate it is](#how-accurate-it-is) has the numbers.

It is written in [Blood](https://blood-lang.org), a young language that compiles to native code. The package contains the engine for Linux (glibc and musl), macOS and Windows, for x64 and ARM. On ARM, Windows runs the x64 build.

### Finding files behind imports

Each file goes by the `tsconfig.json` nearest to it. When that one refers to others with `references`, it is the one among them that an editor picks for the file.

The engine follows the rules of the compiler version the project has installed: `paths` and `baseUrl`, `moduleSuffixes`, `exports` and `imports` in `package.json` with their conditions, `typesVersions`, `@types`, and the difference between `import` and `require`.

In a monorepo, a package of the project often offers files that a build writes, such as `dist/index.js`. The engine goes to the source they are made from. It finds packages of the project by name even when nobody has run the package manager yet.

## Staying up to date

Most edits change the inside of a function. Nobody outside can notice that, so only this file is indexed again.

When what a file exports changes, the files that can notice are indexed again too: those that import it, directly or through others. The same goes for files that are new or gone, and for imports whose target appeared or disappeared, such as a generated file.

A few changes can reach everything: a `tsconfig.json`, a `package.json`, an installed package, a declaration for all files (`declare global`). Then the whole project is indexed again.

A file that somebody writes while it is being indexed is indexed again. The size and times of every file are compared before and after, so this notices also a file that changed and changed back.

The index after an update is equal to a new one. A [property test](PROPERTY_TESTING.md) checks this for thousands of random sequences of edits.

### Several commands at once

Any number of commands and agents can work in the same project at the same time. One of them updates the index, the others wait for it. If that takes longer than 15 seconds, they answer from the index as it is, and say so.

A new index is written next to the old one and takes its place in one step. A command that is reading keeps the index it started with. If the process is killed at any moment, the old index is still whole and the next command continues from there. The protocol for this is checked with a [TLA+ model](../tests/models/index-file.tla.ts), and by a test that kills real processes at random moments.

### Where it is

In `~/.cache/scip-query/projects/`, one folder for each project folder. It is a cache: delete it whenever you like.

Each git worktree has an index of its own, so agents in different worktrees see their own changes and do not wait for each other. A new worktree starts from the index of another one. The index of a folder that is gone, such as a removed worktree, is deleted when the next project gets its first index.

## How accurate it is

The question is whether each name leads to the declaration that the TypeScript compiler finds. This table compares them name by name:

| Project                                                                    | Names compared | Missed | Other declaration | Compiler finds none |
| -------------------------------------------------------------------------- | -------------: | -----: | ----------------: | ------------------: |
| [Vue](https://github.com/vuejs/core) `cb2be66`                             |        121,408 |    124 |                 2 |                  21 |
| [VS Code](https://github.com/microsoft/vscode) `50f2ece3`, every 20th file |        285,825 |    119 |                19 |                   9 |

In both projects, more than 99.8% of the names agree.

- **Missed** names stand on values whose type takes much inference, such as what a heavily generic library function returns.
- **Other declaration**: mostly two types with the same content, where the compiler and the engine pick a different one.
- **Compiler finds none**: names on values of type `any` or `unknown`, where the engine still sees what the value is.

Beyond that, no tool that reads code sees what only happens at run time: a method called by a computed name, or a handler named in a configuration file.

### JavaScript

The ways that JavaScript has of its own are read for what they mean:

- CommonJS: `require`, `module.exports` and `exports.name`.
- Types in JSDoc comments, as the compiler reads them.
- Constructor functions with `View.prototype.lookup = …`, and what `util.inherits` or `Object.create(Base.prototype)` hands down.
- Objects and functions that get their members later, as in `app.use = …`.

JavaScript without types gives less to go on. When a function takes a parameter `user` and no comment says what it is, nothing says what `user.save()` calls. `refs` does not hide this. After the uses it is sure of, it lists the lines that call a method of the same name on a value of unknown type. `dead` does not report a method while there are such lines.

### Requests, links, events and jobs

Much of a system is connected by nothing but a text: a client asks for `/api/pay`, and somewhere a function answers that path. `trace` follows these texts from both ends.

| From                                                                                     | To                                                                                                 | Marked      |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------- |
| A request: `fetch('/api/pay')`, ``api.post(`/members/${id}/pay`)``, `useSWR('/api/pay')` | What answers it: `app.post('/pay', …)`, a router, a controller, or the file of a framework         | `(by text)` |
| A link or a jump: `<Link href="/pay">`, `router.push('/pay')`, `redirect('/pay')`        | The page: a file of a framework, `<Route path="/pay">` or an entry of a list of routes             | `(by path)` |
| An event, a message or a job: `bus.emit('order.paid')`, `queue.add('send-email')`        | What waits for that name: `bus.on('order.paid', …)`, `@Process('send-email')`, a table of handlers | `(by text)` |

Where a framework takes the path from the place of a file, as `app/api/members/[id]/route.ts`, `trace` goes by its rules. It knows Next.js, Expo Router, Remix and React Router, SvelteKit, Nuxt and Nitro, Astro, Medusa and SolidStart. The path may have values put in, stand in a constant or in a table of paths, and come after the address of the server.

The two sides are compared as texts, so this is less certain than a call. When more than five routes fit equally well, or more than 25 places wait for a name, it names none. It does not connect:

- names that stand in a database or a configuration file, and events that a `switch` tells apart
- routes that go by a name of their own, as in `push({ name: 'member' })`
- a single word that nothing calls a path, as in `{ url: '/users' }`

A request to another company's server is left alone when the code says its address. When it does not, a route of yours with the same path can be taken for it.

### Vue, Svelte and Astro

The engine does not read `.vue`, `.svelte` and `.astro` files. So that answers about your TypeScript stay right, `refs`, `trace`, `map <file>` and `review` search the text of these components. They look for components that import a name from its file, or from one that passes it on, and list the lines with the name in scripts and in what the markup binds, such as `:items="cart"` or `{cart.total}`. Where Nuxt or `unplugin-auto-import` make names known everywhere, a component needs no import. Answers list these lines on their own, because they are found by text and not by the compiler's rules.

An alias such as `@/money` is compared by the end of its path, within the package of the component if it can be. Uses are missed when a file passes a name on under another one. The code inside components does not appear in `map`, `health`, `similar` or `dead`. `dead` keeps what a component names or imports.

## Other languages

For other languages, `scip-query` runs an indexer that writes the [SCIP](https://github.com/sourcegraph/scip) format, and copies the result into the same index.

| Language            | Indexer                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------- |
| Java, Scala, Kotlin | [scip-java](https://github.com/sourcegraph/scip-java)                                     |
| Rust                | [rust-analyzer](https://rust-analyzer.github.io)                                          |
| Python              | [scip-python-plus](https://github.com/PlunderStruck/scip-python), comes with `scip-query` |
| Go                  | [scip-go](https://github.com/sourcegraph/scip-go)                                         |
| Ruby                | [scip-ruby](https://github.com/sourcegraph/scip-ruby)                                     |
| C, C++              | [scip-clang](https://github.com/sourcegraph/scip-clang)                                   |
| C#, Visual Basic    | [scip-dotnet](https://github.com/sourcegraph/scip-dotnet)                                 |
| Dart                | [scip-dart](https://github.com/Workiva/scip-dart)                                         |
| PHP                 | [scip-php](https://github.com/davidrjenni/scip-php)                                       |
| Clojure             | [scip-clojure](https://github.com/PlunderStruck/scip-clojure)                             |

`scip-query doctor` says which ones the project needs, which are missing and where to get them. `scip-query setup --install-missing` installs those for Go, C#, Visual Basic and Dart.

They are slower and cannot index a part of a project. When one took longer than 5 seconds the last time, a query does not run it again. It answers from what is there and says how many files changed since. `scip-query doctor --rebuild` brings everything up to date.

`health`, `review` and `similar` read TypeScript and JavaScript only. `dead` judges other languages by the uses the index knows.
