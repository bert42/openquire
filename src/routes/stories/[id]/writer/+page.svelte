<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import Shell from '#lib/components/Shell.svelte';
	import StoryRail from '#lib/components/stories/StoryRail.svelte';
	import ModelSettingsForm from '#lib/components/settings/ModelSettingsForm.svelte';
	import ConnectionWarning from '#lib/components/settings/ConnectionWarning.svelte';
	import * as Card from '#lib/components/ui/card/index';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import OlderChapters from '#lib/components/stories/OlderChapters.svelte';
	import BannedPhrases from '#lib/components/stories/BannedPhrases.svelte';
	import type { PageProps } from './$types';

	/**
	 * A story's writer settings: the global ones, shown read-only, until the story gets its own (the switch); then the
	 * form, prefilled with a copy of the global values.
	 */
	let { data, form }: PageProps = $props();

	/** True while the switch's post is in flight. */
	let switching = $state(false);
	/** The switch's position: the user's choice at once, the saved state again when the page data changes. */
	let own = $state(untrack(() => data.override !== null));
	$effect(() => {
		const saved = data.override !== null;
		untrack(() => (own = saved));
	});
	const g = $derived(data.global);
	const connName = $derived(data.conns.find((c) => c.id === g.connection_id)?.name ?? null);
	/** A refusal of the own-settings switch; the Older chapters card shows its own (they carry a scope). */
	const switchError = $derived(form && 'error' in form && !('values' in form) && !('scope' in form) ? form : null);
</script>

<svelte:head><title>Writer · {data.story.title} · OpenQuire</title></svelte:head>

<Shell section="stories" story={data.story} page="Writer">
	{#snippet rail()}<StoryRail storyId={data.story.id} current="writer" />{/snippet}
	{#snippet center()}
		<div class="grid gap-4">
			<div class="page-head">
				<h1>Writer</h1>
			</div>
			<ConnectionWarning connection={data.connectionStatus} />
			<OlderChapters standing={data.summaries} {form} />
			<BannedPhrases storyId={data.story.id} value={data.bannedPhrases} />
			<form
				method="POST"
				action="?/override"
				use:enhance={() => {
					switching = true;
					return async ({ update }) => {
						await update({ reset: false });
						switching = false;
					};
				}}
			>
				<label class="switch-row">
					<input type="checkbox" role="switch" name="on" value="1" bind:checked={own} disabled={switching} onchange={(e) => e.currentTarget.form?.requestSubmit()} />
					<span>This story uses its own writer settings</span>
					{#if switching}<span class="muted">Saving…</span>{/if}
				</label>
				<ErrorSlot error={switchError?.error ?? null} link={switchError?.link ?? null} />
			</form>
			{#if data.override}
				<Card.Root size="sm" id="story-writer">
					<Card.Header><Card.Title>Writer settings for this story</Card.Title></Card.Header>
					<Card.Content>
						<ModelSettingsForm
							role="writer"
							settings={data.override}
							conns={data.conns}
							models={data.models}
							warning={data.warning}
							result={form && ('values' in form || 'notice' in form) ? form : null}
							action="?/save"
							modelsUrl="/stories/{data.story.id}/writer/models"
						/>
					</Card.Content>
				</Card.Root>
			{:else}
				<Card.Root size="sm" id="global-writer">
					<Card.Header><Card.Title>Global writer settings</Card.Title></Card.Header>
					<Card.Content class="grid gap-3">
						<dl class="values">
							<dt>Connection</dt><dd>{connName ?? '(none)'}</dd>
							<dt>Model</dt><dd>{g.model ?? '(none)'}</dd>
							<dt>Temperature</dt><dd>{g.temperature}</dd>
							<dt>Max output tokens</dt><dd>{g.max_tokens}</dd>
							<dt>Reasoning effort</dt><dd>{g.reasoning_effort}</dd>
							<dt>Context length</dt><dd>{g.context_length ?? '(not set)'}</dd>
							<dt>Writer prompt</dt><dd class="story-text prompt">{g.prompt}</dd>
						</dl>
						<p class="muted"><a href="/settings/writer">Change the global writer settings</a></p>
					</Card.Content>
				</Card.Root>
			{/if}
		</div>
	{/snippet}
</Shell>

<style>
	.switch-row {
		display: inline-flex;
		align-items: center;
		gap: 0.6rem;
		cursor: pointer;
	}
	.values {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.35rem 1rem;
		margin: 0;
	}
	.values dt {
		color: var(--muted-foreground);
	}
	.values dd {
		margin: 0;
	}
	.prompt {
		white-space: pre-wrap;
	}
</style>
