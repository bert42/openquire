import type { Mail } from './mail';

/** The sign-in link's lifetime as the mail says it: 20 minutes (the link itself is issued in accounts.ts). */
const LIFETIME_TEXT = 'It works once and for 20 minutes.';

/**
 * Escapes a value for HTML text and double-quoted attributes.
 * @param s the raw value
 * @returns the value with & < > " ' replaced by entities
 */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * The sign-in mail's HTML: a table layout with inline styles (mail clients drop most else), at most 520 px wide, in the
 * app's warm paper colours. No images, no external resources, no tracking. A small dark-scheme block in the head is
 * the only non-inline style; clients that ignore it still get readable explicit colours (every cell sets its own
 * background and text colour, so a client that inverts them keeps contrast). Every interpolated value is escaped.
 * @param v the address the link was issued for, the link, the site's origin and the contact address
 * @returns a complete HTML document
 */
export function signinMailHtml(v: { email: string; link: string; origin: string; contact: string }): string {
  const email = escapeHtml(v.email);
  const link = escapeHtml(v.link);
  const origin = escapeHtml(v.origin);
  const contact = escapeHtml(v.contact);
  const serif = "Georgia, 'Times New Roman', serif";
  const sans = "-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>Sign in to OpenQuire</title>
<style>
@media (prefers-color-scheme: dark) {
  .oq-page { background-color: #1f1a15 !important; }
  .oq-card { background-color: #2a241d !important; border-color: #43392c !important; }
  .oq-brand { color: #e0a465 !important; }
  .oq-text { color: #f1eadf !important; }
  .oq-muted { color: #b8ab97 !important; }
  .oq-button { background-color: #efe3cf !important; }
  .oq-button a { color: #2a2118 !important; }
  .oq-link { color: #e0a465 !important; }
}
</style>
</head>
<body class="oq-page" style="margin:0;padding:0;background-color:#f4efe8;">
<table role="presentation" class="oq-page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4efe8;">
<tr><td align="center" style="padding:32px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
<tr><td class="oq-card" style="background-color:#fffdf8;border:1px solid #e6dccb;border-radius:12px;padding:32px 28px;">
<p class="oq-brand" style="margin:0 0 20px 0;font-family:${serif};font-size:24px;font-weight:bold;line-height:1.2;color:#9a5a1f;">OpenQuire</p>
<h1 class="oq-text" style="margin:0 0 12px 0;font-family:${serif};font-size:22px;font-weight:bold;line-height:1.3;color:#2b231a;">Sign in to OpenQuire</h1>
<p class="oq-text" style="margin:0 0 24px 0;font-family:${sans};font-size:16px;line-height:1.55;color:#2b231a;">Press the button to finish signing in as ${email}.</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px 0;">
<tr><td class="oq-button" bgcolor="#3a3026" style="background-color:#3a3026;border-radius:8px;"><a href="${link}" style="display:inline-block;padding:12px 22px;font-family:${sans};font-size:16px;font-weight:bold;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:8px;">Sign in</a></td></tr>
</table>
<p class="oq-muted" style="margin:0 0 4px 0;font-family:${sans};font-size:13px;line-height:1.5;color:#74685a;">Or copy this address into your browser:</p>
<p class="oq-muted" style="margin:0 0 20px 0;font-family:${sans};font-size:13px;line-height:1.5;color:#74685a;word-break:break-all;"><span class="oq-link" style="color:#9a5a1f;">${link}</span></p>
<p class="oq-muted" style="margin:0 0 8px 0;font-family:${sans};font-size:13px;line-height:1.5;color:#74685a;">The link works once and for 20 minutes.</p>
<p class="oq-muted" style="margin:0;font-family:${sans};font-size:13px;line-height:1.5;color:#74685a;">If you did not ask for this, you can ignore this mail; nobody gets in without the link.</p>
</td></tr>
<tr><td align="center" class="oq-muted" style="padding:16px 8px 0 8px;font-family:${sans};font-size:12px;line-height:1.5;color:#74685a;">${origin} · ${contact}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
}

/**
 * The whole sign-in mail: subject, the plain-text part and the HTML part, both carrying the same link.
 * @param v the address the link is for, the link, the site's origin and the contact address
 * @returns the mail to send
 */
export function signinMail(v: { email: string; link: string; origin: string; contact: string }): Mail {
  return {
    to: v.email,
    subject: 'Your OpenQuire sign-in link',
    text: `Open this link to sign in to OpenQuire:\n\n${v.link}\n\n${LIFETIME_TEXT} If you did not ask for it, ignore this mail.\n`,
    html: signinMailHtml(v),
  };
}
