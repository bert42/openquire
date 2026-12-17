<script lang="ts">
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import CastChips from '#lib/components/cast/CastChips.svelte';
	import FileUpIcon from '@lucide/svelte/icons/file-up';
	import NotebookPenIcon from '@lucide/svelte/icons/notebook-pen';
	import PenLineIcon from '@lucide/svelte/icons/pen-line';
	import RouteIcon from '@lucide/svelte/icons/route';
	import SearchCheckIcon from '@lucide/svelte/icons/search-check';
	import SettingsIcon from '@lucide/svelte/icons/settings';
	import UsersIcon from '@lucide/svelte/icons/users';
	import type { CastMember } from '#lib/server/data';

	type Props = {
		story?: { id: number };
		cast?: Pick<CastMember, 'characterId' | 'name' | 'pictureVersion'>[];
	};

	/**
	 * The left column of a story page: its cast (chips that open the cast page on a member, or "No cast yet") with the
	 * links Cast, Writer and Editor, then links to Plan, Story notes, Import and Story settings. Each link carries a small
	 * icon before its words (decoration only: the link is still named by its words).
	 */
	let { story, cast }: Props = $props();
</script>

<div class="side-stack">
	{#if story && cast}
		<Card.Root size="sm" data-block="sidebar-cast">
			<Card.Header><Card.Title>Cast</Card.Title></Card.Header>
			<Card.Content>
				<div class="grid gap-3">
					{#if cast.length === 0}
						<p class="muted text-sm">No cast yet</p>
					{:else}
						<CastChips storyId={story.id} members={cast} />
					{/if}
					<div class="flex flex-wrap gap-2">
						<Button variant="outline" size="sm" href="/stories/{story.id}/cast"><UsersIcon aria-hidden="true" />Cast</Button>
						<Button variant="outline" size="sm" href="/stories/{story.id}/writer"><PenLineIcon aria-hidden="true" />Writer</Button>
						<Button variant="outline" size="sm" href="/stories/{story.id}/editor"><SearchCheckIcon aria-hidden="true" />Editor</Button>
					</div>
				</div>
			</Card.Content>
		</Card.Root>
		<Card.Root size="sm">
			<Card.Header><Card.Title>Story</Card.Title></Card.Header>
			<Card.Content>
				<div class="flex flex-col gap-2">
					<Button variant="outline" size="sm" class="w-full justify-start" href="/stories/{story.id}/plan"><RouteIcon aria-hidden="true" />Plan</Button>
					<Button variant="outline" size="sm" class="w-full justify-start" href="/stories/{story.id}/notes"><NotebookPenIcon aria-hidden="true" />Story notes</Button>
					<Button variant="outline" size="sm" class="w-full justify-start" href="/stories/{story.id}/import"><FileUpIcon aria-hidden="true" />Import chapters…</Button>
					<Button variant="outline" size="sm" class="w-full justify-start" href="/stories/{story.id}/settings"><SettingsIcon aria-hidden="true" />Story settings</Button>
				</div>
			</Card.Content>
		</Card.Root>
	{/if}
</div>
