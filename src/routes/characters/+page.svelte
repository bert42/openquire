<script lang="ts">
	import Shell from '#lib/components/Shell.svelte';
	import CharacterCard from '#lib/components/characters/CharacterCard.svelte';
	import CardImport from '#lib/components/characters/CardImport.svelte';
	import StarterCard from '#lib/components/characters/StarterCard.svelte';
	import StarterDialog from '#lib/components/characters/StarterDialog.svelte';
	import AddedCallout from '#lib/components/characters/AddedCallout.svelte';
	import NextStep from '#lib/components/guide/NextStep.svelte';
	import { untrack } from 'svelte';
	import type { PageProps } from './$types';

	/**
	 * The character library: cards (filterable by tag), then the New character card with its card import, then the
	 * ready-made starter characters by band (open by default while the library is small).
	 */
	let { data, form }: PageProps = $props();

	const bands = $derived([...new Set(data.starters.map((s) => s.band))]);
	const failed = $derived((form ?? null) as { error?: string; starter?: string; scope?: string; name?: string } | null);

	/**
	 * The character a starter Add has just put in the library: the confirmation stays (docked at the bottom of the
	 * window, or in the detail window when the Add was made there) until dismissed or the page is left.
	 */
	let added = $state<{ id: number; name: string } | null>(null);
	$effect(() => {
		const f = form as { character?: { id: number; name: string } } | null | undefined;
		if (f?.character) added = f.character;
	});

	/** Add another: the confirmation goes, the detail window closes and the starters stay open where they are. */
	function addAnother(): void {
		added = null;
		detailOpen = false;
		startersOpen = true;
	}

	/** The words the library uses for a draft's state. */
	const DRAFT_STATUS: Record<string, string> = {
		running: 'running',
		ready: 'ready to use',
		unreadable: 'could not be read',
		failed: 'failed',
		stopped: 'stopped',
		empty: 'not started'
	};

	/**
	 * A draft's state in words.
	 * @param status the draft's derived status
	 */
	function statusText(status: string): string {
		return DRAFT_STATUS[status] ?? status;
	}

	/**
	 * Whether Starter characters is unfolded: open at first while the library is small, then the user's choice. Only the
	 * first value comes from data, so an Add (which reloads data and may grow the library past the threshold) does not
	 * fold the section away under the user, nor under an open detail window.
	 */
	let startersOpen = $state(untrack(() => data.total < 4));

	/** The starter whose detail window is open (or closing), and whether it is open. The address does not change. */
	let detailSlug = $state<string | null>(null);
	let detailOpen = $state(false);
	const detail = $derived(data.starters.find((s) => s.slug === detailSlug) ?? null);

	/**
	 * Opens the detail window of one starter.
	 * @param slug the starter's slug
	 */
	function openDetail(slug: string): void {
		detailSlug = slug;
		detailOpen = true;
	}

	/** Once the detail window has gone, focus returns to the card button that opened it. */
	function focusOpener(): void {
		if (detailSlug === null) return;
		document.querySelector<HTMLElement>(`[data-starter="${CSS.escape(detailSlug)}"] .starter-open`)?.focus();
	}
</script>

<svelte:head><title>Characters · OpenQuire</title></svelte:head>

