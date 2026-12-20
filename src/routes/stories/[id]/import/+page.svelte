<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { afterNavigate, goto } from '$app/navigation';
	import Shell from '#lib/components/Shell.svelte';
	import StoryRail from '#lib/components/stories/StoryRail.svelte';
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import FormField from '#lib/components/FormField.svelte';
	import CardImport from '#lib/components/characters/CardImport.svelte';
	import { refusalIn, type ImportScope } from '#lib/results/scopes';
	import type { PageProps } from './$types';

	type Candidate = { title: string; body: string; include: boolean };

	/**
	 * Import: pasted or uploaded text and SillyTavern chats are previewed as a review table (include checkboxes), then
	 * committed as chapters (with "Then build the cast from these chapters" the editor then reads them for the cast and the
	 * page goes to the Cast page); a SillyTavern character card becomes a library character in this story's cast (the library's
	 * import, then her sheet).
	 */
	let { data, form }: PageProps = $props();

	/** The candidates under review; null shows the import cards. */
	let review = $state<Candidate[] | null>(null);
	let checked = $state<boolean[]>([]);
	const count = $derived(checked.filter(Boolean).length);

	/**
	 * The refusal shown in one card.
	 * @param scope the card
	 */
	const errorOf = (scope: ImportScope): string | null => refusalIn<ImportScope>(form, scope)?.error ?? null;

	$effect(() => {
		const f = form;
		untrack(() => {
			if (f && 'candidates' in f && f.candidates) {
				review = f.candidates;
				checked = f.candidates.map((c) => c.include);
			} else if (f && 'imported' in f) {
				// the button has shown "Imported N chapters"; the storyline is on the story page, a started cast run on the Cast page
				void goto('castStarted' in f && f.castStarted ? `/stories/${data.story.id}/cast#cast-suggestions` : `/stories/${data.story.id}`);
			}
		});
	});

	// Coming back to this page (e.g. "Back" from an empty preview) shows the import cards again.
	afterNavigate(() => {
		review = null;
	});

	const selectClass = 'dark:bg-input/30 border-input focus-visible:border-ring focus-visible:ring-ring/50 select-native h-9 w-full rounded-md border bg-transparent text-sm outline-none focus-visible:ring-3';
</script>

<svelte:head><title>Import · {data.story.title} · OpenQuire</title></svelte:head>

