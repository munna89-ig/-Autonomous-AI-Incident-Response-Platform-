import type { Team, UserRole } from '../entities/user.entity.js';
import { TEAM_LABELS, toOperatorRole } from '../entities/user.entity.js';
import type { MailMessage } from '../ports/driven/notification.port.js';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderLayout(params: {
  preheader: string;
  badge: string;
  heading: string;
  bodyHtml: string;
  footerNote: string;
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(params.heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:#07190e;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e4e4e7;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(params.preheader)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#07190e;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#0d2315;border:1px solid #1e462d;border-radius:18px;overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 20px;border-bottom:1px solid #1a3b26;background:linear-gradient(135deg,#0f2d1a 0%,#091b10 100%);">
              <div style="font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#7af08f;font-weight:700;">
                CHA-BAGAN OPS AI &bull; ${escapeHtml(params.badge)}
              </div>
              <h1 style="margin:10px 0 0;font-size:22px;line-height:1.3;color:#ffffff;font-weight:700;">
                ${escapeHtml(params.heading)}
              </h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px;font-size:14px;line-height:1.65;color:#d4d4d8;">
              ${params.bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 32px;border-top:1px solid #1a3b26;background-color:#091a10;font-size:12px;line-height:1.5;color:#86a693;">
              <div>${escapeHtml(params.footerNote)}</div>
              <div style="margin-top:6px;color:#5f806c;">&copy; 2026 CHA-BAGAN OPS AI &mdash; Autonomous Service Mesh Operations</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildPasswordResetEmail(params: {
  fullName: string;
  email: string;
  resetUrl: string;
  expiresInMinutes: number;
}): MailMessage {
  const safeName = escapeHtml(params.fullName);
  const safeUrl = escapeHtml(params.resetUrl);
  const subject = '[CHA-BAGAN OPS] Reset your operator console password';

  const text = [
    `Hello ${params.fullName},`,
    '',
    'We received a request to reset the password for your CHA-BAGAN OPS AI operator account.',
    '',
    `Reset your password using this secure link (valid for ${params.expiresInMinutes} minutes):`,
    params.resetUrl,
    '',
    'This link can only be used once. If you did not request a password reset, you can safely ignore this email — your password will remain unchanged.',
    '',
    '-- CHA-BAGAN OPS AI Security',
  ].join('\n');

  const bodyHtml = `
    <p style="margin:0 0 16px;">Hello <strong style="color:#ffffff;">${safeName}</strong>,</p>
    <p style="margin:0 0 20px;">We received a request to reset the password for your CHA-BAGAN OPS AI operator account (<span style="color:#a7f3d0;">${escapeHtml(params.email)}</span>).</p>
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px 0;">
      <tr>
        <td style="border-radius:10px;background-color:#1f8a3b;">
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 26px;font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">
            Reset Password
          </a>
        </td>
      </tr>
    </table>
    <p style="margin:0 0 12px;font-size:13px;color:#a1a1aa;">
      This link expires in <strong style="color:#e4e4e7;">${params.expiresInMinutes} minutes</strong> and can only be used once.
    </p>
    <p style="margin:0 0 10px;font-size:12px;color:#86a693;">If the button does not work, copy and paste this link into your browser:</p>
    <div style="padding:12px 14px;background-color:#07150c;border:1px solid #1e462d;border-radius:8px;word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:#86efac;">
      ${safeUrl}
    </div>
  `;

  return {
    to: params.email,
    subject,
    text,
    html: renderLayout({
      preheader: `Reset your CHA-BAGAN OPS password (expires in ${params.expiresInMinutes} minutes).`,
      badge: 'Account Security',
      heading: 'Reset Your Password',
      bodyHtml,
      footerNote:
        'If you did not request this password reset, no action is required and your credentials remain unchanged.',
    }),
  };
}

export function buildPasswordChangedEmail(params: {
  fullName: string;
  email: string;
  changedAtIso: string;
  loginUrl: string;
}): MailMessage {
  const safeName = escapeHtml(params.fullName);
  const safeUrl = escapeHtml(params.loginUrl);
  const subject = '[CHA-BAGAN OPS] Your password was changed';

  const text = [
    `Hello ${params.fullName},`,
    '',
    `Your CHA-BAGAN OPS AI operator password was successfully updated at ${params.changedAtIso}.`,
    '',
    `You can now sign in at: ${params.loginUrl}`,
    '',
    'If you did not perform this change, contact your SRE / Platform security lead immediately.',
    '',
    '-- CHA-BAGAN OPS AI Security',
  ].join('\n');

  const bodyHtml = `
    <p style="margin:0 0 16px;">Hello <strong style="color:#ffffff;">${safeName}</strong>,</p>
    <p style="margin:0 0 16px;">Your CHA-BAGAN OPS AI operator account password was successfully updated at <code style="color:#a7f3d0;background:#07150c;padding:2px 6px;border-radius:4px;">${escapeHtml(params.changedAtIso)}</code>.</p>
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin:20px 0;">
      <tr>
        <td style="border-radius:10px;background-color:#1f8a3b;">
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">
            Open Operator Console
          </a>
        </td>
      </tr>
    </table>
    <p style="margin:0;font-size:13px;color:#fca5a5;">
      If you did not make this change, contact your SRE or Platform Engineering lead immediately.
    </p>
  `;

  return {
    to: params.email,
    subject,
    text,
    html: renderLayout({
      preheader: 'Security alert: your CHA-BAGAN OPS password was updated.',
      badge: 'Security Notice',
      heading: 'Password Updated Successfully',
      bodyHtml,
      footerNote:
        'You are receiving this automated security alert because your operator password was changed.',
    }),
  };
}

export function buildWelcomeEmail(params: {
  fullName: string;
  email: string;
  role: UserRole;
  teamId: Team | null;
  loginUrl: string;
}): MailMessage {
  const roleLabel = toOperatorRole(params.role);
  const teamLabel = params.teamId
    ? `${TEAM_LABELS[params.teamId]} (${params.teamId})`
    : 'Cross-Team / Unassigned';
  const subject = '[CHA-BAGAN OPS] Welcome to CHA-BAGAN Operator Console';

  const text = [
    `Welcome ${params.fullName},`,
    '',
    'Your CHA-BAGAN OPS AI operator account is ready.',
    '',
    `  Email: ${params.email}`,
    `  Role:  ${roleLabel} (${params.role})`,
    `  Team:  ${teamLabel}`,
    '',
    `Sign in to your console: ${params.loginUrl}`,
    '',
    '-- CHA-BAGAN OPS AI',
  ].join('\n');

  const bodyHtml = `
    <p style="margin:0 0 16px;">Welcome <strong style="color:#ffffff;">${escapeHtml(params.fullName)}</strong>,</p>
    <p style="margin:0 0 18px;">Your CHA-BAGAN OPS AI operator account has been provisioned with the following RBAC profile:</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 22px;background-color:#07150c;border:1px solid #1e462d;border-radius:10px;">
      <tr>
        <td style="padding:12px 16px;font-size:13px;color:#86a693;border-bottom:1px solid #143320;">Role</td>
        <td style="padding:12px 16px;font-size:13px;color:#ffffff;font-weight:600;border-bottom:1px solid #143320;">${escapeHtml(roleLabel)} <span style="color:#7af08f;font-weight:500;">(${escapeHtml(params.role)})</span></td>
      </tr>
      <tr>
        <td style="padding:12px 16px;font-size:13px;color:#86a693;">Team Scope</td>
        <td style="padding:12px 16px;font-size:13px;color:#ffffff;font-weight:600;">${escapeHtml(teamLabel)}</td>
      </tr>
    </table>
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0;">
      <tr>
        <td style="border-radius:10px;background-color:#1f8a3b;">
          <a href="${escapeHtml(params.loginUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">
            Launch Operator Console
          </a>
        </td>
      </tr>
    </table>
  `;

  return {
    to: params.email,
    subject,
    text,
    html: renderLayout({
      preheader: `Your CHA-BAGAN OPS account (${roleLabel}) is ready.`,
      badge: 'Operator Onboarding',
      heading: 'Welcome to CHA-BAGAN OPS AI',
      bodyHtml,
      footerNote:
        'Your RBAC permissions are enforced server-side on every incident, SLO, and remediation action.',
    }),
  };
}
