<script lang="ts">
	import { enhance } from '$app/forms';
	import Shell from '#lib/components/Shell.svelte';
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import Storyline from '#lib/components/storyline/Storyline.svelte';
	import When from '#lib/components/When.svelte';
	import { refusalIn, type TrashScope } from '#lib/results/scopes';
	import type { PageProps } from './$types';

	/** A story's trash: deleted chapters, each with Restore (it comes back at the end of the storyline). */
	let { data, form }: PageProps = $props();
</script>

<svelte:head><title>Trash · {data.story.title} · OpenQuire</title></svelte:head>

<Shell section="stories" story={data.story} page="Trash">
	{#snippet left()}<Button variant="outline" size="sm" class="w-full" href="/stories/{data.story.id}">← {data.story.title}</Button>{/snippet}
	{#snippet center()}
		<div class="grid gap-4">
			<div class="page-head"><h1>Trash</h1></div>
			<Card.Root size="sm">
				<Card.Content class="grid gap-2">
					<ErrorSlot error={refusalIn<TrashScope>(form, 'trash')?.error ?? null} />
					{#if data.trashed.length === 0}
						<EmptyState title="The trash is empty" hint="Deleted chapters wait here until you restore them." />
					{:else}
						<ul class="trash-items">
							{#each data.trashed as c (c.id)}
								<li>
									<span class="trash-title">{c.title}</span>
									<span class="muted">deleted <When at={c.deletedAt} /></span>
									<form method="POST" action="?/restore" use:enhance>
										<input type="hidden" name="id" value={c.id} />
										<ActionButton variant="outline" label="Restore" busyLabel="Restoring…" />
									</form>
								</li>
							{/each}
						</ul>
					{/if}
				</Card.Content>
			</Card.Root>
		</div>
	{/snippet}
	{#snippet right()}<Storyline storyId={data.story.id} chapters={data.chapters} currentId={data.latestId} />{/snippet}
</Shell>

<style>
	.trash-items {
		margin: 0;
		padding: 0;
		list-style: none;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}
	.trash-items > li {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}
	.trash-title {
		flex: 1;
		min-width: 0;
		font-family: var(--font-story);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
