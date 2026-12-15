import adapter from '@sveltejs/adapter-bun';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			adapter: adapter({
				out: 'build',
				envPrefix: '',
				// adapter-bun refuses bodies over 512 KiB by default; a chat export, a long pasted text or an import commit
				// is often larger. 128 MiB is Bun's own default (BODY_SIZE_LIMIT in the environment still overrides it).
				serverOptions: { hostname: '127.0.0.1', port: 4317, maxRequestBodySize: 128 * 1024 * 1024 }
			}),
			// SvelteKit's own origin check (form actions) compares the browser's Origin with one self-origin. The start
			// script and e2e/run.ts set ORIGIN=http://127.0.0.1:<port> (without it adapter-bun assumes https), so that
			// self-origin is 127.0.0.1. A page opened on localhost:<port>, which the local-only guard also allows, sends
			// Origin http://localhost:<port>: that one origin is trusted. The list is fixed when the app is built, so the
			// build reads OPENQUIRE_PORT (the start script and e2e/run.ts build with the port they serve on). The guard in
			// hooks.server.ts still checks every request, the JSON and beacon endpoints included.
			csrf: { trustedOrigins: [`http://localhost:${process.env.OPENQUIRE_PORT ?? 4317}`] }
		})
	],
	server: {
		host: '127.0.0.1',
		port: Number(process.env.OPENQUIRE_PORT ?? 4317),
		strictPort: true
	}
});
