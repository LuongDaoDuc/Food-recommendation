export type OutboxMessageType = 'verify_email' | 'password_reset';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const APP_NAME = 'Food Recommendation System';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Link opened by the web app: /verify-email?token=… or /reset-password?token=… */
export function buildActionLink(publicUrl: string, type: OutboxMessageType, rawToken: string): string {
  // Keep a sub-path in APP_PUBLIC_URL (https://host/app -> https://host/app/verify-email).
  const base = publicUrl.replace(/\/+$/, '');
  const url = new URL(`${base}/${type === 'verify_email' ? 'verify-email' : 'reset-password'}`);
  url.searchParams.set('token', rawToken);
  return url.toString();
}

function formatExpiry(expiresAt: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(expiresAt);
}

/**
 * English plain-text + HTML bodies (ch.55). The token appears only inside the
 * link and once as a code to paste (the pages also accept a pasted token).
 */
export function renderEmail(
  type: OutboxMessageType,
  options: { publicUrl: string; rawToken: string; expiresAt: Date; timeZone: string },
): RenderedEmail {
  const link = buildActionLink(options.publicUrl, type, options.rawToken);
  const expiry = formatExpiry(options.expiresAt, options.timeZone);
  const isVerify = type === 'verify_email';

  const subject = isVerify
    ? `[${APP_NAME}] Verify your email address`
    : `[${APP_NAME}] Reset your password`;
  const intro = isVerify
    ? 'Thank you for registering. Please verify your email address to sign in.'
    : 'We received a request to reset the password for your account.';
  const action = isVerify ? 'Verify email' : 'Reset password';
  const validity = isVerify
    ? `The link is valid for 24 hours (until ${expiry}).`
    : `The link is valid for 30 minutes (until ${expiry}) and can be used only once.`;
  const ignore = isVerify
    ? 'If you did not register, please ignore this email.'
    : 'If you did not request this, please ignore this email; your current password stays unchanged.';

  const text = [
    'Hello,',
    '',
    intro,
    '',
    `${action}: ${link}`,
    '',
    validity,
    `Or paste this code on the ${isVerify ? 'verify email' : 'reset password'} page: ${options.rawToken}`,
    '',
    ignore,
    '',
    `— ${APP_NAME}`,
  ].join('\n');

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escapeHtml(subject)}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#1f2933;max-width:560px;margin:0 auto;padding:24px">
<p>Hello,</p>
<p>${escapeHtml(intro)}</p>
<p><a href="${escapeHtml(link)}" style="display:inline-block;background:#2f7d4a;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none">${escapeHtml(action)}</a></p>
<p>${escapeHtml(validity)}</p>
<p style="font-size:13px;color:#52606d">If the button does not work, open this link:<br><a href="${escapeHtml(link)}">${escapeHtml(link)}</a><br>or paste the code: <code>${escapeHtml(options.rawToken)}</code></p>
<p style="font-size:13px;color:#52606d">${escapeHtml(ignore)}</p>
<p>— ${APP_NAME}</p>
</body></html>`;

  return { subject, text, html };
}
