import type { Fields, Json } from '../entities/audit-event.entity.js';
import { INCIDENT_PREFIX } from '../incident/incident.js';

/**
 * Which events warrant notifying a human operator by email:
 * - CRITICAL: SEV-1 outage, emergency Kill Switch engaged, post-push error auto-healed
 * - ACTION_REQUIRED: human decision needed (approval requested, git commit staged, verified patch ready, review requested, reopened)
 * - HIGH: escalation, prompt injection blocked, source patch rollback
 * - IMPORTANT: live source patched, critical auto-heal, kill switch released, test alert
 * Everything routine stays in-app only, preventing alert fatigue.
 */
export type AlertLevel = 'CRITICAL' | 'HIGH' | 'ACTION_REQUIRED' | 'IMPORTANT';

export interface EmailAlert {
  level: AlertLevel;
  incidentId: string | null;
  caseId?: string | null;
  eventType?: string;
  actionUrl?: string;
  subject: string;
  text: string;
  html?: string;
}

export interface OutboxMessage {
  stream: string;
  type: string;
  payload: Fields;
}

export interface EmailAlertOptions {
  appBaseUrl?: string;
}

const DEFAULT_APP_URL = 'http://localhost:3001';

const str = (v: Json | undefined) =>
  v === undefined || v === null
    ? ''
    : typeof v === 'string'
      ? v
      : JSON.stringify(v);

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function incidentOf(m: OutboxMessage) {
  const fromPayload = str(m.payload.incidentId) || str(m.payload.linkedIncidentId);
  if (fromPayload) return fromPayload;
  return m.stream.startsWith(INCIDENT_PREFIX)
    ? m.stream.slice(INCIDENT_PREFIX.length)
    : null;
}

function caseOf(m: OutboxMessage): string | null {
  const fromPayload = str(m.payload.caseId);
  if (fromPayload) return fromPayload;
  return m.stream.startsWith('self-heal/')
    ? m.stream.slice('self-heal/'.length)
    : null;
}

interface Classification {
  level: AlertLevel;
  headline: string;
  action: string;
  route: string;
  ctaLabel: string;
}

