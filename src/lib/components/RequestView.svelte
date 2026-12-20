<script lang="ts">
	import * as Card from '#lib/components/ui/card/index';
	import { Badge } from '#lib/components/ui/badge/index';
	import type { RequestView } from '#lib/server/request-view';

	/**
	 * "What was sent": the request parameters, one card per message (role badge, content verbatim), size and usage.
	 * Shown on its own page and inside a brainstorm answer or a draft card.
	 */
	let { view }: { view: RequestView } = $props();

	/** The badge look per role: system stands out, user is the default, the co-author's own turns are soft. */
	const ROLE_BADGE = {
		system: { variant: 'default', class: 'bg-brand text-white' },
		user: { variant: 'default', class: '' },
		assistant: { variant: 'secondary', class: '' },
	} as const;
</script>

<div class="what-was-sent mx-auto grid max-w-3xl gap-4">
	<div class="page-head">
		<h1>What was sent</h1>
	</div>
	{#if view.clearedText}
		<p class="sent-cleared">{view.clearedText}</p>
	{:else}
	<Card.Root size="sm">
		<Card.Header><Card.Title>Request</Card.Title></Card.Header>
		<Card.Content>
			<dl class="sent-params">
				<dt>Model</dt>
				<dd>{view.model}</dd>
				<dt>Temperature</dt>
				<dd>{view.temperature}</dd>
				<dt>Max tokens</dt>
				<dd>{view.maxTokens}</dd>
				<dt>Reasoning effort</dt>
				<dd>{view.reasoning}</dd>
			</dl>
		</Card.Content>
	</Card.Root>
	{#each view.messages as m, i (i)}
		<Card.Root size="sm" data-role={m.role}>
			<Card.Header>
				<Card.Title class="flex items-center gap-2">
					<Badge variant={ROLE_BADGE[m.role].variant} class={ROLE_BADGE[m.role].class}>{m.role}</Badge>
				</Card.Title>
			</Card.Header>
			<Card.Content><pre class="sent-pre">{m.content}</pre></Card.Content>
		</Card.Root>
	{/each}
	{/if}
	<footer class="sent-footer muted">
		{#if !view.clearedText}<p>Estimated prompt size: ~{view.estimate} tokens</p>{/if}
		<p>{view.usage}</p>
	</footer>
</div>

<style>
	.sent-params {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.25rem 1rem;
		margin: 0;
		font-size: 0.875rem;
	}
	.sent-params dt {
		color: var(--muted-foreground);
	}
	.sent-params dd {
		margin: 0;
	}
	.sent-pre {
		margin: 0;
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		font-size: 0.8125rem;
		line-height: 1.5;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.sent-footer p {
		margin: 0.15rem 0;
	}
</style>
