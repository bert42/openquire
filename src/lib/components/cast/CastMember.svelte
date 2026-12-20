<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import ActionButton from '#lib/components/ActionButton.svelte';
	import Portrait from '#lib/components/characters/Portrait.svelte';
	import type { CastMember } from '#lib/server/data';

	/**
	 * One cast member's panel on the cast page: her portrait and name, the link to her sheet, Remove from story (it asks
	 * first only while "In this story" holds text, which is discarded with her) and the autosaving "In this story".
	 * Mount it keyed by the member, so the field's text belongs to her. A saved layer reloads the story's cast (the layout
	 * data), so coming back to her shows what was saved. flush() saves pending typing at once (before an apply).
	 */
	let {
		storyId,
		member,
		held = false,
	}: {
		storyId: number;
		member: CastMember;
		/** An apply or restore is out: In this story takes no typing until it is back (the panel is then mounted again). */
		held?: boolean;
	} = $props();

	const url = untrack(() => `/api/stories/${storyId}/cast/${member.characterId}/autosave`);
	/** The text in the box, typed or saved: whether Remove asks first follows it. */
	let layer = $state(untrack(() => member.layer));
	let field = $state<ReturnType<typeof AutosaveField> | undefined>();

	/**
	 * Saves what is typed in In this story now; resolves true once the server holds it (an apply then works on it).
	 */
	export function flush(): Promise<boolean> {
		return field?.flush() ?? Promise.resolve(true);
	}

	const confirm = $derived(layer.trim() === '' ? undefined : `Remove ${member.name} from this story? What you wrote under In this story is discarded.`);
</script>

<div class="cast-member grid gap-3" data-block="cast-member">
	<div class="member-head">
		<Portrait id={member.characterId} name={member.name} version={member.pictureVersion} size="sm" />
		<strong class="font-story member-name">{member.name}</strong>
		<a class="member-sheet muted" href="/characters/{member.characterId}">open the sheet</a>
		<form method="POST" action="?/remove" use:enhance class="member-remove">
			<input type="hidden" name="characterId" value={member.characterId} />
			<ActionButton variant="outline" size="sm" label="Remove from story" busyLabel="Removing…" {confirm} confirmLabel="Remove" />
		</form>
	</div>
	<div class="grid gap-1.5">
		<label for="cast-layer" class="label">In this story <span class="muted layer-hint">optional; only this story sees it</span></label>
		<AutosaveField bind:this={field} readonly={held} {url} field="layer" bind:value={layer} multiline story autogrow rows={4} id="cast-layer" onsaved={() => invalidate('openquire:story')} />
	</div>
	<p class="muted text-sm">The model gets the sheet, then this.</p>
</div>

<style>
	.member-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
	}
	.member-name {
		font-size: 1.1rem;
	}
	.member-sheet {
		font-size: 0.875rem;
		text-decoration: underline;
	}
	.member-remove {
		margin-left: auto;
	}
	.layer-hint {
		font-weight: 400;
	}
</style>