function classify(m: OutboxMessage): Classification | null {
  const p = m.payload;
  switch (m.type) {
    case 'incident.opened':
      return p.severity === 'SEV-1'
        ? {
            level: 'CRITICAL',
            headline: 'SEV-1 incident detected',
            action:
              'User-visible error budget is burning above the page threshold.',
            route: '/incidents',
            ctaLabel: 'Open Incident Console',
          }
        : null;
    case 'severity.changed':
      return p.to === 'SEV-1'
        ? {
            level: 'CRITICAL',
            headline: 'Incident raised to SEV-1',
            action: 'Severity was raised to SEV-1.',
            route: '/incidents',
            ctaLabel: 'Open Incident Console',
          }
        : null;
    case 'incident.escalated':
    case 'incident.approval_timeout_escalated':
      return {
        level: 'HIGH',
        headline: 'Incident escalated - a human owns the outcome',
        action:
          'Automatic handling has stopped. Review the evidence and resume ownership or close.',
        route: '/incidents',
        ctaLabel: 'Review Escalated Incident',
      };
    case 'approval.requested':
      return {
        level: 'ACTION_REQUIRED',
        headline: 'Approval required',
        action:
          'A recovery action is waiting for human approval before it can execute.',
        route: '/incidents',
        ctaLabel: 'Approve or Reject Plan',
      };
    case 'review.requested':
      return {
        level: 'ACTION_REQUIRED',
        headline: 'Human review required',
        action:
          'The platform declined to act on the evidence. A human must review the attribution or plan.',
        route: '/incidents',
        ctaLabel: 'Review Evidence',
      };
    case 'incident.reopened':
      return {
        level: 'ACTION_REQUIRED',
        headline: 'Incident reopened - needs review',
        action:
          'Recovery did not hold. The prior attribution needs human review before re-planning.',
        route: '/incidents',
        ctaLabel: 'Inspect Reopened Incident',
      };
    case 'kill_switch.engaged':
      return {
        level: 'CRITICAL',
        headline: 'Emergency Kill Switch ENGAGED',
        action:
          'All autonomous agent execution is halted at L0 Observe until an SRE/Platform operator releases the kill switch.',
        route: '/',
        ctaLabel: 'Open Operator Console',
      };
    case 'kill_switch.released':
      return {
        level: 'IMPORTANT',
        headline: 'Kill Switch released',
        action:
          'Supervised autonomy has been restored by an authorized operator.',
        route: '/',
        ctaLabel: 'Open Operator Console',
      };
    case 'self_heal.commit_staged':
      return {
        level: 'ACTION_REQUIRED',
        headline: 'Git commit waiting for approval',
        action:
          'Review and click Approve & Push Commit (or Reject) in GLITCH AGENT. Post-push errors will auto-heal if detected.',
        route: '/self-heal',
        ctaLabel: 'Review & Approve Commit',
      };
    case 'self_heal.patch_awaiting_approval':
      return {
        level: 'ACTION_REQUIRED',
        headline: 'GLITCH AGENT verified source patch awaiting approval',
        action:
          'Sandbox compile and tests passed. Human approval is required to apply the patch to live source code.',
        route: '/self-heal',
        ctaLabel: 'Inspect & Apply Patch',
      };
    case 'self_heal.awaiting_approval':
      return {
        level: 'ACTION_REQUIRED',
        headline: 'GLITCH AGENT remediation waiting for approval',
        action:
          'GLITCH AGENT prepared a remediation plan that requires human sign-off under the active autonomy level.',
        route: '/self-heal',
        ctaLabel: 'Review Plan in GLITCH AGENT',
      };
    case 'self_heal.post_push_error_auto_healed':
      return {
        level: 'CRITICAL',
        headline: 'Post-push error detected and auto-healed by GLITCH AGENT',
        action:
          'An approved git push triggered a runtime error. GLITCH AGENT automatically diagnosed, verified, and healed the fault.',
        route: '/self-heal',
        ctaLabel: 'Inspect Auto-Heal Proof',
      };
    case 'self_heal.source_patched':
      return {
        level: 'IMPORTANT',
        headline: 'GLITCH AGENT patched live source file',
        action:
          'A sandbox-verified fix was applied to source code with an immutable SHA-256 rollback snapshot.',
        route: '/self-heal',
        ctaLabel: 'Inspect Live Diff & Snapshot',
      };
    case 'self_heal.auto_rolled_back':
    case 'self_heal.rolled_back':
      return {
        level: 'HIGH',
        headline: 'Source patch rolled back to pre-patch snapshot',
        action:
          'The patched source file was restored cleanly to its verified pre-patch SHA-256 snapshot.',
        route: '/self-heal',
        ctaLabel: 'Inspect Rollback Details',
      };
    case 'self_heal.escalated':
      return {
        level: 'HIGH',
        headline: 'GLITCH AGENT escalated case for human decision',
        action:
          'Autonomous healing stopped safely within guardrail/budget limits. Manual operator review is needed.',
        route: '/self-heal',
        ctaLabel: 'Inspect Escalated Case',
      };
    case 'self_heal.prompt_injection_blocked':
      return {
        level: 'HIGH',
        headline: '5-Layer Shield blocked prompt injection attempt',
        action:
          'Untrusted instructions inside an error or webhook payload were quarantined by Guardrail Layer 1.',
        route: '/self-heal',
        ctaLabel: 'Inspect Shield Telemetry',
      };
    case 'self_heal.resolved_auto':
      return p.severity === 'SEV-1' || p.severity === 'SEV-2'
        ? {
            level: 'IMPORTANT',
            headline: 'GLITCH AGENT auto-healed backend incident',
            action:
              'A production backend fault was detected, mitigated, and verified automatically.',
            route: '/self-heal',
            ctaLabel: 'View Verification Proof',
          }
        : null;
    case 'self_heal.test_alert':
      return {
        level: 'IMPORTANT',
        headline: 'GLITCH AGENT email alert test verified',
        action:
          'Critical decision and important event email notifications are active and connected.',
        route: '/self-heal',
        ctaLabel: 'Open GLITCH AGENT',
      };
    default:
      return null;
  }
}

function levelColors(level: AlertLevel): {
  bg: string;
  fg: string;
  border: string;
  cta: string;
} {
  switch (level) {
    case 'CRITICAL':
      return {
        bg: '#4c1414',
        fg: '#fecaca',
        border: '#dc2626',
        cta: '#dc2626',
      };
    case 'ACTION_REQUIRED':
      return {
        bg: '#47300d',
        fg: '#fde68a',
        border: '#d97706',
        cta: '#d97706',
      };
    case 'HIGH':
      return {
        bg: '#4a2011',
        fg: '#fed7aa',
        border: '#ea580c',
        cta: '#ea580c',
      };
    case 'IMPORTANT':
      return {
        bg: '#123822',
        fg: '#bbf7d0',
        border: '#22c55e',
        cta: '#1f8a3b',
      };
  }
}