<Shell section="stories" story={data.story} page={review ? 'Review import' : 'Import'}>
	{#snippet rail()}<StoryRail storyId={data.story.id} current="import" />{/snippet}
	{#snippet center()}
		{#if review}
			<div class="import mx-auto grid max-w-4xl gap-4">
				<div class="page-head"><h1>Review import</h1></div>
				{#if review.length === 0}
					<EmptyState title="Nothing to import was found">
						{#snippet action()}<Button variant="outline" size="sm" href="/stories/{data.story.id}/import">Back</Button>{/snippet}
					</EmptyState>
				{:else}
					<Card.Root size="sm" data-block="import">
						<Card.Content>
							<form method="POST" action="?/commit" use:enhance class="grid gap-4">
								<input type="hidden" name="count" value={review.length} />
								<div class="scroll-box import-table">
									<table class="w-full text-sm">
										<thead>
											<tr>
												<th scope="col">Add</th>
												<th scope="col">Title</th>
												<th scope="col">Start</th>
												<th scope="col" class="text-right">Characters</th>
											</tr>
										</thead>
										<tbody>
											{#each review as c, i (i)}
												<tr>
													<td>
														<input type="checkbox" name="include_{i}" bind:checked={checked[i]} aria-label="Import {c.title}" />
														<input type="hidden" name="body_{i}" value={c.body} />
													</td>
													<td class="font-medium">{c.title}</td>
													<td class="import-start">{c.body.slice(0, 200)}</td>
													<td class="text-right tabular-nums">{c.body.length}</td>
												</tr>
											{/each}
										</tbody>
									</table>
								</div>
								{#if data.canBuildCast}
									<label class="build-cast">
										<input type="checkbox" name="buildCast" value="1" checked />
										<span>
											Then build the cast from these chapters
											<span class="muted build-cast-hint">The editor reads them and proposes the people in them; you choose who to add.</span>
											{#if data.undecidedCast > 0}
												<span class="build-cast-hint build-cast-replaces" data-build-cast-replaces>
													This replaces the {data.undecidedCast === 1 ? '1 suggestion' : `${data.undecidedCast} suggestions`} you have not decided on yet on the Cast page.
												</span>
											{/if}
										</span>
									</label>
								{/if}
								<ErrorSlot error={errorOf('commit')} />
								<div><ActionButton label="Import {count} checked chapters" busyLabel="Importing…" disabled={count === 0} /></div>
							</form>
						</Card.Content>
					</Card.Root>
				{/if}
			</div>
		{:else}
			<div class="import mx-auto grid max-w-3xl gap-4">
				<div class="page-head"><h1>Import</h1></div>
				<Card.Root size="sm" data-block="text">
					<Card.Header><Card.Title>Paste or upload text / Markdown</Card.Title></Card.Header>
					<Card.Content>
						<form method="POST" action="?/preview" enctype="multipart/form-data" use:enhance class="grid gap-4">
							<input type="hidden" name="source" value="text" />
							<ErrorSlot error={errorOf('text')} />
							<FormField id="import-text" name="text" label="Paste text" multiline rows={8} story />
							<FormField id="import-files" name="files" label="or upload .txt / .md files" type="file" accept=".txt,.md,.markdown,text/plain,text/markdown" multiple />
							<div class="form-field grid gap-1.5">
								<label for="import-mode" class="label text-sm font-medium">Chapters</label>
								<select id="import-mode" class={selectClass} name="mode">
									<option value="split">Split at each "# " heading</option>
									<option value="whole">Keep as one chapter</option>
								</select>
							</div>
							<div><ActionButton label="Preview" busyLabel="Reading…" /></div>
						</form>
					</Card.Content>
				</Card.Root>
				<Card.Root size="sm" data-block="chat">
					<Card.Header><Card.Title>SillyTavern chat</Card.Title></Card.Header>
					<Card.Content>
						<form method="POST" action="?/preview" enctype="multipart/form-data" use:enhance class="grid gap-4">
							<input type="hidden" name="source" value="chat" />
							<ErrorSlot error={errorOf('chat')} />
							<FormField id="import-chat" name="files" label="Chat file (.jsonl)" type="file" accept=".jsonl,application/jsonl" required help="Only assistant messages that start with a heading become chapters." />
							<div><ActionButton label="Preview" busyLabel="Reading…" /></div>
						</form>
					</Card.Content>
				</Card.Root>
				<Card.Root size="sm" data-block="card">
					<Card.Header><Card.Title>SillyTavern character card</Card.Title></Card.Header>
					<Card.Content>
						<p class="muted mb-3 text-sm">Adds the card's character to your library and to this story's cast.</p>
						<CardImport action="/characters?/import" storyId={data.story.id} />
					</Card.Content>
				</Card.Root>
			</div>
		{/if}
	{/snippet}
</Shell>

<style>
	.build-cast {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
		font-size: 0.875rem;
	}
	.build-cast-hint {
		display: block;
		font-size: 0.8rem;
	}
	.scroll-box {
		overflow: auto;
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}
	.import-table {
		max-height: 28rem;
	}
	.import-table :is(th, td) {
		padding: 0.4rem 0.6rem;
		text-align: left;
		vertical-align: top;
		border-bottom: 1px solid var(--border);
	}
	.import-table th {
		font-weight: 500;
		color: var(--muted-foreground);
	}
	.import-table th.text-right,
	.import-table td.text-right {
		text-align: right;
	}
	.import-start {
		max-width: 28rem;
		color: var(--muted-foreground);
		font-family: var(--font-story);
		font-size: 0.8125rem;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
</style>
