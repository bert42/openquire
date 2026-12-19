<script lang="ts">
	import { untrack } from 'svelte';
	import { invalidate } from '$app/navigation';
	import Shell from '#lib/components/Shell.svelte';
	import * as Card from '#lib/components/ui/card/index';
	import { Badge } from '#lib/components/ui/badge/index';
	import { Button } from '#lib/components/ui/button/index';
	import AutosaveField from '#lib/components/AutosaveField.svelte';
	import Callout from '#lib/components/Callout.svelte';
	import StoryRail from '#lib/components/stories/StoryRail.svelte';
	import StoryPictureMaker from '#lib/components/stories/StoryPictureMaker.svelte';
	import { refusalIn, type StorySettingsScope } from '#lib/results/scopes';
	import type { PageProps } from './$types';

	/** Story settings: the story picture, title, export header, generate and brainstorm instructions. Every field saves as you type. */
	let { data, form }: PageProps = $props();

	const url = $derived(`/api/stories/${data.story.id}/autosave`);
	let fields = $state(untrack(() => ({ ...data.fields })));
	/** The story the fields were taken from: an in-app move to another story's settings reuses this page. */
	let fieldsOf = untrack(() => data.story.id);
	$effect.pre(() => {
		const id = data.story.id;
		untrack(() => {
			if (id === fieldsOf) return;
			fieldsOf = id;
			fields = { ...data.fields };
		});
	});
	// A generate instruction without {guide} would not send the guide.
	const lacksGuide = $derived(fields.generate_template.trim() !== '' && !fields.generate_template.includes('{guide}'));

	const TEMPLATE_LABEL = 'Sent when you press Generate. {n} is the chapter number, {guide} is your guide.';
	const USER_NAME_LABEL = "Your name (what {{user}} stands for in prompts; {{char}} is the character's name)";
	const NO_GUIDE = "This instruction has no {guide} placeholder — your guide won't be sent";

	/**
	 * Puts a default text back into an autosaving box as if it had been typed, so it saves.
	 * @param id the box's id
	 * @param text the default text
	 */
	function reset(id: string, text: string): void {
		const box = document.getElementById(id) as HTMLTextAreaElement | null;
		if (!box) return;
		box.value = text;
		box.dispatchEvent(new Event('input', { bubbles: true }));
	}
</script>

<svelte:head><title>Settings · {data.story.title} · OpenQuire</title></svelte:head>

<Shell section="stories" story={data.story} page="Story settings">
	{#snippet rail()}<StoryRail storyId={data.story.id} current="settings" />{/snippet}
	{#snippet center()}
		<section class="story-settings mx-auto grid max-w-2xl gap-4" id="story-settings">
			<!-- the fields keep their story's url and text: another story's settings get fresh ones -->
			{#key data.story.id}
				<div class="page-head">
					<h1>Story settings</h1>
				</div>
				<StoryPictureMaker story={data.story} card={data.card} pictures={data.pictures} refusal={refusalIn<StorySettingsScope>(form, 'picture')} />
				<Card.Root size="sm">
					<Card.Header>
						<Card.Title class="flex items-center gap-2">Title and export header <Badge variant="secondary">saves as you type</Badge></Card.Title>
					</Card.Header>
					<Card.Content class="grid gap-4">
						<!-- the left column and the crumb show the title: reread them once it is saved -->
						<AutosaveField {url} field="title" bind:value={fields.title} label="Title" id="story-title" onsaved={() => invalidate('openquire:story')} />
						<AutosaveField {url} field="kicker" bind:value={fields.kicker} label="Kicker (small line above the title in the export)" id="story-kicker" />
						<AutosaveField {url} field="byline" bind:value={fields.byline} label="Byline" id="story-byline" />
						<AutosaveField {url} field="lede" bind:value={fields.lede} label="Lede (short intro under the title in the export)" id="story-lede" multiline story rows={3} />
					</Card.Content>
				</Card.Root>
				<Card.Root size="sm">
					<Card.Header>
						<Card.Title class="flex items-center gap-2">Generate instruction <Badge variant="secondary">saves as you type</Badge></Card.Title>
					</Card.Header>
					<Card.Content class="grid gap-2">
						<AutosaveField {url} field="generate_template" bind:value={fields.generate_template} label={TEMPLATE_LABEL} id="story-template" multiline story rows={6} />
						{#if lacksGuide}<Callout tone="warn" id="template-warning">{NO_GUIDE}</Callout>{/if}
						<div><Button variant="ghost" size="sm" type="button" onclick={() => reset('story-template', data.defaults.generate)}>Reset to default</Button></div>
					</Card.Content>
				</Card.Root>
				<Card.Root size="sm">
					<Card.Header>
						<Card.Title class="flex items-center gap-2">Brainstorm instruction <Badge variant="secondary">saves as you type</Badge></Card.Title>
					</Card.Header>
					<Card.Content class="grid gap-4">
						<AutosaveField {url} field="user_name" bind:value={fields.user_name} label={USER_NAME_LABEL} id="story-user-name" />
						<div class="grid gap-2">
							<AutosaveField {url} field="brainstorm_template" bind:value={fields.brainstorm_template} label="Brainstorm instruction" id="story-brainstorm" multiline story rows={5} />
							<p class="muted">Sent just before your message in brainstorm requests only. Keeps the co-author talking instead of writing the chapter.</p>
							<div><Button variant="ghost" size="sm" type="button" onclick={() => reset('story-brainstorm', data.defaults.brainstorm)}>Reset to default</Button></div>
						</div>
					</Card.Content>
				</Card.Root>
			{/key}
		</section>
	{/snippet}
</Shell>
