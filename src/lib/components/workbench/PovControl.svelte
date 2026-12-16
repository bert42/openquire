<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import type { CastMember, WorkbenchState } from '#lib/server/data';
	import { createRefusals } from '#lib/client/results.svelte';
	import type { WorkbenchScope } from '#lib/results/scopes';

	type Props = {
		threadId: number;
		pov: WorkbenchState['thread']['pov'];
		members: Pick<CastMember, 'characterId' | 'name'>[];
	};

	/**
	 * The chapter's point of view, in the Guide card's header: a radio group of Narrator and the cast, the effective one
	 * checked. Choosing one posts ?/setPov at once (no model call); a refusal shows under the group, and the saved value
	 * stays as it was. While the chapter follows the story, a muted note says so; once it has its own, a link-button
	 * returns it to the story's.
	 */
	let { threadId, pov, members }: Props = $props();

	let form = $state<HTMLFormElement | null>(null);
	/** The choice being posted ('story', 'narrator', or a member's id). */
	let choice = $state('');
	/** The radio shown as picked: the effective member, or the narrator. */
	let pick = $state(untrack(() => (pov.effectiveId === null ? 'narrator' : String(pov.effectiveId))));
	/** The refusal of the last choice, shown under the group. */
	const refusals = createRefusals<WorkbenchScope>();
	const error = $derived(refusals.for('pov')?.error ?? null);

	// The server's value when the page re-reads (a reload, another tab): the radios follow.
	$effect(() => {
		const saved = pov.effectiveId === null ? 'narrator' : String(pov.effectiveId);
		untrack(() => {
			pick = saved;
		});
	});

	/**
	 * Posts a choice: the hidden input carries it, then the enhanced form submits itself.
	 * @param value 'story', 'narrator', or a member's id as text
	 */
	async function choose(value: string): Promise<void> {
		pick = value === 'story' ? (pov.effectiveId === null ? 'narrator' : String(pov.effectiveId)) : value;
		choice = value;
		refusals.set(null);
		await tick();
		form?.requestSubmit();
	}

	/**
	 * A radio was picked: only the radio that became checked posts (the one that lost the group posts nothing).
	 * @param e the change event
	 */
	function radioChanged(e: Event): void {
		const input = e.currentTarget as HTMLInputElement;
		if (input.checked) void choose(input.value);
	}

	/** A refused choice puts the radios back on the saved value. */
	const submit = refusals.submit({
		after: (result) => {
			if (result.type === 'failure') pick = pov.effectiveId === null ? 'narrator' : String(pov.effectiveId);
		},
	});
</script>

<form method="post" action="?/setPov" bind:this={form} use:enhance={submit} class="pov">
	<input type="hidden" name="thread" value={threadId} />
	<input type="hidden" name="choice" value={choice} />
	<span class="pov-label">Point of view</span>
	<div class="pov-group" role="radiogroup" aria-label="Point of view">
		<label class="pov-chip" class:checked={pick === 'narrator'}>
			<input type="radio" name="pick" value="narrator" checked={pick === 'narrator'} onchange={radioChanged} />
			<span>Narrator</span>
		</label>
		{#each members as m (m.characterId)}
			<label class="pov-chip" class:checked={pick === String(m.characterId)}>
				<input type="radio" name="pick" value={m.characterId} checked={pick === String(m.characterId)} onchange={radioChanged} />
				<span>{m.name}</span>
			</label>
		{/each}
	</div>
	{#if pov.mode === 'story'}
		<span class="follows">follows the story</span>
	{:else}
		<button type="button" class="use-story" onclick={() => void choose('story')}>use the story's</button>
	{/if}
	{#if error}<p class="pov-error" role="alert">{error}</p>{/if}
</form>

<style>
	.pov {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem 0.5rem;
		justify-content: flex-end;
	}
	.pov-label {
		color: var(--muted-foreground);
		font-size: 0.7rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.pov-group {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 0.25rem;
	}
	.pov-chip {
		position: relative;
		display: inline-flex;
		align-items: center;
		padding: 0.1rem 0.55rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--background);
		color: inherit;
		font-size: 0.78rem;
		cursor: pointer;
	}
	.pov-chip:hover {
		background: var(--muted);
	}
	.pov-chip.checked {
		border-color: var(--brand);
		background: color-mix(in srgb, var(--brand) 12%, var(--card));
		font-weight: 600;
	}
	.pov-chip input {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: 0;
		opacity: 0;
	}
	.pov-chip:has(input:focus-visible) {
		outline: 2px solid var(--brand);
		outline-offset: 1px;
	}
	.follows {
		color: var(--muted-foreground);
		font-size: 0.72rem;
	}
	.use-story {
		padding: 0;
		border: 0;
		background: none;
		color: var(--muted-foreground);
		font: inherit;
		font-size: 0.72rem;
		text-decoration: underline;
		cursor: pointer;
	}
	.pov-error {
		flex-basis: 100%;
		margin: 0;
		color: var(--save-failed);
		font-size: 0.78rem;
		text-align: right;
	}
</style>
