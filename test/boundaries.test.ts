import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** All files under a directory, recursively; none when it does not exist. */
function files(dir: string): string[] {
  try {
    return readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : [p];
    });
  } catch {
    return [];
  }
}

test('nothing in src refers to the old character form, its route or its save', () => {
  const root = join(import.meta.dir, '..', 'src');
  for (const file of files(root)) {
    const text = readFileSync(file, 'utf8');
    for (const word of ['CharacterForm', 'saveCharacter', '/character/models']) {
      expect({ file, word, found: text.includes(word) }).toEqual({ file, word, found: false });
    }
  }
});

test('hooks, routes and components reach server data only through the facade', () => {
  // each forbidden module, matched with either quote style (the #lib alias form is covered by "server/db")
  const forbidden = ['bun:sqlite', '/repo', 'server/db', 'workbench/actions', 'review/actions', 'review/checks', 'review/rewrites', 'review/rework', 'review/steps', 'models/settings', 'notes/actions', 'notes/runs', 'cast/service', 'cast/block', 'characters/service', 'builder/', 'pictures/', 'server/plan/', 'server/guide/'];
  const root = join(import.meta.dir, '..', 'src');
  // hooks.server.ts runs on every request, like a route: it goes through the facade too
  for (const file of [join(root, 'hooks.server.ts'), ...files(join(root, 'routes')), ...files(join(root, 'lib', 'components'))]) {
    const text = readFileSync(file, 'utf8');
    for (const f of forbidden) {
      // an entry ending in "/" is a module directory: any import under it counts
      const found = f.endsWith('/') ? text.includes(f) : text.includes(`${f}'`) || text.includes(`${f}"`);
      expect({ file, f, found }).toEqual({ file, f, found: false });
    }
  }
});

test('only the hosted pages and the hooks reach hosted code, and only through hosted/index', () => {
  const root = join(import.meta.dir, '..', 'src');
  const hostedRoutes = join(root, 'routes', '(hosted)');
  const hooks = join(root, 'hooks.server.ts');
  const all = [hooks, ...files(join(root, 'routes')), ...files(join(root, 'lib', 'components'))];
  expect(files(hostedRoutes).length).toBeGreaterThan(0);
  for (const file of all) {
    const text = readFileSync(file, 'utf8');
    const allowed = file === hooks || file.startsWith(hostedRoutes + '/');
    // "server/hosted" with or without a module after it (the bare form is the directory's index, imported by alias)
    const imports = [...text.matchAll(/server\/hosted(\/[\w-]*)?/g)].map((m) => m[0]);
    const bad = allowed ? imports.filter((m) => m !== 'server/hosted/index') : imports;
    expect({ file, bad }).toEqual({ file, bad: [] });
  }
});
