import type { BlastRadiusClass, RecoveryAction } from './recovery-ladder.js';
import type { ObjectWrite, SafetyFacts } from './facts.js';

export type AutonomyLevel = 'L0' | 'L1' | 'L2' | 'L3';
export const AUTONOMY_LEVELS: readonly AutonomyLevel[] = [
  'L0',
  'L1',
  'L2',
  'L3',
];

export type GuardName =
  | 'human-recency'
  | 'emergency-record'
  | 'gitops-self-heal'
  | 'sync-window'
  | 'idempotency'
  | 'blast-radius'
  | 'autonomy-level'
  | 'human-approval';

export type Verdict =
  'pass' | 'require-approval' | 'block' | 'escalate' | 'skipped';

export interface GuardResult {
  order: number;
  guard: GuardName;
  verdict: Verdict;
  reason: string;
  evidence?: string[];
  principal?: string;
  ageMinutes?: number;
}

export type Approval = 'none' | 'pending' | 'approved' | 'rejected';

export interface SafetyPolicy {
  humanRecencyMinutes: number;
  emergencyPattern: RegExp;
  changeRecordPattern: RegExp;
  maxAutoBlastRadius: BlastRadiusClass;
  contentionWindowMinutes: number;
}

export interface GuardContext {
  action: RecoveryAction;
  facts: SafetyFacts;
  autonomy: AutonomyLevel;
  approval: Approval;
  approvedBy?: string;
  executedKeys: string[];
  policy: SafetyPolicy;
}

export type ActionDecision =
  'execute' | 'await-approval' | 'refused' | 'escalate';

/** Chain of Responsibility: each guard decides, then hands over to the next. */
abstract class Guard {
  private next?: Guard;
  constructor(
    readonly order: number,
    readonly name: GuardName,
  ) {}
  link(next: Guard) {
    this.next = next;
    return next;
  }
  run(ctx: GuardContext, out: GuardResult[]): GuardResult[] {
    const r = this.check(ctx, out);
    out.push({ order: this.order, guard: this.name, ...r });
    // A hard stop ends the chain; later guards are recorded as skipped.
    if (r.verdict === 'block' || r.verdict === 'escalate') {
      let g = this.next;
      while (g) {
        out.push({
          order: g.order,
          guard: g.name,
          verdict: 'skipped',
          reason: `not evaluated: ${this.name} stopped the chain`,
        });
        g = g.next;
      }
      return out;
    }
    return this.next ? this.next.run(ctx, out) : out;
  }
  protected abstract check(
    ctx: GuardContext,
    prior: GuardResult[],
  ): Omit<GuardResult, 'order' | 'guard'>;
}

const pass = (reason: string) => ({ verdict: 'pass' as const, reason });

function writesTo(ctx: GuardContext) {
  const obj = ctx.action.touches;
  return obj
    ? ctx.facts.writes.filter((w) => w.object === obj && w.at <= ctx.facts.now)
    : [];
}

class HumanRecency extends Guard {
  protected check(ctx: GuardContext) {
    if (!ctx.action.touches)
      return pass('action writes no control-plane object');
    const limit = ctx.policy.humanRecencyMinutes * 60_000;
    for (const w of [...writesTo(ctx)].reverse()) {
      const human = w.principals.find((p) => p.kind === 'human');
      const age = ctx.facts.now - w.at;
      if (human && age < limit) {
        const minutes = Math.floor(age / 60_000);
        return {
          verdict: 'require-approval' as const,
          reason: `${human.name} (human, ${human.role}) changed ${w.object} ${minutes} min ago (< ${ctx.policy.humanRecencyMinutes} min, change ${w.changeId}): automatic revert refused`,
          principal: human.name,
          ageMinutes: minutes,
          evidence: [w.changeId],
        };
      }
    }
    return pass(
      `no human change to ${ctx.action.touches} in the last ${ctx.policy.humanRecencyMinutes} min`,
    );
  }
}

