<script lang="ts">
	import { enhance } from '$app/forms';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import ModelActivity from '#lib/components/ModelActivity.svelte';
	import ModelMark from '#lib/components/ModelMark.svelte';
	import { MODEL_CALL_TEXT } from '#lib/client/model-calls.svelte';
	import FindingCard from '#lib/components/review/FindingCard.svelte';
	import SuggestionCard from '#lib/components/notes/SuggestionCard.svelte';
	import ConnectionCard from '#lib/components/settings/ConnectionCard.svelte';
	import StatusPill from '#lib/components/settings/StatusPill.svelte';
	import type { MaskedConnection } from '#lib/server/data';
	import { autogrow } from '#lib/client/autogrow';
	import type { FindingView, SuggestionView } from '#lib/server/data';

	/**
	 * Feedback kit demo for the e2e suite: autosave fields, action buttons in each outcome, an error slot, a button and
	 * a link marked as calling the model, and the model activity indicator idle and busy.
	 */
	let { data, form } = $props();

	const LONG = Array.from({ length: 80 }, (_, i) => `Line ${i + 1}: the tide came in over the causeway again.`).join('\n');
	let clicks = $state(0);
	let external = $state(false);

	/** A sample finding for the card gallery. */
	const sample = (over: Partial<FindingView>): FindingView => ({
		id: 0,
		n: 1,
		paragraph: 1,
		quote: 'Ewan reached up and wiped the salt from his eyes.',
		located: true,
		category: 'physical_state',
		confidence: 'sure',
		title: 'His hands are bound',
		explanation: 'Paragraph 1 has his hands tied behind him, so he cannot reach up.',
		patch: 'Ewan bent his head to his shoulder and wiped the salt from his eyes.',
		state: 'open',
		outdated: false,
		...over
	});
	/** The finding card in each of its states. */
	const CARDS: { label: string; finding: FindingView; open?: boolean; showQuote?: boolean; refusal?: { error: string } }[] = [
		{ label: 'collapsed', finding: sample({ id: 9001 }) },
		{ label: 'open, with a patch', finding: sample({ id: 9002, n: 2 }), open: true },
		{ label: 'possible', finding: sample({ id: 9009, n: 9, category: 'voice', confidence: 'possible', title: 'A boudoir, here?', explanation: 'The room has been clinical so far; this may be deliberate.' }) },
		{ label: 'open, no patch', finding: sample({ id: 9003, n: 3, category: 'count', title: 'Two men, not three', quote: 'All three of them', explanation: 'Only two men came up the stair with him.', patch: null }), open: true },
		{ label: 'quote not found', finding: sample({ id: 9004, n: 4, category: 'continuity', title: 'The oil can was emptied', quote: 'the oil can was half empty', located: false }), showQuote: true },
		{ label: 'outdated', finding: sample({ id: 9005, n: 5, category: 'voice', title: 'Modern slang', located: false, outdated: true }), showQuote: true },
		{ label: 'fixed', finding: sample({ id: 9006, n: 6, state: 'fixed', located: false }) },
		{ label: 'kept', finding: sample({ id: 9007, n: 7, category: 'other', title: 'A long sentence', state: 'kept' }), showQuote: true },
		{ label: 'refused', finding: sample({ id: 9008, n: 8 }), refusal: { error: 'This finding is gone; reload the page' } }
	];
	let openCard = $state<number | null>(null);

	/** A sample suggestion for the notes card gallery. */
	const suggestion = (over: Partial<SuggestionView>): SuggestionView => ({
		id: 1,
		n: 1,
		op: 'replace',
		section: 'PEOPLE',
		old: '- Mara: the keeper',
		next: '- Mara: the keeper of the light',
		reason: 'She keeps the light now.',
		state: 'pending',
		applicable: true,
		...over,
	});
	/** The suggestion card in each of its states. */
	const SUGGESTIONS: { label: string; suggestion: SuggestionView; where?: string; editing?: boolean; refusal?: { error: string } }[] = [
		{ label: 'add, pending', suggestion: suggestion({ id: 9101, op: 'add', section: 'SETTING', old: '', next: '- the causeway is under water at high tide', reason: 'The tide covers it.' }), where: 'under SETTING' },
		{ label: 'replace, editing', suggestion: suggestion({ id: 9102 }), editing: true },
		{ label: 'remove, pending', suggestion: suggestion({ id: 9103, op: 'remove', next: '', reason: 'The tide belongs in setting.' }) },
		{ label: 'line no longer in the notes', suggestion: suggestion({ id: 9104, applicable: false }) },
		{ label: 'applied', suggestion: suggestion({ id: 9105, state: 'applied' }) },
		{ label: 'skipped', suggestion: suggestion({ id: 9106, state: 'skipped' }) },
		{ label: 'refused', suggestion: suggestion({ id: 9107 }), refusal: { error: 'This line is no longer in the notes.' } }
	];

	/** A saved connection in each status, for the pill and card gallery. */
	const connectionRow = (over: Partial<MaskedConnection>): MaskedConnection => ({
		id: 1,
		name: 'Mock',
		base_url: 'http://127.0.0.1:4398/v1',
		api_key_env: null,
		timeout_ms: 120000,
		extra_headers: '{}',
		maskedKey: 'sk-tes…6789',
		test_status: 'works',
		tested_at: new Date().toISOString(),
		model_count: 312,
		test_error: null,
		...over,
	});
	const CONNECTION_STATES: { label: string; row: MaskedConnection }[] = [
		{ label: 'works', row: connectionRow({}) },
		{
			label: 'failing',
			row: connectionRow({ name: 'Dead server', test_status: 'failing', model_count: null, test_error: 'mock: no auth credentials found\nThe key was refused. Check that it is complete and still valid.' }),
		},
		{ label: 'not tested', row: connectionRow({ name: 'Fresh', test_status: null, tested_at: null, model_count: null }) },
	];

	/** Resolves after ms with the given outcome. */
	const after = <T,>(ms: number, outcome: T) => new Promise<T>((resolve) => setTimeout(() => resolve(outcome), ms));
