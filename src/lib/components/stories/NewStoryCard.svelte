<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import * as Card from '#lib/components/ui/card/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import Portrait from '#lib/components/characters/Portrait.svelte';
	import { nameKey } from '#lib/text/same-name';
	import type { LibraryPick, NewStoryForm } from './types';

	/**
	 * The new-story form in a centred card (the new-story page, mockup 4): Title, then "Who is in it?" with the library as
	 * toggle chips (checkboxes named `characters`) and **+ New character**, which adds a named chip, selected
	 * (checkboxes named `newCharacter`). It posts to the page's own `?/create` action; a refusal shows above the fields
	 * and the title and the selection stay. preselected (library ids, from `?cast=`) start picked.
	 */
	let { title, form, library, preselected = [] }: { title: string; form: NewStoryForm | undefined; library: LibraryPick[]; preselected?: number[] } = $props();

	// Typed and picked values come back with a refusal; otherwise the title starts empty and the preselected are picked.
	let titleText = $state('');
	let picked = $state<string[]>(untrack(() => preselected.map(String)));
	let newNames = $state<string[]>([]);
	let newPicked = $state<string[]>([]);
	$effect(() => {
		const v = form?.values;
		if (v) {
			titleText = v.title;
			picked = [...v.characters];
			newNames = untrack(() => [...new Set([...newNames, ...v.newCharacter])]);
			newPicked = [...v.newCharacter];
		}
	});

	// The page is this form: the title box takes the cursor, so a title can be typed at once.
	onMount(() => document.getElementById('new-title')?.focus());

	let adding = $state(false);
	let newName = $state('');
	let nameInput = $state<HTMLInputElement | null>(null);

	/** Opens the name box of + New character and focuses it. */
	function startAdding(): void {
		adding = true;
		queueMicrotask(() => nameInput?.focus());
	}

	/** Adds the typed name as a selected chip (a name already added, in any case and spacing, is selected again, not added twice). */
	function addName(): void {
		const name = newName.trim();
		if (!name) return;
		const known = newNames.find((n) => nameKey(n) === nameKey(name));
		const chip = known ?? name;
		if (!known) newNames = [...newNames, name];
		if (!newPicked.includes(chip)) newPicked = [...newPicked, chip];
		newName = '';
		adding = false;
	}

	/**
	 * Keys in the name box: Enter adds (and never submits the story form), Escape closes it.
	 * @param e the key event
	 */
	function onNameKey(e: KeyboardEvent): void {
		if (e.key === 'Enter') {
			e.preventDefault();
			addName();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			newName = '';
			adding = false;
		}
	}
</script>

<div class="centered-card">
	<Card.Root size="sm" data-guide="story">
		<Card.Header><Card.Title role="heading" aria-level={2}>{title}</Card.Title></Card.Header>
		<Card.Content>
			<form method="POST" action="?/create" use:enhance class="new-story grid gap-4">
				<ErrorSlot error={form?.error ?? null} />
				<FormField id="new-title" name="title" label="Title" bind:value={titleText} required />
				<fieldset class="who grid gap-1.5" aria-describedby="who-help">
					<legend class="label">Who is in it?</legend>
					<div class="who-chips">
						{#each library as c (c.id)}
							<label class="who-chip">
								<input type="checkbox" class="sr-only" name="characters" value={String(c.id)} bind:group={picked} />
								<span aria-hidden="true" class="who-dot"><Portrait id={c.id} name={c.name} version={c.pictureVersion} size="xs" /></span>
								<span>{c.name}</span>
								<span aria-hidden="true" class="who-tick">✓</span>
							</label>
						{/each}
						{#each newNames as name (name)}
							<label class="who-chip who-new">
								<input type="checkbox" class="sr-only" name="newCharacter" value={name} bind:group={newPicked} />
								<span aria-hidden="true" class="who-dot who-dot-new">{name.charAt(0).toUpperCase()}</span>
								<span>{name}</span>
								<span aria-hidden="true" class="who-tick">✓</span>
							</label>
						{/each}
						{#if adding}
							<span class="who-add">
								<input bind:this={nameInput} bind:value={newName} onkeydown={onNameKey} class="who-name" placeholder="Name" aria-label="New character name" />
								<button type="button" class="who-button" onclick={addName}>Add</button>
							</span>
						{:else}
							<button type="button" class="who-button" onclick={startAdding}>+ New character</button>
						{/if}
					</div>
					<p id="who-help" class="muted text-sm">Pick any number, or none and add them later.</p>
				</fieldset>
				<div><ActionButton label="Create story" busyLabel="Creating…" /></div>
			</form>
		</Card.Content>
	</Card.Root>
</div>

<style>
	.who {
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}
	.who legend {
		margin-bottom: 0.375rem;
	}
	.who-chips {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
	}
	.who-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.15rem 0.7rem 0.15rem 0.2rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--card);
		font-size: 0.875rem;
		cursor: pointer;
		user-select: none;
	}
	.who-chip:hover {
		border-color: var(--brand);
	}
	.who-chip:has(input:focus-visible) {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.who-chip:has(input:checked) {
		border-color: var(--brand);
		background: color-mix(in srgb, var(--brand) 12%, var(--card));
		font-weight: 600;
	}
	.who-tick {
		display: none;
		color: var(--brand);
	}
	.who-chip:has(input:checked) .who-tick {
		display: inline;
	}
	.who-dot {
		display: inline-flex;
	}
	.who-dot-new {
		width: 1.4rem;
		height: 1.4rem;
		align-items: center;
		justify-content: center;
		border-radius: 50%;
		background: var(--muted);
		color: var(--muted-foreground);
		font-size: 0.7rem;
		font-weight: 600;
	}
	.who-add {
		display: inline-flex;
		gap: 0.35rem;
	}
	.who-name {
		width: 10rem;
		padding: 0.25rem 0.55rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--background);
		font-size: 0.875rem;
	}
	.who-button {
		padding: 0.25rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
		font-size: 0.875rem;
	}
	.who-button:hover,
	.who-button:focus-visible {
		border-color: var(--brand);
	}
</style>
