import { findBanned } from '#lib/text/banned';

/** What the action is given: the story's banned phrases, and a key that changes when the rendered text does. */
export type BannedMarksOptions = { phrases: string[]; key: string };

/** The text nodes under a node, in document order. */
function textNodes(node: HTMLElement): Text[] {
	const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
	const out: Text[] = [];
	for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
	return out;
}

/** Takes the marks out again, leaving the text as it was rendered. */
function clear(node: HTMLElement): void {
	for (const el of node.querySelectorAll('mark.banned')) {
		const parent = el.parentNode;
		el.replaceWith(...el.childNodes);
		parent?.normalize();
	}
}

/** Wraps every banned phrase found in the node's text in `<mark class="banned">`, text node by text node. */
function apply(node: HTMLElement, phrases: string[]): void {
	clear(node);
	if (phrases.length === 0) return;
	const nodes = textNodes(node);
	const hits = findBanned(nodes.map((t) => t.data).join(''), phrases);
	if (hits.length === 0) return;
	// from the last hit to the first, so splitting a text node never moves a hit still to be wrapped
	let offsets: number[] = [];
	let pos = 0;
	for (const t of nodes) {
		offsets.push(pos);
		pos += t.data.length;
	}
	for (const hit of [...hits].reverse()) {
		for (let i = nodes.length - 1; i >= 0; i--) {
			const t = nodes[i]!;
			const from = Math.max(hit.start - offsets[i]!, 0);
			const to = Math.min(hit.end - offsets[i]!, t.data.length);
			if (from >= to) continue;
			let piece = t;
			if (to < piece.data.length) piece.splitText(to);
			if (from > 0) piece = piece.splitText(from);
			const el = document.createElement('mark');
			el.className = 'banned';
			el.title = `Banned phrase: ${hit.phrase}`;
			piece.replaceWith(el);
			el.append(piece);
		}
	}
}

/**
 * Marks the story's banned phrases in rendered text (a Svelte action on an element around it). The marks are made
 * again whenever the phrases or the key change; a phrase that runs across an inline element is marked piece by piece.
 * @param node the element holding the rendered text
 * @param options the phrases and the text's key
 */
export function bannedMarks(node: HTMLElement, options: BannedMarksOptions): { update(next: BannedMarksOptions): void; destroy(): void } {
	apply(node, options.phrases);
	return {
		update: (next) => apply(node, next.phrases),
		destroy: () => clear(node),
	};
}