</script>

<svelte:head><title>Feedback kit · OpenQuire</title></svelte:head>

<div class="mx-auto grid max-w-2xl gap-6 p-6" id="kit" data-story-id={data.storyId} data-archived-thread-id={data.archivedThreadId} data-origin={data.origin}>
	<section data-block="notes">
		<AutosaveField url="/api/stories/{data.storyId}/autosave" field="notes" value={data.notes} label="Story notes" multiline story autogrow id="notes" />
	</section>

	<section data-block="archived">
		<AutosaveField url="/api/threads/{data.archivedThreadId}/autosave" field="question" value="" label="Archived question" multiline rows={3} id="archived-question" />
	</section>

	<section data-block="long">
		<label for="long" class="text-sm font-medium">Long text</label>
		<textarea id="long" class="story-text w-full rounded-lg border p-2" use:autogrow>{LONG}</textarea>
	</section>

	<section data-block="finding-cards" class="grid gap-3">
		<h2 class="text-sm font-medium">Finding cards</h2>
		{#each CARDS as c (c.finding.id)}
			<div class="grid gap-1">
				<span class="muted">{c.label}</span>
				<FindingCard finding={c.finding} open={c.open || openCard === c.finding.id} showQuote={c.showQuote} refusal={c.refusal} onopen={() => (openCard = c.finding.id)} />
			</div>
		{/each}
	</section>

	<section data-block="suggestion-cards" class="grid gap-3">
		<h2 class="text-sm font-medium">Notes suggestion cards</h2>
		{#each SUGGESTIONS as c (c.suggestion.id)}
			<div class="grid gap-1">
				<span class="muted">{c.label}</span>
				<SuggestionCard suggestion={c.suggestion} where={c.where ?? ''} refusal={c.refusal} editingInitially={c.editing} />
			</div>
		{/each}
	</section>

	<section data-block="connections" class="grid gap-3">
		<h2 class="text-sm font-medium">Connection status and cards</h2>
		<div class="flex flex-wrap items-center gap-3">
			{#each CONNECTION_STATES as state (state.label)}
				<StatusPill status={state.row.test_status} testedAt={state.row.tested_at} modelCount={state.row.model_count} />
				<span class="muted">{state.label}</span>
			{/each}
		</div>
		{#each CONNECTION_STATES as state (state.label)}
			<ConnectionCard row={state.row} form={null} />
		{/each}
	</section>

	<section data-block="buttons" class="grid gap-3">
		<form method="POST" action="?/slow" use:enhance class="flex flex-wrap gap-2">
			<ActionButton id="slow" label="Slow OK" busyLabel="Working…" />
			<ActionButton id="refuse" label="Refused" busyLabel="Trying…" variant="outline" formaction="?/refuse" />
		</form>
		<ErrorSlot error={form?.error} link={form?.link} />
		<div class="flex flex-wrap gap-2">
			<ActionButton id="click-fail" label="Click fails" busyLabel="Failing…" variant="destructive" onclick={() => after(400, 'fail' as const)} />
			<ActionButton
				id="confirmed"
				label="Confirmed ({clicks})"
				busyLabel="Running…"
				variant="accent"
				confirm="Really run it?"
				onclick={async () => {
					clicks++;
					return 'ok';
				}}
			/>
			<ActionButton id="external" label="External" busyLabel="Streaming…" variant="ghost" busy={external} onclick={async () => {}} />
			<label class="text-sm"><input type="checkbox" id="external-busy" bind:checked={external} /> busy from outside</label>
		</div>
	</section>

	<section data-block="model" class="grid gap-3">
		<h2 class="text-sm font-medium">Model calls</h2>
		<div class="flex flex-wrap items-center gap-3">
			<ActionButton id="model-call" label="Ask the model" busyLabel="Asking…" model onclick={() => after(600, 'ok' as const)} />
			<a href="#model-activity-busy" class="inline-flex items-center gap-1 text-sm" aria-describedby="kit-mark-text"><ModelMark />A marked link</a>
			<span id="kit-mark-text" hidden>{MODEL_CALL_TEXT}</span>
		</div>
		<div class="flex flex-wrap items-center gap-4" id="model-activity-states">
			<span id="model-activity-idle"><ModelActivity fixed={{ live: [] }} /></span>
			<span id="model-activity-waiting"><ModelActivity fixed={{ live: [], waiting: true }} /></span>
			<span id="model-activity-busy">
				<ModelActivity
					fixed={{
						live: [
							{ id: 2, kind: 'draft', href: '#model-activity-busy' },
							{ id: 1, kind: 'check', href: '#model-activity-busy' }
						]
					}}
				/>
			</span>
		</div>
	</section>
</div>
