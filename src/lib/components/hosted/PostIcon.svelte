<script lang="ts">
	import type { Component } from 'svelte';
	import BookOpen from '@lucide/svelte/icons/book-open';
	import Brain from '@lucide/svelte/icons/brain';
	import Compass from '@lucide/svelte/icons/compass';
	import Drama from '@lucide/svelte/icons/drama';
	import Feather from '@lucide/svelte/icons/feather';
	import KeyRound from '@lucide/svelte/icons/key-round';
	import Library from '@lucide/svelte/icons/library';
	import Lightbulb from '@lucide/svelte/icons/lightbulb';
	import ListChecks from '@lucide/svelte/icons/list-checks';
	import MapIcon from '@lucide/svelte/icons/map';
	import NotebookPen from '@lucide/svelte/icons/notebook-pen';
	import PenLine from '@lucide/svelte/icons/pen-line';
	import Repeat from '@lucide/svelte/icons/repeat';
	import Route from '@lucide/svelte/icons/route';
	import ScrollText from '@lucide/svelte/icons/scroll-text';
	import SearchCheck from '@lucide/svelte/icons/search-check';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import Users from '@lucide/svelte/icons/users';
	import Waypoints from '@lucide/svelte/icons/waypoints';

	/** The icons a post's front matter may name (`icon: users`). */
	const ICONS: Record<string, Component<{ size?: number | string; strokeWidth?: number | string }>> = {
		'book-open': BookOpen,
		brain: Brain,
		compass: Compass,
		drama: Drama,
		feather: Feather,
		'key-round': KeyRound,
		library: Library,
		lightbulb: Lightbulb,
		'list-checks': ListChecks,
		map: MapIcon,
		'notebook-pen': NotebookPen,
		'pen-line': PenLine,
		repeat: Repeat,
		route: Route,
		'scroll-text': ScrollText,
		'search-check': SearchCheck,
		'shield-check': ShieldCheck,
		sparkles: Sparkles,
		users: Users,
		waypoints: Waypoints,
	};

	/**
	 * A post's small icon in a tinted tile, beside its title in a list and above it on the article. A post that names
	 * no icon, or one this list does not know, gets the feather. Decoration only: hidden from screen readers.
	 */
	let { name, size = 'md' }: { name: string | null; size?: 'md' | 'lg' } = $props();
	const known = $derived(name !== null && Object.hasOwn(ICONS, name) ? name : 'feather');
	const Icon = $derived(ICONS[known]!);
</script>

<span class="post-icon {size}" data-post-icon={known} aria-hidden="true"><Icon size={size === 'lg' ? 26 : 20} strokeWidth={1.75} /></span>

<style>
	.post-icon {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 2.5rem;
		height: 2.5rem;
		border-radius: 0.625rem;
		color: var(--brand);
		background: color-mix(in oklch, var(--brand), transparent 88%);
		border: 1px solid color-mix(in oklch, var(--brand), transparent 75%);
	}
	.post-icon.lg {
		width: 3.25rem;
		height: 3.25rem;
		border-radius: 0.8rem;
	}
</style>
