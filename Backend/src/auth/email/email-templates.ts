export type OutboxMessageType = 'verify_email' | 'password_reset' | 'support_reply' | 'plan_reminder';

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
export function buildActionLink(publicUrl: string, type: 'verify_email' | 'password_reset', rawToken: string): string {
  // Keep a sub-path in APP_PUBLIC_URL (https://host/app -> https://host/app/verify-email).
  const base = publicUrl.replace(/\/+$/, '');
  const url = new URL(`${base}/${type === 'verify_email' ? 'verify-email' : 'reset-password'}`);
  url.searchParams.set('token', rawToken);
  return url.toString();
}

/** Languages an e-mail can be written in (ch.95); the web sends its own. */
export const EMAIL_LANGUAGES = ['en', 'vi'] as const;
export type EmailLanguage = (typeof EMAIL_LANGUAGES)[number];

/** Unknown or missing values (rows written before ch.95, admin resend) fall back to English. */
export function emailLanguage(value: unknown): EmailLanguage {
  return value === 'vi' ? 'vi' : 'en';
}

function formatExpiry(expiresAt: Date, timeZone: string, language: EmailLanguage): string {
  return new Intl.DateTimeFormat(language === 'vi' ? 'vi-VN' : 'en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(expiresAt);
}

interface EmailWords {
  subject: string;
  hello: string;
  intro: string;
  action: string;
  validity: string;
  pasteCode: string;
  ignore: string;
  buttonFails: string;
  orPaste: string;
}

function words(language: EmailLanguage, isVerify: boolean, expiry: string): EmailWords {
  if (language === 'vi') {
    return {
      subject: isVerify ? `[${APP_NAME}] Xác minh địa chỉ email` : `[${APP_NAME}] Đặt lại mật khẩu`,
      hello: 'Xin chào,',
      intro: isVerify
        ? 'Cảm ơn bạn đã đăng ký. Vui lòng xác minh địa chỉ email để đăng nhập.'
        : 'Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản của bạn.',
      action: isVerify ? 'Xác minh email' : 'Đặt lại mật khẩu',
      validity: isVerify
        ? `Liên kết có hiệu lực trong 24 giờ (đến ${expiry}).`
        : `Liên kết có hiệu lực trong 30 phút (đến ${expiry}) và chỉ dùng được một lần.`,
      pasteCode: isVerify
        ? 'Hoặc dán mã này vào trang xác minh email:'
        : 'Hoặc dán mã này vào trang đặt lại mật khẩu:',
      ignore: isVerify
        ? 'Nếu bạn không đăng ký, hãy bỏ qua email này.'
        : 'Nếu bạn không yêu cầu, hãy bỏ qua email này; mật khẩu hiện tại của bạn vẫn giữ nguyên.',
      buttonFails: 'Nếu nút không hoạt động, hãy mở liên kết này:',
      orPaste: 'hoặc dán mã:',
    };
  }
  return {
    subject: isVerify ? `[${APP_NAME}] Verify your email address` : `[${APP_NAME}] Reset your password`,
    hello: 'Hello,',
    intro: isVerify
      ? 'Thank you for registering. Please verify your email address to sign in.'
      : 'We received a request to reset the password for your account.',
    action: isVerify ? 'Verify email' : 'Reset password',
    validity: isVerify
      ? `The link is valid for 24 hours (until ${expiry}).`
      : `The link is valid for 30 minutes (until ${expiry}) and can be used only once.`,
    pasteCode: `Or paste this code on the ${isVerify ? 'verify email' : 'reset password'} page:`,
    ignore: isVerify
      ? 'If you did not register, please ignore this email.'
      : 'If you did not request this, please ignore this email; your current password stays unchanged.',
    buttonFails: 'If the button does not work, open this link:',
    orPaste: 'or paste the code:',
  };
}

/**
 * Plain-text + HTML bodies in English (ch.55) or Vietnamese (ch.95, the
 * language of the web page the request came from). The token appears only
 * inside the link and once as a code to paste (the pages also accept a pasted token).
 */
export function renderEmail(
  type: 'verify_email' | 'password_reset',
  options: { publicUrl: string; rawToken: string; expiresAt: Date; timeZone: string; language?: EmailLanguage },
): RenderedEmail {
  const language = emailLanguage(options.language);
  const link = buildActionLink(options.publicUrl, type, options.rawToken);
  const expiry = formatExpiry(options.expiresAt, options.timeZone, language);
  const w = words(language, type === 'verify_email', expiry);

  const text = [
    w.hello,
    '',
    w.intro,
    '',
    `${w.action}: ${link}`,
    '',
    w.validity,
    `${w.pasteCode} ${options.rawToken}`,
    '',
    w.ignore,
    '',
    `— ${APP_NAME}`,
  ].join('\n');

  const html = `<!doctype html>
<html lang="${language}"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escapeHtml(w.subject)}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#1f2933;max-width:560px;margin:0 auto;padding:24px">
<p>${escapeHtml(w.hello)}</p>
<p>${escapeHtml(w.intro)}</p>
<p><a href="${escapeHtml(link)}" style="display:inline-block;background:#2f7d4a;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none">${escapeHtml(w.action)}</a></p>
<p>${escapeHtml(w.validity)}</p>
<p style="font-size:13px;color:#52606d">${escapeHtml(w.buttonFails)}<br><a href="${escapeHtml(link)}">${escapeHtml(link)}</a><br>${escapeHtml(w.orPaste)} <code>${escapeHtml(options.rawToken)}</code></p>
<p style="font-size:13px;color:#52606d">${escapeHtml(w.ignore)}</p>
<p>— ${APP_NAME}</p>
</body></html>`;

  return { subject: w.subject, text, html };
}

/**
 * Ch.132: the administrators' answer to a guest's support question, in the
 * language of the page the question came from. No link carries a token; the
 * support page link only lets the guest ask again.
 */
export function renderSupportReply(options: {
  publicUrl: string; subject: string; reply: string; language?: EmailLanguage;
}): RenderedEmail {
  const language = emailLanguage(options.language);
  const page = `${options.publicUrl.replace(/\/+$/, '')}/support`;
  const w = language === 'vi'
    ? {
        subject: `[${APP_NAME}] Trả lời câu hỏi: ${options.subject}`,
        hello: 'Xin chào,',
        intro: 'Quản trị viên đã trả lời câu hỏi bạn gửi:',
        question: 'Câu hỏi',
        answer: 'Trả lời',
        noReply: 'Email này không nhận thư trả lời. Nếu còn thắc mắc, hãy gửi câu hỏi mới tại:',
        deleted: 'Địa chỉ email của bạn đã được xóa khỏi hệ thống sau khi gửi thư này.',
      }
    : {
        subject: `[${APP_NAME}] Answer to your question: ${options.subject}`,
        hello: 'Hello,',
        intro: 'An administrator answered the question you sent:',
        question: 'Question',
        answer: 'Answer',
        noReply: 'Replies to this email are not read. To ask something else, send a new question at:',
        deleted: 'Your email address was deleted from the system when this email was sent.',
      };
  const text = [
    w.hello, '', w.intro, '', `${w.question}: ${options.subject}`, '', `${w.answer}:`, options.reply, '',
    `${w.noReply} ${page}`, w.deleted, '', `— ${APP_NAME}`,
  ].join('\n');
  const replyHtml = escapeHtml(options.reply).replace(/\r?\n/g, '<br>');
  const html = `<!doctype html>
<html lang="${language}"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escapeHtml(w.subject)}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#1f2933;max-width:560px;margin:0 auto;padding:24px">
<p>${escapeHtml(w.hello)}</p>
<p>${escapeHtml(w.intro)}</p>
<p><strong>${escapeHtml(w.question)}:</strong> ${escapeHtml(options.subject)}</p>
<p><strong>${escapeHtml(w.answer)}:</strong><br>${replyHtml}</p>
<p style="font-size:13px;color:#52606d">${escapeHtml(w.noReply)} <a href="${escapeHtml(page)}">${escapeHtml(page)}</a></p>
<p style="font-size:13px;color:#52606d">${escapeHtml(w.deleted)}</p>
<p>— ${APP_NAME}</p>
</body></html>`;
  return { subject: w.subject, text, html };
}

/**
 * Ch.151 (U9): sent on the last day of an account's meal plan (ch.158: not only the newest), only when the account turned
 * it on. It names no dish, calorie target or health detail: only the plan's first day and two links.
 */
export function renderPlanReminder(options: {
  publicUrl: string; planStart: string; language?: EmailLanguage;
}): RenderedEmail {
  const language = emailLanguage(options.language);
  const base = options.publicUrl.replace(/\/+$/, '');
  const plans = `${base}/meal-plans`;
  const account = `${base}/account`;
  const [y, m, d] = options.planStart.split('-').map(Number);
  const start = new Intl.DateTimeFormat(language === 'vi' ? 'vi-VN' : 'en-GB', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
  const w = language === 'vi'
    ? {
        subject: `[${APP_NAME}] Hôm nay là ngày cuối của thực đơn`,
        hello: 'Xin chào,',
        intro: `Thực đơn của bạn (bắt đầu ${start}) kết thúc hôm nay.`,
        action: 'Lập thực đơn tiếp theo',
        why: 'Bạn nhận email này vì đã bật nhắc thực đơn. Để tắt, vào trang Tài khoản:',
        noReply: 'Email này không nhận thư trả lời.',
      }
    : {
        subject: `[${APP_NAME}] Your meal plan ends today`,
        hello: 'Hello,',
        intro: `Your meal plan (from ${start}) ends today.`,
        action: 'Make your next meal plan',
        why: 'You get this email because you turned on meal plan reminders. To turn them off, open your Account page:',
        noReply: 'Replies to this email are not read.',
      };
  const text = [
    w.hello, '', w.intro, '', `${w.action}: ${plans}`, '', `${w.why} ${account}`, w.noReply, '', `— ${APP_NAME}`,
  ].join('\n');
  const html = `<!doctype html>
<html lang="${language}"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escapeHtml(w.subject)}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;line-height:1.5;color:#1f2933;max-width:560px;margin:0 auto;padding:24px">
<p>${escapeHtml(w.hello)}</p>
<p>${escapeHtml(w.intro)}</p>
<p><a href="${escapeHtml(plans)}" style="display:inline-block;background:#2f7d4a;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none">${escapeHtml(w.action)}</a></p>
<p style="font-size:13px;color:#52606d">${escapeHtml(w.why)} <a href="${escapeHtml(account)}">${escapeHtml(account)}</a></p>
<p style="font-size:13px;color:#52606d">${escapeHtml(w.noReply)}</p>
<p>— ${APP_NAME}</p>
</body></html>`;
  return { subject: w.subject, text, html };
}