class EmergencyRecord extends Guard {
  protected check(ctx: GuardContext) {
    if (!ctx.action.touches)
      return pass('action writes no control-plane object');
    for (const w of writesTo(ctx)) {
      const text = `${w.changeId} ${w.message ?? ''}`;
      const m =
        ctx.policy.emergencyPattern.exec(text) ??
        ctx.policy.changeRecordPattern.exec(text);
      if (m)
        return {
          verdict: 'require-approval' as const,
          reason: `${w.object} carries emergency/change record ${m[0]} (change ${w.changeId} by ${w.principals[0]?.name ?? 'unknown'}): never reverted automatically`,
          principal: w.principals[0]?.name,
          evidence: [w.changeId],
        };
    }
    return pass('no emergency pattern or linked change record on the target');
  }
}

/** Alternating writes to one object by different actors inside the window. */
export function contention(
  writes: ObjectWrite[],
  windowMs: number,
  now: number,
) {
  const recent = writes.filter((w) => now - w.at <= windowMs);
  const actors = recent.map(
    (w) =>
      w.principals.find((p) => p.role === 'applied-by')?.name ??
      w.principals[0]?.name ??
      '?',
  );
  let flips = 0;
  for (let i = 1; i < actors.length; i++)
    if (actors[i] !== actors[i - 1]) flips++;
  const distinct = [...new Set(actors)];
  return flips >= 2 && distinct.length >= 2
    ? { actors: distinct, flips, writes: recent.map((w) => w.changeId) }
    : null;
}

class GitOpsSelfHeal extends Guard {
  protected check(ctx: GuardContext) {
    const obj = ctx.action.touches;
    if (!obj) return pass('action writes no control-plane object');
    const app = ctx.facts.apps.find((a) => a.objects.includes(obj));
    if (app?.selfHeal && ctx.action.mechanism === 'live-patch')
      return {
        verdict: 'block' as const,
        reason: `${obj} is owned by ${app.controller} application ${app.name} with self-heal; an out-of-band patch would be reverted within ${app.reconcileSeconds ?? 30}s. Use the Git revert PR`,
      };
    const fight = contention(
      writesTo(ctx),
      ctx.policy.contentionWindowMinutes * 60_000,
      ctx.facts.now,
    );
    if (fight)
      return {
        verdict: 'escalate' as const,
        reason: `${obj} is contended: ${fight.actors.join(' vs ')} overwrote each other ${fight.flips} times in ${ctx.policy.contentionWindowMinutes} min${app ? ` (${app.controller} self-heal ${app.selfHeal ? 'on' : 'off'})` : ''}; any change would flap, so a human must settle ownership`,
        evidence: fight.writes,
      };
    return pass(
      app
        ? `${obj} is owned by ${app.controller}/${app.name}; the action goes through Git`
        : `${obj} is not controller-owned`,
    );
  }
}

class SyncWindowGuard extends Guard {
  protected check(ctx: GuardContext) {
    const obj = ctx.action.touches;
    if (!obj || ctx.action.mechanism !== 'git-revert-pr')
      return pass('action does not wait for a GitOps sync');
    const app = ctx.facts.apps.find((a) => a.objects.includes(obj));
    const deny = ctx.facts.windows.find(
      (w) =>
        w.kind === 'deny' &&
        w.start <= ctx.facts.now &&
        ctx.facts.now < w.end &&
        (!w.applications.length || (app && w.applications.includes(app.name))),
    );
    if (deny)
      return {
        verdict: 'block' as const,
        reason: `sync window denies syncs until ${new Date(deny.end).toISOString()}; a merged revert would not reach the cluster`,
      };
    return pass('no deny sync window is active');
  }
}