<Shell section="characters">
	{#snippet center()}
		<section class="characters-page mx-auto grid max-w-5xl gap-4">
			<div class="flex items-baseline justify-between gap-3">
				<h1 class="font-story text-2xl font-semibold">Characters</h1>
				{#if data.tag}
					<a class="tag-filter" href="/characters">showing: {data.tag} ×</a>
				{/if}
			</div>
			<NextStep progress={data.guide} place={{ page: 'characters' }} />
			{#if data.characters.length === 0 && !data.tag}
				<p class="muted">No characters yet. Create the first one.</p>
			{:else if data.characters.length === 0}
				<p class="muted">No character has that tag.</p>
			{/if}
			<div class="characters-grid">
				{#each data.characters as character (character.id)}
					<CharacterCard {character} />
				{/each}
				<div class="new-character-card" data-block="new-character">
					<a class="new-character-open" href="/characters/new">
						<span class="new-character-title">New character</span>
						<span class="muted text-xs">Describe them, and the writer drafts the sheet.</span>
					</a>
					<p class="muted text-xs">or import a SillyTavern card</p>
					<CardImport action="?/import" />
				</div>
				{#each data.drafts as draft (draft.id)}
					<a class="draft-card" href="/characters/new?draft={draft.id}" data-draft-id={draft.id}>
						<span class="draft-title">Draft: {draft.description.length > 40 ? `${draft.description.slice(0, 40).trimEnd()}…` : draft.description}</span>
						<span class="draft-status muted text-xs">{statusText(draft.status)}</span>
					</a>
				{/each}
			</div>

			{#if data.starters.length > 0 && !data.tag}
				<details class="starters" id="starters" data-guide="character" bind:open={startersOpen}>
					<summary class="disclosure">
						<span class="font-story text-xl font-semibold">Starter characters</span>
						<span class="muted text-sm">{data.starters.length} ready-made people. Adding one copies it; after that it is yours to change.</span>
					</summary>
					{#each bands as band (band)}
						<h2 class="starter-band">{band}</h2>
						<div class="starters-grid">
							{#each data.starters.filter((s) => s.band === band) as starter (starter.slug)}
								<StarterCard {starter} error={failed?.starter === starter.slug ? (failed.error ?? null) : null} onopen={openDetail} />
							{/each}
						</div>
					{/each}
				</details>
				<StarterDialog
					starter={detail}
					open={detailOpen}
					added={added && detail?.added ? added : null}
					onanother={addAnother}
					error={detail && failed?.starter === detail.slug ? (failed.error ?? null) : null}
					onclose={() => (detailOpen = false)}
					onclosed={focusOpener}
				/>
			{/if}
			{#if added && !detailOpen}
				<div class="added-dock"><AddedCallout id={added.id} name={added.name} onanother={addAnother} ondismiss={() => (added = null)} /></div>
			{/if}
		</section>
	{/snippet}
</Shell>

<style>
	.characters-grid {
		display: grid;
		gap: 1rem;
		grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));
	}
	.new-character-card {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding: 1rem;
		border: 1px dashed var(--border);
		border-radius: calc(var(--radius) + 2px);
	}
	.new-character-open {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
	}
	.new-character-title {
		font-weight: 600;
		color: var(--foreground);
	}
	.new-character-open:hover .new-character-title {
		color: var(--brand);
	}
	.draft-card {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding: 1rem;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) + 2px);
		background: var(--card);
	}
	.draft-card:hover {
		border-color: var(--brand);
	}
	.draft-title {
		font-size: 0.9rem;
	}
	.draft-status {
		text-transform: lowercase;
	}
	.starters {
		margin-top: 1rem;
		padding-top: 1rem;
		border-top: 1px solid var(--border);
	}
	.starters > summary {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.6rem;
		cursor: pointer;
	}
	.starter-band {
		margin: 1.1rem 0 0.6rem;
		color: var(--muted-foreground);
		font-size: 0.72rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.starters-grid {
		display: grid;
		gap: 1rem;
		grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));
	}
	/* in view wherever the page is scrolled, so the confirmation is where the Add was pressed; nothing scrolls */
	.added-dock {
		position: fixed;
		bottom: 1rem;
		left: 50%;
		z-index: 50;
		width: max-content;
		max-width: calc(100vw - 2rem);
		transform: translateX(-50%);
		border-radius: var(--radius);
		background: var(--card);
		box-shadow: 0 6px 24px rgb(0 0 0 / 0.18);
	}
	.tag-filter {
		color: var(--brand);
		font-size: 0.9rem;
	}
</style>
