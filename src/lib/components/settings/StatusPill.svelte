<script lang="ts">
	import { checkedAgo } from '#lib/time';

	/** The pill a saved connection's card shows: what the last test found, and when. */
	let { status, testedAt, modelCount }: { status: 'works' | 'failing' | null; testedAt: string | null; modelCount: number | null } = $props();

	const when = $derived(checkedAgo(testedAt));
	const models = $derived(modelCount === null ? '' : `${modelCount} model${modelCount === 1 ? '' : 's'}`);
	const tone = $derived(status === 'works' ? 'ok' : status === 'failing' ? 'error' : 'muted');
</script>

<span class="status-pill" data-tone={tone} data-status={status ?? 'untested'}>
	{#if status === 'works'}
		Works{models ? ` · ${models}` : ''}{when ? ` · checked ${when}` : ''}
	{:else if status === 'failing'}
		Not working{when ? ` · checked ${when}` : ''}
	{:else}
		Not tested
	{/if}
</span>

<style>
	.status-pill {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		padding: 0.15rem 0.55rem;
		border-radius: 999px;
		border: 1px solid var(--border);
		font-size: 0.8rem;
		line-height: 1.5;
		white-space: nowrap;
	}
	.status-pill[data-tone='ok'] {
		border-color: color-mix(in srgb, #2f7d4f 45%, var(--border));
		background: color-mix(in srgb, #2f7d4f 12%, transparent);
		color: #256b43;
	}
	.status-pill[data-tone='error'] {
		border-color: color-mix(in srgb, var(--destructive, #b3261e) 45%, var(--border));
		background: color-mix(in srgb, var(--destructive, #b3261e) 10%, transparent);
		color: var(--destructive, #b3261e);
	}
	.status-pill[data-tone='muted'] {
		color: var(--muted-foreground);
	}
	:global(.dark) .status-pill[data-tone='ok'] {
		color: #7fd3a1;
	}
	:global(.dark) .status-pill[data-tone='error'] {
		color: #ff9c93;
	}
</style>
