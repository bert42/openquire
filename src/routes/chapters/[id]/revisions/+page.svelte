<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import Shell from '#lib/components/Shell.svelte';
	import { Badge } from '#lib/components/ui/badge/index';
	import { Button } from '#lib/components/ui/button/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import Markdown from '#lib/components/Markdown.svelte';
	import Storyline from '#lib/components/storyline/Storyline.svelte';
	import When from '#lib/components/When.svelte';
	import type { PageProps } from './$types';

	/** A chapter's revision timeline (newest first): kind, time, the text, and a confirmed restore per revision. */
	let { data, form }: PageProps = $props();

	/** The refusal of a restore; a storyline refusal (scoped) shows in the storyline instead. */
	const refusal = $derived.by(() => {
		const f = form as { error?: string; scope?: string } | null;
		return f?.error && !f.scope ? f.error : null;
	});

	// A restored revision is the chapter's text now: show it (the button has shown "Revision restored").
	$effect(() => {
		if (form && 'restored' in form) void goto(`/chapters/${data.chapter.id}`);
	});
</script>

<svelte:head><title>Revisions of {data.chapter.title} · OpenQuire</title></svelte:head>

<Shell section="stories" story={data.story} page={`${data.chapter.title} › Revisions`}>
	{#snippet left()}<Button variant="outline" size="sm" class="w-full" href="/stories/{data.story.id}">← {data.story.title}</Button>{/snippet}
	{#snippet center()}
		<div class="revisions-page grid gap-4" data-block="revisions">
			<div class="page-head">
				<h1>Revisions of {data.chapter.title}</h1>
				<Button variant="ghost" size="sm" href="/chapters/{data.chapter.id}">← Back to chapter</Button>
			</div>
			<ErrorSlot error={refusal} />
			<ol class="timeline">
				{#each data.revisions as r (r.id)}
					<li>
						<div class="timeline-head">
							<Badge variant="secondary">{r.kind}</Badge>
							<When at={r.createdAt} />
							<form class="timeline-restore" method="POST" action="?/restore" use:enhance>
								<input type="hidden" name="revision" value={r.id} />
								<ActionButton
									variant="outline"
									label="Restore this text"
									busyLabel="Restoring…"
									confirm={`Restore this version of "${data.chapter.title}"? The current text is kept as a revision.`}
									confirmLabel="Restore"
								/>
							</form>
						</div>
						<details>
							<summary>{r.title}</summary>
							<Markdown html={r.html} class="chapter-text" />
						</details>
					</li>
				{/each}
			</ol>
		</div>
	{/snippet}
	{#snippet right()}<Storyline storyId={data.story.id} chapters={data.chapters} currentId={data.chapter.id} />{/snippet}
</Shell>

<style>
	.timeline {
		margin: 0;
		padding: 0 0 0 1.25rem;
		list-style: none;
		border-left: 2px solid var(--border);
	}
	.timeline > li {
		position: relative;
		padding: 0 0 1.25rem 1rem;
	}
	.timeline > li::before {
		content: '';
		position: absolute;
		left: -1.25rem;
		top: 0.55rem;
		width: 0.55rem;
		height: 0.55rem;
		margin-left: -0.3rem;
		border-radius: 999px;
		background: var(--brand);
	}
	.timeline-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
		font-size: 0.8125rem;
	}
	.timeline-head :global(time) {
		color: var(--muted-foreground);
	}
	.timeline-restore {
		margin-left: auto;
	}
	details {
		margin-top: 0.35rem;
	}
	summary {
		cursor: pointer;
		font-family: var(--font-story);
	}
	details[open] :global(.chapter-text) {
		margin-top: 0.75rem;
		padding: 0.75rem 1rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
	}
</style>