function renderAlertHtml(params: {
  level: AlertLevel;
  headline: string;
  action: string;
  eventType: string;
  incidentId: string | null;
  caseId: string | null;
  details: [string, string][];
  actionUrl: string;
  ctaLabel: string;
}): string {
  const palette = levelColors(params.level);
  const rowsHtml = params.details
    .slice(0, 10)
    .map(
      ([k, v]) => `
      <tr>
        <td style="padding:10px 14px;font-size:12px;color:#86a693;border-bottom:1px solid #143320;white-space:nowrap;vertical-align:top;">${escapeHtml(k)}</td>
        <td style="padding:10px 14px;font-size:12px;color:#f4f4f5;border-bottom:1px solid #143320;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;word-break:break-word;">${escapeHtml(v)}</td>
      </tr>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(params.headline)}</title>
</head>
<body style="margin:0;padding:0;background-color:#07190e;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e4e4e7;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#07190e;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#0d2315;border:1px solid #1e462d;border-radius:18px;overflow:hidden;">
          <tr>
            <td style="padding:24px 28px 18px;border-bottom:1px solid #1a3b26;background:linear-gradient(135deg,#0f2d1a 0%,#091b10 100%);">
              <div style="margin-bottom:10px;">
                <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:${palette.bg};border:1px solid ${palette.border};color:${palette.fg};font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;">
                  ${escapeHtml(params.level)}
                </span>
                <span style="margin-left:8px;font-size:11px;letter-spacing:0.1em;text-transform:uppercase;color:#7af08f;font-weight:700;">
                  CHA-BAGAN OPS · GLITCH AGENT
                </span>
              </div>
              <h1 style="margin:6px 0 0;font-size:20px;line-height:1.35;color:#ffffff;font-weight:700;">
                ${escapeHtml(params.headline)}
              </h1>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 28px;font-size:14px;line-height:1.6;color:#d4d4d8;">
              <p style="margin:0 0 18px;">${escapeHtml(params.action)}</p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px;background-color:#07150c;border:1px solid #1e462d;border-radius:10px;overflow:hidden;">
                <tr>
                  <td style="padding:10px 14px;font-size:12px;color:#86a693;border-bottom:1px solid #143320;">Event</td>
                  <td style="padding:10px 14px;font-size:12px;color:#7af08f;border-bottom:1px solid #143320;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-weight:600;">${escapeHtml(params.eventType)}</td>
                </tr>
                ${
                  params.incidentId
                    ? `<tr>
                  <td style="padding:10px 14px;font-size:12px;color:#86a693;border-bottom:1px solid #143320;">Incident</td>
                  <td style="padding:10px 14px;font-size:12px;color:#ffffff;border-bottom:1px solid #143320;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">${escapeHtml(params.incidentId)}</td>
                </tr>`
                    : ''
                }
                ${
                  params.caseId
                    ? `<tr>
                  <td style="padding:10px 14px;font-size:12px;color:#86a693;border-bottom:1px solid #143320;">GLITCH Case</td>
                  <td style="padding:10px 14px;font-size:12px;color:#ffffff;border-bottom:1px solid #143320;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">${escapeHtml(params.caseId)}</td>
                </tr>`
                    : ''
                }
                ${rowsHtml}
              </table>
              <table role="presentation" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="border-radius:10px;background-color:${palette.cta};">
                    <a href="${escapeHtml(params.actionUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;font-size:13px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">
                      ${escapeHtml(params.ctaLabel)}
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;border-top:1px solid #1a3b26;background-color:#091a10;font-size:11px;color:#86a693;">
              Automated critical alert from CHA-BAGAN OPS AI · GLITCH AGENT
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function emailAlertFor(
  m: OutboxMessage,
  opts?: EmailAlertOptions,
): EmailAlert | null {
  const c = classify(m);
  if (!c) return null;
  const incidentId = incidentOf(m);
  const caseId = caseOf(m);
  const ref = incidentId ?? caseId;
  const baseUrl = (opts?.appBaseUrl?.trim() || DEFAULT_APP_URL).replace(
    /\/+$/,
    '',
  );
  const actionUrl = `${baseUrl}${c.route}`;
  const subject = `[CHA-BAGAN OPS][${c.level}] ${c.headline}${ref ? ` - ${ref}` : ''}`;
  const detailPairs: [string, string][] = Object.entries(m.payload)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => [k, str(v).slice(0, 500)]);
  const details = detailPairs.map(([k, v]) => `  ${k}: ${v}`);
  const text = [
    c.headline,
    '',
    c.action,
    '',
    `Incident: ${incidentId ?? 'n/a'}`,
    ...(caseId ? [`Case:     ${caseId}`] : []),
    `Event:    ${m.type}`,
    `Level:    ${c.level}`,
    `Console:  ${actionUrl}`,
    '',
    'Details:',
    ...(details.length ? details : ['  (none)']),
    '',
    '-- CHA-BAGAN OPS AI · GLITCH AGENT',
  ].join('\n');
  const html = renderAlertHtml({
    level: c.level,
    headline: c.headline,
    action: c.action,
    eventType: m.type,
    incidentId,
    caseId,
    details: detailPairs,
    actionUrl,
    ctaLabel: c.ctaLabel,
  });
  return {
    level: c.level,
    incidentId,
    caseId,
    eventType: m.type,
    actionUrl,
    subject,
    text,
    html,
  };
}
