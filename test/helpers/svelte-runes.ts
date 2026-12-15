import { plugin } from 'bun';

/**
 * Test preload: compiles `*.svelte.ts` modules (runes outside components) with the Svelte compiler, as Vite does in
 * the app, so bun test can import them. TypeScript is stripped first; Svelte then emits its client code.
 */
plugin({
  name: 'svelte-runes',
  async setup(build) {
    const { compileModule } = await import('svelte/compiler');
    const ts = new Bun.Transpiler({ loader: 'ts' });
    build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
      const js = ts.transformSync(await Bun.file(path).text());
      return { contents: compileModule(js, { filename: path, generate: 'client' }).js.code, loader: 'js' };
    });
  },
});
