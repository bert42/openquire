<script lang="ts">
	import * as Card from '#lib/components/ui/card/index';
	import { Button } from '#lib/components/ui/button/index';
	import CastChips from '#lib/components/cast/CastChips.svelte';
	import type { CastMember } from '#lib/server/data';

	type Props = {
		story?: { id: number };
		cast?: Pick<CastMember, 'characterId' | 'name' | 'pictureVersion'>[];
	};

	/**
	 * The left column of a story page: its cast (chips that open the cast page on a member, or "No cast yet") with the
	 * links Cast, Writer and Editor, then links to Story notes, Import and Story settings.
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
						<Button variant="outline" size="sm" href="/stories/{story.id}/cast">Cast</Button>
						<Button variant="outline" size="sm" href="/stories/{story.id}/writer">Writer</Button>
						<Button variant="outline" size="sm" href="/stories/{story.id}/editor">Editor</Button>
					</div>
				</div>
			</Card.Content>
		</Card.Root>
		<Card.Root size="sm">
			<Card.Header><Card.Title>Story</Card.Title></Card.Header>
			<Card.Content>
				<div class="flex flex-col gap-2">
					<Button variant="outline" size="sm" class="w-full" href="/stories/{story.id}/plan">Plan</Button>
					<Button variant="outline" size="sm" class="w-full" href="/stories/{story.id}/notes">Story notes</Button>
					<Button variant="outline" size="sm" class="w-full" href="/stories/{story.id}/import">Import chapters…</Button>
					<Button variant="outline" size="sm" class="w-full" href="/stories/{story.id}/settings">Story settings</Button>
				</div>
			</Card.Content>
		</Card.Root>
	{/if}
</div>
