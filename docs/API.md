# TypeScript API

Everything a command answers is also available as a function.

```ts
import { ScipDatabase } from 'scip-query';
import { affected, health, refs } from 'scip-query/queries';
import { reindex } from 'scip-query/reindex';
import { loadProjectConfig, resolveIndexStoragePaths } from 'scip-query/runtime';

const projectRoot = process.cwd();
const config = loadProjectConfig(projectRoot);
const { dbPath } = resolveIndexStoragePaths(projectRoot, config);

await reindex({ projectRoot, outputDb: dbPath });

const db = new ScipDatabase({ projectRoot, dbPath, ...config });
try {
  for (const { relativePath, line, use } of refs(db, 'parseConfig'))
    console.log(`${relativePath}:${line + 1} ${use ?? ''}`);
  console.log(affected(db, 'parseConfig', { maxDepth: 3 }).rows.length);
  console.log((await health(db)).findings.length);
} finally {
  db.close();
}
```

- `reindex` brings the index up to date, or builds it. When nothing changed it returns at once. The functions that answer do not do this themselves.
- A name is written as on the [command line](AGENT_GUIDE.md#name-a-symbol).
- Lines are counted from zero here. The command line and its JSON count from one.
- The functions read the project's files as well as the index, so ask after `reindex` and before the files change again.

| Import                      | What is in it                                                  |
| --------------------------- | -------------------------------------------------------------- |
| `scip-query`                | `ScipDatabase`, and functions to read symbol names             |
| `scip-query/queries`        | A function for each command that answers something             |
| `scip-query/queries/<name>` | One of them, which loads faster                                |
| `scip-query/reindex`        | `reindex` and the list of indexers                             |
| `scip-query/runtime`        | The configuration, the place of the index, and `installSkills` |

The types say what each function takes and gives. [How changes to them are handled](DEVELOPMENT.md#the-public-types).
