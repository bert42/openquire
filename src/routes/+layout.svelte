<script lang="ts">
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
