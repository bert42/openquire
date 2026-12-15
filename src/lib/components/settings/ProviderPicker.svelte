<script lang="ts">
	import { PROVIDERS, type LocalId, type Provider, type ProviderId } from '#lib/connections/providers';

	/**
	 * The add form's provider step: one large button per choice (four locally, three in hosted mode), with the two local
	 * servers shown under Local server.
	 */
	let {
		value = $bindable(),
		local = $bindable(),
		providers = PROVIDERS,
		onchoose,
		onlocal,
	}: {
		value: ProviderId | null;
		local: LocalId;
		/** The choices to offer (see providersFor). */
		providers?: Provider[];
		onchoose: (provider: Provider) => void;
		onlocal: (server: { id: LocalId; label: string; baseUrl: string }) => void;
	} = $props();

	const localProvider = PROVIDERS.find((p) => p.id === 'local')!;

	/**
	 * Radio-group keyboard use: Left/Right and Up/Down move the selection (and focus) round the buttons.
	 * @param e the keydown on the group
	 */
	function move(e: KeyboardEvent): void {
		const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
		if (!step) return;
		const buttons = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button[data-provider]')];
		const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
		if (at === -1) return;
		e.preventDefault();
		const next = buttons[(at + step + buttons.length) % buttons.length]!;
		next.focus();
		onchoose(providers.find((p) => p.id === next.dataset.provider)!);
	}
</script>

<div class="provider-grid" role="radiogroup" aria-label="Provider" tabindex="-1" onkeydown={move}>
	{#each providers as provider, i (provider.id)}
		<button
			type="button"
			class="provider-button"
			role="radio"
			aria-checked={value === provider.id}
			data-provider={provider.id}
			tabindex={value === provider.id || (value === null && i === 0) ? 0 : -1}
			onclick={() => onchoose(provider)}
		>
			{provider.label}
		</button>
	{/each}
</div>
{#if value === 'local'}
	<div class="local-choice" role="radiogroup" aria-label="Local server">
		{#each localProvider.servers ?? [] as server (server.id)}
			<button type="button" role="radio" aria-checked={local === server.id} class="local-button" onclick={() => onlocal(server)}>{server.label}</button>
		{/each}
	</div>
{/if}

<style>
	.provider-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.5rem;
	}
	.provider-button,
	.local-button {
		padding: 0.7rem 0.75rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--card);
		color: var(--foreground);
		font-size: 0.925rem;
		cursor: pointer;
	}
	.provider-button:hover,
	.local-button:hover {
		border-color: var(--brand);
	}
	.provider-button[aria-checked='true'],
	.local-button[aria-checked='true'] {
		border-color: var(--brand);
		background: color-mix(in srgb, var(--brand) 10%, transparent);
		font-weight: 600;
	}
	.provider-button:focus-visible,
	.local-button:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.local-choice {
		display: flex;
		gap: 0.5rem;
		margin-top: 0.5rem;
	}
	.local-button {
		flex: 1;
		padding: 0.4rem 0.6rem;
		font-size: 0.875rem;
	}
</style>