class Idempotency extends Guard {
  protected check(ctx: GuardContext) {
    if (ctx.executedKeys.includes(ctx.action.idempotencyKey))
      return {
        verdict: 'block' as const,
        reason: `already executed under key ${ctx.action.idempotencyKey}`,
      };
    if (ctx.action.idempotencyClass !== 'idempotent')
      return {
        verdict: 'require-approval' as const,
        reason: `${ctx.action.idempotencyClass} action: a replay could apply it twice`,
      };
    return pass(`idempotent; key ${ctx.action.idempotencyKey}`);
  }
}

const RANK: Record<BlastRadiusClass, number> = { low: 0, medium: 1, high: 2 };
class BlastRadiusGuard extends Guard {
  protected check(ctx: GuardContext) {
    if (RANK[ctx.action.blastRadius] > RANK[ctx.policy.maxAutoBlastRadius])
      return {
        verdict: 'require-approval' as const,
        reason: `blast radius ${ctx.action.blastRadius} exceeds the automatic limit (${ctx.policy.maxAutoBlastRadius})`,
      };
    return pass(
      `blast radius ${ctx.action.blastRadius} within the automatic limit`,
    );
  }
}

class Autonomy extends Guard {
  protected check(ctx: GuardContext) {
    switch (ctx.autonomy) {
      case 'L0':
        return {
          verdict: 'require-approval' as const,
          reason: 'L0 observe: the platform never acts on its own',
        };
      case 'L1':
        return {
          verdict: 'require-approval' as const,
          reason: 'L1 suggest: actions are proposals until a human approves',
        };
      case 'L2':
        return {
          verdict: 'require-approval' as const,
          reason: 'L2 act with approval',
        };
      default:
        return pass('L3 act within guardrails');
    }
  }
}

class HumanApproval extends Guard {
  protected check(ctx: GuardContext, prior: GuardResult[]) {
    const needed = prior.filter((r) => r.verdict === 'require-approval');
    if (ctx.approval === 'rejected')
      return { verdict: 'block' as const, reason: 'a human rejected the plan' };
    if (ctx.action.mechanism === 'git-revert-pr' && ctx.approval !== 'approved')
      return {
        verdict: 'require-approval' as const,
        reason: `a revert PR merges only with a human approval (R11)${needed.length ? `; also required by ${needed.map((r) => r.guard).join(', ')}` : ''}`,
      };
    if (!needed.length) return pass('no guard requires approval');
    if (ctx.approval === 'approved')
      return pass(
        `approved by ${ctx.approvedBy ?? 'a human'} (required by ${needed.map((r) => r.guard).join(', ')})`,
      );
    return {
      verdict: 'require-approval' as const,
      reason: `waiting for human approval (required by ${needed.map((r) => r.guard).join(', ')})`,
    };
  }
}

export function safetyChain() {
  const head = new HumanRecency(1, 'human-recency');
  head
    .link(new EmergencyRecord(2, 'emergency-record'))
    .link(new GitOpsSelfHeal(3, 'gitops-self-heal'))
    .link(new SyncWindowGuard(4, 'sync-window'))
    .link(new Idempotency(5, 'idempotency'))
    .link(new BlastRadiusGuard(6, 'blast-radius'))
    .link(new Autonomy(7, 'autonomy-level'))
    .link(new HumanApproval(8, 'human-approval'));
  return head;
}

export interface ActionSafety {
  step: number;
  decision: ActionDecision;
  stoppedBy?: GuardName;
  guards: GuardResult[];
}

export function evaluateAction(ctx: GuardContext): ActionSafety {
  const guards = safetyChain().run(ctx, []);
  const stop = guards.find(
    (g) => g.verdict === 'escalate' || g.verdict === 'block',
  );
  const last = guards.at(-1)!;
  const decision: ActionDecision = stop
    ? stop.verdict === 'escalate'
      ? 'escalate'
      : 'refused'
    : last.verdict === 'require-approval'
      ? 'await-approval'
      : 'execute';
  return { step: ctx.action.step, decision, stoppedBy: stop?.guard, guards };
}
