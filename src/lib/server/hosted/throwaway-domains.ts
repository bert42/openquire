/**
 * Well-known throwaway (disposable) mail providers, refused at sign-in. A short bundled list of the common ones; a
 * subdomain of a listed domain counts too.
 */
const DOMAINS = new Set([
  '0-mail.com', '10minutemail.com', '10minutemail.net', '20minutemail.com', '33mail.com', 'anonaddy.me', 'burnermail.io',
  'byom.de', 'dispostable.com', 'dropmail.me', 'emailondeck.com', 'fakeinbox.com', 'getairmail.com', 'getnada.com',
  'guerrillamail.biz', 'guerrillamail.com', 'guerrillamail.de', 'guerrillamail.info', 'guerrillamail.net',
  'guerrillamail.org', 'guerrillamailblock.com', 'harakirimail.com', 'incognitomail.org', 'inboxbear.com',
  'mail-temp.com', 'mail.tm', 'mailcatch.com', 'maildrop.cc', 'mailinator.com', 'mailinator.net', 'mailinator.org',
  'mailnesia.com', 'mailpoof.com', 'mintemail.com', 'mohmal.com', 'moakt.com', 'mytemp.email', 'nada.email',
  'sharklasers.com', 'spam4.me', 'spamgourmet.com', 'spambox.us', 'tempail.com', 'tempinbox.com', 'tempmail.com',
  'tempmail.net', 'tempmail.plus', 'tempmailo.com', 'temp-mail.io', 'temp-mail.org', 'tempr.email', 'throwawaymail.com',
  'trashmail.com', 'trashmail.de', 'trashmail.net', 'trbvm.com', 'yopmail.com', 'yopmail.fr', 'yopmail.net',
]);

/**
 * Whether a mail domain is a throwaway provider (the domain itself or any of its parents is on the list).
 * @param domain the part after the @, lower case
 */
export function isThrowaway(domain: string): boolean {
  const parts = domain.toLowerCase().split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    if (DOMAINS.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}
