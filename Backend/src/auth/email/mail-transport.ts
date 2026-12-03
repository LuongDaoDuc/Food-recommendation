import { createTransport, Transporter } from 'nodemailer';
import { RenderedEmail } from './email-templates';

export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');

export interface MailTransport {
  send(to: string, email: RenderedEmail): Promise<void>;
  close?(): void;
}

/** Why a delivery attempt failed, without the recipient or token. */
export interface DeliveryFailure {
  /** Short code stored in email_outbox.last_error_code (≤ 64 chars). */
  code: string;
  /** true: retrying cannot help (5xx from the server, rejected address). */
  permanent: boolean;
}

/**
 * Map a nodemailer error to a storable code. SMTP 5xx replies are permanent
 * (except 421/45x which are 4xx anyway); connection, timeout, auth and 4xx
 * errors are retried with backoff until max_attempts.
 */
export function classifyDeliveryError(error: unknown): DeliveryFailure {
  const err = (error ?? {}) as { responseCode?: unknown; code?: unknown };
  const responseCode = typeof err.responseCode === 'number' ? err.responseCode : undefined;
  const code = typeof err.code === 'string' ? err.code : undefined;
  if (responseCode !== undefined) {
    return { code: `smtp_${responseCode}`, permanent: responseCode >= 500 && responseCode < 600 };
  }
  if (code) {
    return { code: code.toLowerCase().slice(0, 64), permanent: code === 'EENVELOPE' };
  }
  return { code: 'send_failed', permanent: false };
}

export interface SmtpSettings {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  password?: string;
  from: string;
}

export class SmtpMailTransport implements MailTransport {
  private readonly transporter: Transporter;

  constructor(private readonly settings: SmtpSettings) {
    this.transporter = createTransport({
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      // STARTTLS is mandatory when the connection does not start with TLS,
      // except for a local test sink on loopback.
      requireTLS: !settings.secure && !isLoopback(settings.host),
      auth: settings.user ? { user: settings.user, pass: settings.password ?? '' } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }

  async send(to: string, email: RenderedEmail): Promise<void> {
    await this.transporter.sendMail({
      from: this.settings.from,
      to,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
  }

  close(): void {
    this.transporter.close();
  }
}

export function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}
