import { Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type {
  AlertMailerPort,
  MailMessage,
  TransactionalMailerPort,
} from '../../../domain/ports/driven/notification.port.js';
import type { EmailAlert } from '../../../domain/notifications/email-alert.js';

export interface GmailOAuthConfig {
  user: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  timeoutMs?: number;
}

export interface GmailConfig extends GmailOAuthConfig {
  to: string[];
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const wrap76 = (s: string) => s.replace(/.{76}/g, '$&\r\n');
// RFC 2047 so non-ASCII subjects survive.
const header = (s: string) =>
  /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`;
const clean = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

function buildMimeMessage(params: {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  extraHeaders?: string[];
}): string {
  const baseHeaders = [
    `From: CHA-BAGAN OPS AI <${clean(params.from)}>`,
    `To: ${clean(params.to)}`,
    `Subject: ${header(clean(params.subject))}`,
    'MIME-Version: 1.0',
    ...(params.extraHeaders ?? []),
  ];

  if (!params.html) {
    return [
      ...baseHeaders,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      wrap76(b64(params.text)),
    ].join('\r\n');
  }

  const boundary = `chabagan_${randomBytes(12).toString('hex')}`;
  return [
    ...baseHeaders,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(b64(params.text)),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(b64(params.html)),
    '',
    `--${boundary}--`,
  ].join('\r\n');
}

class GmailOAuthTransport {
  private token?: { value: string; expiresAt: number };
  constructor(protected readonly cfg: GmailOAuthConfig) {}

  protected async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) {
      return this.token.value;
    }
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.cfg.clientId,
        client_secret: this.cfg.clientSecret,
        refresh_token: this.cfg.refreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10_000),
    });
    if (!res.ok) {
      throw new Error(`Gmail OAuth token refresh failed: HTTP ${res.status}`);
    }
    const body = (await res.json()) as {
      access_token: string;
      expires_in: number;
    };
    this.token = {
      value: body.access_token,
      expiresAt: Date.now() + body.expires_in * 1000,
    };
    return this.token.value;
  }

  protected async sendRawMime(mime: string): Promise<void> {
    const res = await fetch(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await this.accessToken()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ raw: b64url(mime) }),
        signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10_000),
      },
    );
    if (!res.ok) {
      if (res.status === 401) this.token = undefined;
      throw new Error(`Gmail send failed: HTTP ${res.status}`);
    }
  }
}

/** Sends alert emails through the Gmail REST API with an OAuth2 refresh token. */
export class GmailMailer
  extends GmailOAuthTransport
  implements AlertMailerPort
{
  constructor(private readonly alertCfg: GmailConfig) {
    super(alertCfg);
  }

  recipients(): string[] {
    return [...this.alertCfg.to];
  }

  async send(alert: EmailAlert, recipientsOverride?: string[]) {
    const targets =
      recipientsOverride && recipientsOverride.length > 0
        ? recipientsOverride
        : this.alertCfg.to;
    const mime = buildMimeMessage({
      from: this.alertCfg.user,
      to: targets.map(clean).join(', '),
      subject: alert.subject,
      text: alert.text,
      html: alert.html,
      extraHeaders:
        alert.level === 'CRITICAL'
          ? ['X-Priority: 1', 'Importance: high']
          : undefined,
    });
    await this.sendRawMime(mime);
  }
}

/** Sends transactional auth & security emails (multipart text + HTML) via Gmail REST API with retries. */
export class GmailTransactionalMailer
  extends GmailOAuthTransport
  implements TransactionalMailerPort
{
  private readonly logger = new Logger(GmailTransactionalMailer.name);

  constructor(cfg: GmailOAuthConfig, private readonly maxAttempts = 3) {
    super(cfg);
  }

  async sendMail(message: MailMessage): Promise<void> {
    const mime = buildMimeMessage({
      from: this.cfg.user,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });

    let lastError: unknown;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      try {
        await this.sendRawMime(mime);
        this.logger.log(
          `Transactional email sent to ${clean(message.to)}: ${clean(message.subject)}`,
        );
        return;
      } catch (err) {
        lastError = err;
        const reason = err instanceof Error ? err.message : String(err);
        if (attempt === this.maxAttempts) {
          this.logger.error(
            `Transactional email failed after ${this.maxAttempts} attempts (${reason}): ${clean(message.subject)}`,
          );
        } else {
          await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('Failed to send transactional email');
  }
}

/** Local development fallback mailer when Gmail OAuth credentials are absent outside production. */
export class ConsoleDevMailer implements TransactionalMailerPort {
  private readonly logger = new Logger(ConsoleDevMailer.name);

  async sendMail(message: MailMessage): Promise<void> {
    this.logger.warn(
      `[DEV MAILER] To: ${message.to} | Subject: ${message.subject}\n${message.text}`,
    );
  }
}

export function resolveAlertEmailSummary(
  env: NodeJS.ProcessEnv = process.env,
): {
  enabled: boolean;
  configured: boolean;
  provider: 'gmail-oauth' | 'console-log' | 'disabled';
  recipients: string[];
} {
  if (env.ALERT_EMAIL_ENABLED === 'false') {
    return { enabled: false, configured: false, provider: 'disabled', recipients: [] };
  }
  const {
    GMAIL_USER,
    GMAIL_CLIENT_ID,
    GMAIL_CLIENT_SECRET,
    GMAIL_REFRESH_TOKEN,
  } = env;
  const configured = Boolean(
    GMAIL_USER && GMAIL_CLIENT_ID && GMAIL_CLIENT_SECRET && GMAIL_REFRESH_TOKEN,
  );
  const rawTo = env.ALERT_EMAIL_TO?.trim() || GMAIL_USER?.trim() || '';
  const recipients = rawTo
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    enabled: true,
    configured: configured && recipients.length > 0,
    provider: configured && recipients.length > 0 ? 'gmail-oauth' : 'console-log',
    recipients,
  };
}

/**
 * Builds a mailer from GMAIL_* env vars, or returns undefined when email is
 * not configured. ALERT_EMAIL_TO (comma-separated) defaults to GMAIL_USER.
 */
export function gmailMailerFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): GmailMailer | undefined {
  const {
    GMAIL_USER,
    GMAIL_CLIENT_ID,
    GMAIL_CLIENT_SECRET,
    GMAIL_REFRESH_TOKEN,
  } = env;
  if (env.ALERT_EMAIL_ENABLED === 'false') return undefined;
  if (
    !GMAIL_USER ||
    !GMAIL_CLIENT_ID ||
    !GMAIL_CLIENT_SECRET ||
    !GMAIL_REFRESH_TOKEN
  )
    return undefined;
  const rawTo = env.ALERT_EMAIL_TO?.trim() || GMAIL_USER.trim();
  const to = rawTo
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!to.length) return undefined;
  return new GmailMailer({
    user: GMAIL_USER,
    clientId: GMAIL_CLIENT_ID,
    clientSecret: GMAIL_CLIENT_SECRET,
    refreshToken: GMAIL_REFRESH_TOKEN,
    to,
  });
}

/**
 * Builds a transactional mailer for auth workflows (password reset, onboarding, security notices).
 * Uses Gmail OAuth2 REST API when GMAIL_* env vars are set; falls back to ConsoleDevMailer outside production.
 */
export function transactionalMailerFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): TransactionalMailerPort | undefined {
  if (env.AUTH_EMAIL_ENABLED === 'false') return undefined;
  const {
    GMAIL_USER,
    GMAIL_CLIENT_ID,
    GMAIL_CLIENT_SECRET,
    GMAIL_REFRESH_TOKEN,
  } = env;
  if (
    GMAIL_USER &&
    GMAIL_CLIENT_ID &&
    GMAIL_CLIENT_SECRET &&
    GMAIL_REFRESH_TOKEN
  ) {
    return new GmailTransactionalMailer({
      user: GMAIL_USER,
      clientId: GMAIL_CLIENT_ID,
      clientSecret: GMAIL_CLIENT_SECRET,
      refreshToken: GMAIL_REFRESH_TOKEN,
    });
  }
  if (env.NODE_ENV === 'production') {
    return undefined;
  }
  return new ConsoleDevMailer();
}
