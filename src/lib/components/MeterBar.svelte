<script lang="ts">
	/**
	 * The context meter: a bar with "≈N / limit" (amber at warn, red at over), or a neutral "≈N tok" chip when the
	 * model's context length is unknown (level none).
	 */
	let { estimate, limit, level }: { estimate: number; limit: number | null; level: 'ok' | 'warn' | 'over' | 'none' } = $props();

	const TITLE = 'Rough estimate: one token per four characters';
	const pct = $derived(limit ? Math.min(100, Math.round((estimate / limit) * 100)) : 0);
</script>

{#if level === 'none' || !limit}
	<span class="meter-chip" data-meter title={TITLE}>≈{estimate} tok</span>
{:else}
	<div class="meter" data-meter data-level={level} title={TITLE} role="meter" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={estimate} aria-label="Context used">
		<span class="meter-track"><span class="meter-fill" style:width="{pct}%"></span></span>
		<span class="meter-text">≈{estimate} / {limit}</span>
	</div>
{/if}

<style>
	.meter {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.75rem;
		color: var(--muted-foreground);
	}
	.meter-track {
		display: inline-block;
		width: 6rem;
		height: 0.4rem;
		border-radius: 999px;
		background: var(--muted);
		overflow: hidden;
	}
	.meter-fill {
		display: block;
		height: 100%;
		background: var(--brand);
		transition: width 0.3s ease;
	}
	.meter[data-level='warn'] .meter-fill {
		background: var(--save-pending);
	}
	.meter[data-level='over'] .meter-fill {
		background: var(--save-failed);
	}
	.meter[data-level='over'] .meter-text {
		color: var(--save-failed);
	}
	.meter-chip {
		display: inline-flex;
		align-items: center;
		height: 1.25rem;
		padding: 0 0.5rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		font-size: 0.75rem;
		color: var(--muted-foreground);
		white-space: nowrap;
	}
</style>
