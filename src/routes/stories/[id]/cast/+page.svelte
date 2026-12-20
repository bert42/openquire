<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { afterNavigate } from '$app/navigation';
	import Shell from '#lib/components/Shell.svelte';
	import StoryRail from '#lib/components/stories/StoryRail.svelte';
	import CastTabs from '#lib/components/cast/CastTabs.svelte';
	import CastChips from '#lib/components/cast/CastChips.svelte';
	import CastPicker from '#lib/components/cast/CastPicker.svelte';
	import CastMember from '#lib/components/cast/CastMember.svelte';
	import CastSuggestions from '#lib/components/cast/CastSuggestions.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import { Button } from '#lib/components/ui/button/index';
	import { refusalIn, type CastScope } from '#lib/results/scopes';
	import type { PageProps } from './$types';

	/**
	 * A story's cast (mockup 3): the members as chips with Add from library, the point of view for the story, and the
	 * selected member's panel (her sheet, what this story adds to her, Remove from story), and under them the editor's
	 * suggestions from the chapters.
	 */
	let { data, form }: PageProps = $props();

	const members = $derived(data.cast.members);
	const member = $derived(members.find((m) => m.characterId === data.selected) ?? null);
	/**
	 * The refusal shown in one block, if the last action's was that block's.
	 * @param scope the block
	 */
	const errorOf = (scope: CastScope): string | null => refusalIn<CastScope>(form, scope)?.error ?? null;

	/** The picker is open; `?add=1` opens it on arrival. A later navigation (a member added, another chip) closes it. */
	let picking = $state(untrack(() => data.openPicker));
	let firstNavigation = true;
	afterNavigate(() => {
		if (firstNavigation) {
			firstNavigation = false;
			return;
		}
		picking = false;
	});

	/** The chosen point of view ('narrator' or a member's id): the user's choice at once, the saved one when the data changes. */
	let pov = $state(untrack(() => (data.cast.pov === null ? 'narrator' : String(data.cast.pov))));
	$effect(() => {
		const saved = data.cast.pov === null ? 'narrator' : String(data.cast.pov);
		untrack(() => (pov = saved));
	});
	/** The last point-of-view change was saved; cleared when the next one starts. */
	let povSaved = $state(false);

	/**
	 * Bumped after a suggestion's Apply, Apply all or Restore (never a Skip, which writes nothing): the member panel reads
	 * her text once when it mounts, so it is mounted again to show what was written.
	 */
	let textVersion = $state(0);
	/** The selected member's panel: its pending typing is saved before an apply or restore goes out. */
	let memberPanel = $state<ReturnType<typeof CastMember> | undefined>();
	/**
	 * An Apply, Apply all or Restore is out: the panel's In this story takes no typing, so nothing typed meanwhile (on
	 * the old text) is saved over the result when the panel is mounted again.
	 */
	let writing = $state(false);

	/** Before an apply or restore: hold the panel and save its pending typing; false (and released) when that failed. */
	async function beforeWrite(): Promise<boolean> {
		writing = true;
		const saved = (await memberPanel?.flush()) ?? true;
		if (!saved) writing = false;
		return saved;
	}

	/**
	 * After an apply or restore came back: mount the panel again when it succeeded, and release it.
	 * @param changed it succeeded, so a text may have changed
	 */
	function afterWrite(changed: boolean): void {
		if (changed) textVersion++;
		writing = false;
	}
</script>

<svelte:head><title>Cast · {data.story.title} · OpenQuire</title></svelte:head>

<Shell section="stories" story={data.story} page="Cast">
	{#snippet rail()}<StoryRail storyId={data.story.id} current="cast" />{/snippet}
	{#snippet center()}
		<div class="grid gap-4">
			<CastTabs storyId={data.story.id} current="cast" />
			<div class="page-head">
				<h1>Cast</h1>
			</div>
			<div class="cast-layout">
				<section class="cast-panel grid content-start gap-4" data-block="cast">
					<div class="flex flex-wrap items-center gap-2">
						{#if members.length === 0}
							<p class="muted text-sm">No cast yet. Add someone from your library, or a new character.</p>
						{:else}
							<CastChips storyId={data.story.id} {members} selected={data.selected} />
						{/if}
						<Button variant="outline" size="sm" aria-expanded={picking} onclick={() => (picking = !picking)}>+ Add from library</Button>
					</div>
					{#if picking}
						<CastPicker candidates={data.candidates} error={errorOf('picker')} name={refusalIn<CastScope, { name: string }>(form, 'picker')?.name ?? ''} />
					{/if}
					<form
						method="POST"
						action="?/pov"
						class="pov"
						data-block="pov"
						use:enhance={() => {
							povSaved = false;
							return async ({ result, update }) => {
								await update({ reset: false });
								povSaved = result.type === 'success';
							};
						}}
					>
						<fieldset class="grid gap-2">
							<legend class="label">Point of view for this story</legend>
							<div class="pov-options">
								<label class="pov-option">
									<input type="radio" name="pov" value="narrator" bind:group={pov} onchange={(e) => e.currentTarget.form?.requestSubmit()} />
									Narrator
								</label>
								{#each members as m (m.characterId)}
									<label class="pov-option">
										<input type="radio" name="pov" value={String(m.characterId)} bind:group={pov} onchange={(e) => e.currentTarget.form?.requestSubmit()} />
										{m.name}
									</label>
								{/each}
							</div>
						</fieldset>
						<span class="pov-saved muted" aria-live="polite">{povSaved ? '✓ saved' : ''}</span>
						<ErrorSlot error={errorOf('pov')} />
					</form>
				</section>
				<section class="cast-panel">
					{#if member}
						{#key `${member.characterId}:${textVersion}`}
							<CastMember bind:this={memberPanel} storyId={data.story.id} {member} held={writing} />
						{/key}
						<ErrorSlot error={errorOf('member')} />
					{:else}
						<p class="muted text-sm">Add someone to the cast to see what this story adds to them.</p>
					{/if}
				</section>
			</div>
			<CastSuggestions view={data.castSuggestions} storyId={data.story.id} memberIds={members.map((m) => m.characterId)} {form} {beforeWrite} {afterWrite} />
		</div>
	{/snippet}
</Shell>

<style>
	.cast-layout {
		display: grid;
		gap: 1rem;
		grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr));
		align-items: start;
	}
	.cast-panel {
		padding: 1rem;
		border: 1px solid var(--border);
		border-radius: calc(var(--radius) + 2px);
		background: var(--card);
	}
	.pov fieldset {
		margin: 0;
		padding: 0;
		border: 0;
	}
	.pov-options {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.pov-option {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0.25rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		font-size: 0.875rem;
		cursor: pointer;
	}
	.pov-option:has(input:checked) {
		border-color: var(--foreground);
		background: var(--foreground);
		color: var(--background);
	}
	.pov-saved {
		font-size: 0.8rem;
	}
</style>
