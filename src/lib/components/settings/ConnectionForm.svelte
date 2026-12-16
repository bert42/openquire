<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { Input } from '#lib/components/ui/input/index';
	import { Textarea } from '#lib/components/ui/textarea/index';
	import { Label } from '#lib/components/ui/label/index';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import ErrorSlot from '#lib/components/ErrorSlot.svelte';
	import ProviderPicker from './ProviderPicker.svelte';
	import { defaultName, providersFor, type LocalId, type Provider, type ProviderId } from '#lib/connections/providers';
	import type { MaskedConnection } from '#lib/server/data';
	import type { ConnectionDraft } from './types';
	import { submitting } from '#lib/client/results.svelte';

	/**
	 * The add/edit form of one connection. Add starts with the provider choice, which fills the name and address and
	 * shows one help line; edit opens the same fields without it. Two links swap the API key for an environment
	 * variable's name and back; Local server hides the key (with its own reveal link). Advanced holds the timeout and
	 * extra headers. One button saves and tests. A refusal shows above the fields; what was typed stays. In hosted mode
	 * there is no Local server choice and no environment-variable link: a key is typed or left out.
	 */
	let {
		draft,
		row = null,
		error = null,
		mode = 'add',
		names = [],
		hosted = false,
	}: {
		draft: ConnectionDraft;
		row?: MaskedConnection | null;
		error?: string | null;
		mode?: 'add' | 'edit';
		/** The names already in use, for the default provider name. */
		names?: string[];
		/** Hosted mode: no Local server choice and no key from an environment variable. */
		hosted?: boolean;
	} = $props();

	const p = $derived(draft.id === undefined ? 'new' : String(draft.id));

	// The draft seeds the boxes once; what is typed after that stays, including across a refused save.
	let name = $state(untrack(() => draft.name));
	let baseUrl = $state(untrack(() => draft.baseUrl));
	let apiKey = $state('');
	let apiKeyEnv = $state(untrack(() => draft.apiKeyEnv));
	let timeoutMs = $state(untrack(() => draft.timeoutMs));
	let extraHeaders = $state(untrack(() => draft.extraHeaders));

	let provider = $state<ProviderId | null>(null);
	let providerInfo = $state<Provider | null>(null);
	let local = $state<LocalId>('ollama');
	let envMode = $state(untrack(() => !hosted && Boolean(draft.apiKeyEnv)));
	/** The Local server's key field, revealed by its link. */
	let keyShown = $state(false);

	const fieldsShown = $derived(mode === 'edit' || provider !== null);
	const keySection = $derived(mode === 'edit' || provider !== 'local' || keyShown);

	/**
	 * Choosing a provider fills the name (the provider's, or " 2" when taken) and the address.
	 * @param chosen the provider button pressed
	 */
	function choose(chosen: Provider): void {
		provider = chosen.id;
		providerInfo = chosen;
		if (chosen.id === 'local') {
			const server = chosen.servers!.find((s) => s.id === local)!;
			name = defaultName(server.label, names);
			baseUrl = server.baseUrl;
			return;
		}
		name = defaultName(chosen.label, names);
		baseUrl = chosen.baseUrl;
	}

	/**
	 * Choosing a local server fills its name and address.
	 * @param server Ollama or LM Studio
	 */
	function chooseLocal(server: { id: LocalId; label: string; baseUrl: string }): void {
		local = server.id;
		name = defaultName(server.label, names);
		baseUrl = server.baseUrl;
	}
</script>

<form
	method="POST"
	action="?/save"
	use:enhance={submitting({
		// A save that went through clears the typed key from the page; a refusal keeps it.
		after: (result) => {
			if (result.type === 'success' && (result.data as { ok?: boolean } | null)?.ok) apiKey = '';
		}
	})}
	class="conn-form grid gap-4"
>
	{#if draft.id !== undefined}<input type="hidden" name="id" value={draft.id} />{/if}
	<ErrorSlot {error} />
	{#if mode === 'add'}
		<div class="grid gap-2">
			<span class="text-sm font-medium">Provider</span>
			<ProviderPicker bind:value={provider} bind:local providers={providersFor(hosted)} onchoose={choose} onlocal={chooseLocal} />
		</div>
	{/if}
	{#if providerInfo}
		<p class="provider-help muted" aria-live="polite">
			{providerInfo.help}{#if providerInfo.link}{' '}
				<a href={providerInfo.link.href} target="_blank" rel="noreferrer">{providerInfo.link.label}</a>.{/if}
		</p>
	{/if}
	{#if fieldsShown}
		<div class="grid gap-1.5">
			<Label for="conn-{p}-name">Name</Label>
			<Input id="conn-{p}-name" name="name" bind:value={name} required />
		</div>
		<div class="grid gap-1.5">
			<Label for="conn-{p}-url">Base URL</Label>
			<Input id="conn-{p}-url" name="baseUrl" bind:value={baseUrl} placeholder="https://openrouter.ai/api/v1" required />
		</div>
		{#if !keySection}
			<p class="muted text-sm">
				<button type="button" class="link-button" onclick={() => (keyShown = true)}>This server needs a key</button>
			</p>
		{:else if envMode}
			<div class="grid gap-1.5">
				<Label for="conn-{p}-env">Environment variable name</Label>
				<Input id="conn-{p}-env" name="apiKeyEnv" bind:value={apiKeyEnv} placeholder="OPENROUTER_API_KEY" />
				<p class="muted text-sm">
					Read where OpenQuire runs.
					<button type="button" class="link-button" onclick={() => (envMode = false)}>Use a key instead</button>
				</p>
			</div>
		{:else}
			<div class="grid gap-1.5">
				<Label for="conn-{p}-key">API key</Label>
				<Input
					id="conn-{p}-key"
					name="apiKey"
					type="password"
					bind:value={apiKey}
					autocomplete="off"
					placeholder={row?.maskedKey ? `${row.maskedKey} (leave blank to keep)` : provider === 'openrouter' || provider === 'openai' ? 'paste your key' : 'optional'}
				/>
				{#if !hosted}
					<p class="muted text-sm">
						<button type="button" class="link-button" onclick={() => (envMode = true)}>Or read it from an environment variable</button>
					</p>
				{/if}
			</div>
		{/if}
		<details class="conn-advanced">
			<summary class="disclosure cursor-pointer text-sm font-medium">Advanced</summary>
			<div class="grid gap-4 pt-3">
				<div class="grid gap-1.5">
					<Label for="conn-{p}-timeout">Timeout (ms)</Label>
					<Input id="conn-{p}-timeout" name="timeoutMs" bind:value={timeoutMs} inputmode="numeric" />
				</div>
				<div class="grid gap-1.5">
					<Label for="conn-{p}-headers">Extra headers (JSON)</Label>
					<Textarea id="conn-{p}-headers" name="extraHeaders" rows={2} bind:value={extraHeaders} />
				</div>
			</div>
		</details>
		<div>
			<ActionButton label="Save and test" busyLabel="Testing…" />
		</div>
	{/if}
</form>

<style>
	.provider-help {
		margin-top: -0.25rem;
		font-size: 0.875rem;
	}
	.provider-help a {
		color: var(--brand);
	}
	.link-button {
		color: var(--brand);
		text-decoration: underline;
		background: none;
		padding: 0;
		font: inherit;
		cursor: pointer;
	}
	.link-button:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
		border-radius: 2px;
	}
</style>
