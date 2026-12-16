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
			/**
			 * Hosted mode: whether the blog has a visible post, asked once by the request path for a signed-in request and for
			 * the public pages; false otherwise and always in local mode.
			 */
			blog: boolean;
		}
		/** Hosted mode: what the chrome of the public pages shows (the (public) layout's `frame`). */
		interface PublicFrame {
			/** Whether the visitor is signed in (the nav then offers Open OpenQuire instead of Sign in). */
			signedIn: boolean;
			/** Whether the nav and the footer link the blog. */
			blog: boolean;
			/** The site's address (OPENQUIRE_ORIGIN), for canonical links and link-preview tags. */
			origin: string;
			/** The operator's contact address (Report abuse). */
			contact: string;
			/** The source code's address. */
			repository: string;
		}
		interface PageData {
			/** Hosted mode: the signed-in address, for the top bar; null otherwise (root layout). */
			account?: { email: string } | null;
			/** Hosted mode: whether the top bar links the blog (root layout). */
			blog?: boolean;
			/** Hosted mode, public pages: the public frame (the (public) layout). */
			frame?: PublicFrame;
		}
		interface PageState {
			/** A notes run refused on another page, shown on the suggestions screen it led to. */
			notesRefusal?: { error: string; link?: { href: string; label: string } };
		}
	}
}

export {};
