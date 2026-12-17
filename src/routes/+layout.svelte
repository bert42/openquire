<script lang="ts">
	// Source Serif 4, the story text's font: the files are built into the app and served by it, never by a font service
	import '@fontsource-variable/source-serif-4/wght.css';
	import '@fontsource-variable/source-serif-4/wght-italic.css';
	import '../app.css';
	import Toaster from '#lib/components/Toaster.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';

	let { children } = $props();
</script>

<div class="min-h-screen bg-background text-foreground">
	{@render children()}
</div>
<Toaster />
<ConfirmDialog />
