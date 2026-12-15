import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MOCK_PORT, startMock } from './mock';
import { seed } from './seed';

const APP_PORT = 4399;
const ROOT = resolve(import.meta.dir, '..');

/** How many of the files that run their own server are run at once. */
const OWN_WORKERS = Number(process.env.E2E_WORKERS ?? 4);

/**
 * Sorts the test files to run into those that use this script's server (they share its database, so they run one after
 * another) and those that start a server and database of their own (a top-level `test.use({ baseURL` or a
 * `baseURL: BASE`), which can run side by side. Arguments naming test files narrow both lists; every other argument is
 * passed to both runs.
 * @param args the script's arguments
 */
function groups(args: string[]): { shared: string[]; own: string[]; flags: string[] } {
  const isFile = (a: string) => a.endsWith('.e2e.ts');
  const named = args.filter(isFile).map((a) => resolve(a));
  const all = readdirSync(join(ROOT, 'e2e'))
    .filter(isFile)
    .sort()
    .map((n) => join(ROOT, 'e2e', n))
    .filter((p) => named.length === 0 || named.includes(p));
  const ownServer = (p: string) => /^test\.use\(\{ baseURL|baseURL: BASE/m.test(readFileSync(p, 'utf8'));
  return { shared: all.filter((p) => !ownServer(p)), own: all.filter(ownServer), flags: args.filter((a) => !isFile(a)) };
}

/**
 * Whether something already listens on a local port (tried by binding it ourselves).
 * @param port TCP port on 127.0.0.1
 */
function portInUse(port: number): boolean {
  try {
    Bun.listen({ hostname: '127.0.0.1', port, socket: { data() {} } }).stop(true);
    return false;
  } catch {
    return true;
  }
}

/**
 * Waits until GET / answers 200.
 * @param url address to poll
 * @param server the app process, so a crash fails fast
 */
async function waitForApp(url: string, server: Bun.Subprocess): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`The app exited early (code ${server.exitCode})`);
    try {
      if ((await fetch(url)).status === 200) return;
    } catch {
      // not listening yet
    }
    await Bun.sleep(200);
  }
  throw new Error(`The app did not answer 200 at ${url} within 30 s`);
}

/**
 * Runs the Playwright suite against the production build with a scratch database and the mock provider.
 * @returns Playwright's exit code
 */
async function main(): Promise<number> {
  const home = process.env.HOME;
  const defaultDb = home ? resolve(home, '.local/share/openquire/openquire.db') : null;
  if (process.env.OPENQUIRE_DB && defaultDb && resolve(process.env.OPENQUIRE_DB) === defaultDb) {
    console.error('Refusing to run: OPENQUIRE_DB points at the real OpenQuire database.');
    return 1;
  }

  for (const port of [APP_PORT, MOCK_PORT]) {
    if (portInUse(port)) {
      console.error(`Refusing to run: something already listens on port ${port} (another e2e run?).`);
      return 1;
    }
  }

  const dir = mkdtempSync(join(tmpdir(), 'openquire-e2e-'));
  const dbPath = join(dir, 'openquire.db');
  let mock: ReturnType<typeof startMock> | undefined;
  let server: Bun.Subprocess | undefined;
  const children = new Set<Bun.Subprocess>();
  /** Spawns a child that is killed on exit or on SIGINT/SIGTERM. */
  const spawn = (cmd: string[], opts: Parameters<typeof Bun.spawn>[1]): Bun.Subprocess => {
    const child = Bun.spawn(cmd, opts);
    children.add(child);
    return child;
  };
  /** Kills the children, stops the mock and removes the scratch directory; safe to call twice. */
  const cleanup = () => {
    for (const child of children) child.kill();
    mock?.stop();
    rmSync(dir, { recursive: true, force: true });
  };
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      cleanup();
      process.exit(130);
    });
  }
  try {
    const ids = seed(dbPath);
    mock = startMock();
    if (process.env.E2E_SKIP_BUILD !== '1') {
      // OPENQUIRE_PORT at build time fixes the trusted localhost origin (see vite.config.ts). The servers some files start
      // on other ports are only ever opened on 127.0.0.1, which their own ORIGIN covers.
      const build = spawn(['bun', 'run', 'build'], { cwd: ROOT, stdout: 'inherit', stderr: 'inherit', env: { ...process.env, OPENQUIRE_PORT: String(APP_PORT) } });
      if ((await build.exited) !== 0) throw new Error('bun run build failed');
    }
    server = spawn(['bun', './build'], {
      cwd: ROOT,
      stdout: 'inherit',
      stderr: 'inherit',
      env: {
        ...process.env,
        OPENQUIRE_DB: dbPath,
        HOST: '127.0.0.1',
        PORT: String(APP_PORT),
        OPENQUIRE_PORT: String(APP_PORT),
        ORIGIN: `http://127.0.0.1:${APP_PORT}`,
      },
    });
    await waitForApp(`http://127.0.0.1:${APP_PORT}/`, server);
    // Two Playwright runs side by side: the files that share this server's database run one after another; the files
    // that start a server and database of their own run in parallel workers. Their output is shown after the first's.
    const { shared, own, flags } = groups(process.argv.slice(2));
    const run = (files: string[], extra: string[], quiet: boolean) =>
      spawn(['bunx', 'playwright', 'test', ...files, ...flags, ...extra], {
        cwd: ROOT,
        env: { ...process.env, OPENQUIRE_E2E_SEED: JSON.stringify(ids) },
        stdin: quiet ? 'ignore' : 'inherit',
        stdout: quiet ? 'pipe' : 'inherit',
        stderr: quiet ? 'pipe' : 'inherit',
      });
    const first = shared.length > 0 ? run(shared, ['--workers=1', '--output=test-results/shared'], false) : null;
    const second = own.length > 0 ? run(own, [`--workers=${OWN_WORKERS}`, '--output=test-results/own'], first !== null) : null;
    const secondOut = second && first ? Promise.all([new Response(second.stdout as ReadableStream).text(), new Response(second.stderr as ReadableStream).text()]) : null;
    const codes = await Promise.all([first?.exited ?? 0, second?.exited ?? 0]);
    if (secondOut) {
      const [out, err] = await secondOut;
      console.log('\n— files with their own server —\n' + out + err);
    }
    return Math.max(...codes);
  } finally {
    for (const child of children) child.kill();
    await server?.exited;
    cleanup();
  }
}

process.exit(await main().catch((e) => (console.error(e instanceof Error ? e.message : e), 1)));
