<script lang="ts">
	import { onMount } from 'svelte';
	import { Button } from '#lib/components/ui/button/index';
	import { applyMode, iconFor, labelFor, nextMode, storedMode, type ThemeMode } from '#lib/client/theme';

	// The server cannot know the stored mode; the pre-paint script in app.html already set the page colours.
	let mode = $state<ThemeMode>('system');

	onMount(() => {
		mode = storedMode();
		const media = window.matchMedia?.('(prefers-color-scheme: dark)');
		/** In system mode, follow the OS setting as it changes. */
		const onChange = () => {
			if (mode === 'system') applyMode('system');
		};
		media?.addEventListener('change', onChange);
		return () => media?.removeEventListener('change', onChange);
	});

	/** Cycles light → dark → system and applies the new mode. */
	function toggle(): void {
		mode = nextMode(mode);
		applyMode(mode);
	}
</script>

<Button variant="ghost" id="theme-toggle" data-mode={mode} aria-label={labelFor(mode)} title={labelFor(mode)} onclick={toggle}>
	{iconFor(mode)}
</Button>
