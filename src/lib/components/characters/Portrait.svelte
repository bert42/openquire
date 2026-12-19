<script lang="ts">
	/** A character's picture, or her initial on one of six palette blocks (chosen by id). */
	let { id, name, version, size = 'md' }: { id: number; name: string; version: number; size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' } = $props();
</script>

<span class="portrait portrait-{size}" data-palette={id % 6}>
	{#if version > 0}
		<img src="/characters/{id}/picture?v={version}" alt={name} />
	{:else}
		<span class="portrait-initial" aria-hidden="true">{name.trim().charAt(0).toUpperCase() || '?'}</span>
	{/if}
</span>

<style>
	.portrait {
		display: grid;
		place-items: center;
		flex: 0 0 auto;
		border-radius: 50%;
		overflow: hidden;
		background: var(--portrait);
		color: var(--portrait-ink);
	}
	.portrait img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.portrait-xs {
		width: 1.4rem;
		height: 1.4rem;
		font-size: 0.7rem;
	}
	.portrait-sm {
		width: 2rem;
		height: 2rem;
		font-size: 0.95rem;
	}
	.portrait-md {
		width: 6rem;
		height: 6rem;
		font-size: 2.2rem;
	}
	.portrait-lg {
		width: 9rem;
		height: 9rem;
		font-size: 3.2rem;
	}
	.portrait-xl {
		width: 4.75rem;
		height: 4.75rem;
		font-size: 1.9rem;
	}
	.portrait-initial {
		font-family: var(--font-story);
		font-weight: 600;
	}
	[data-palette='0'] {
		--portrait: #dbe7f3;
		--portrait-ink: #2c5778;
	}
	[data-palette='1'] {
		--portrait: #f3e2d6;
		--portrait-ink: #8a4b2a;
	}
	[data-palette='2'] {
		--portrait: #e3ecd9;
		--portrait-ink: #4a6b35;
	}
	[data-palette='3'] {
		--portrait: #efe1ea;
		--portrait-ink: #7a3f63;
	}
	[data-palette='4'] {
		--portrait: #f0ecd4;
		--portrait-ink: #706319;
	}
	[data-palette='5'] {
		--portrait: #dde8e8;
		--portrait-ink: #2f6161;
	}
</style>
