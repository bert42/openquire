// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
	namespace App {
		interface Locals {
			ownerId: number;
			/**
			 * Hosted mode: the signed-in account (suspended: it may only use the account page, sign out and the download);
			 * null when signed out and always in local mode.
			 */
			account: { id: string; email: string; suspended: boolean } | null;
		}
		interface PageData {
			/** Hosted mode: the signed-in address, for the top bar; null otherwise (root layout). */
			account?: { email: string } | null;
		}
		interface PageState {
			/** A notes run refused on another page, shown on the suggestions screen it led to. */
			notesRefusal?: { error: string; link?: { href: string; label: string } };
		}
	}
}

export {};
