import type { AlertMailerPort } from '../../../domain/ports/driven/notification.port.js';
import type { EmailAlert } from '../../../domain/notifications/email-alert.js';

export interface GmailConfig {
  user: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  to: string[];
  timeoutMs?: number;
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
// RFC 2047 so non-ASCII subjects survive.
const header = (s: string) =>
  /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`;
const clean = (s: string) => s.replace(/[\r\n]+/g, ' ');

/** Sends alert emails through the Gmail REST API with an OAuth2 refresh token. */
export class GmailMailer implements AlertMailerPort {
  private token?: { value: string; expiresAt: number };
  constructor(private readonly cfg: GmailConfig) {}

  private async accessToken() {
    if (this.token && this.token.expiresAt > Date.now() + 60_000)
      return this.token.value;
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
    if (!res.ok)
      throw new Error(`Gmail OAuth token refresh failed: HTTP ${res.status}`);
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

  async send(alert: EmailAlert) {
    const mime = [
      `From: CHA-BAGAN OPS AI <${clean(this.cfg.user)}>`,
      `To: ${this.cfg.to.map(clean).join(', ')}`,
      `Subject: ${header(clean(alert.subject))}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      ...(alert.level === 'CRITICAL'
        ? ['X-Priority: 1', 'Importance: high']
        : []),
      '',
      b64(alert.text).replace(/.{76}/g, '$&\r\n'),
    ].join('\r\n');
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
  const to = (env.ALERT_EMAIL_TO ?? GMAIL_USER)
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
