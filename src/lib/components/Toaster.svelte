<script lang="ts">
	import { onMount } from 'svelte';
	import { onToast, takePending, TOAST_MS, type Toast } from '#lib/client/toast';

	type Shown = Toast & { id: number };
	let shown = $state<Shown[]>([]);
	let nextId = 0;

	/** Shows one toast and removes it after TOAST_MS. */
	function show(t: Toast): void {
		const id = nextId++;
		shown.push({ ...t, id });
		setTimeout(() => {
			shown = shown.filter((s) => s.id !== id);
		}, TOAST_MS);
	}

	onMount(() => {
		for (const t of takePending()) show(t);
		return onToast(show);
	});
</script>

<ul id="toaster" class="toaster" role="list" aria-label="Notifications">
	{#each shown as t (t.id)}
		<li class="toast" data-category={t.category}>{t.message}</li>
	{/each}
</ul>

<style>
	.toaster {
		position: fixed;
		right: 1rem;
		bottom: 1rem;
		z-index: 60;
		margin: 0;
		padding: 0;
		list-style: none;
		max-width: min(24rem, calc(100vw - 2rem));
	}
	.toast {
		margin-top: 0.5rem;
		padding: 0.6rem 0.9rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
		color: var(--card-foreground);
		font-size: 0.875rem;
		box-shadow: 0 4px 16px rgb(0 0 0 / 0.12);
	}
	.toast[data-category='error'] {
		border-color: var(--save-failed);
	}
	.toast[data-category='success'] {
		border-color: var(--save-saved);
	}
</style>
