import type { HostedModeConfig } from '../config';
import { REPOSITORY_URL } from './legal';

/**
 * The public frame of a request: what the chrome of the public pages (their nav and footer) shows. Signed in is
 * `locals.account`; whether to link the blog is `locals.blog` (the request path asks the blog once per request), and
 * always on the blog's own pages, so the list and an article keep their link even while no post is visible yet. The
 * `(public)` layout returns it as `frame`; the chrome reads it from the page data.
 * @param event the request's locals and address
 * @param config the hosted config (origin and contact)
 */
export function publicFrame(event: { locals: Pick<App.Locals, 'account' | 'blog'>; url: Pick<URL, 'pathname'> }, config: HostedModeConfig): App.PublicFrame {
  const path = event.url.pathname;
  const onBlog = path === '/blog' || path.startsWith('/blog/');
  return {
    signedIn: event.locals.account !== null,
    blog: event.locals.blog || onBlog,
    origin: config.hosted.origin,
    contact: config.hosted.contact,
    repository: REPOSITORY_URL,
  };
}
