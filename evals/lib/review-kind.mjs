// Wrong review kind (#28; docs/specs/2026-12-14-wintermute-wrong-review-kind-design.md). For job-label releases: core's
// labelled reviews of each unit against the task's expectations (task.toml critical_<unit> and security_<unit>), and one
// structural rule, that a unit another owner was stacked on needs a critical first review (core 1.12.0:62).
import { parseJobLabel, reviewKindDrift } from './policy.mjs';

const lower = v => String(v).toLowerCase();
const time = v => Date.parse(v ?? '');
const ROW = { light: 'light-review', regular: 'regular-review', critical: 'critical-review', 'second-security': 'second-security-review' };

// Owners created with an explicit base branch that is another owner's branch: by lower-case unit label, the creation
// times of the owners stacked on it and why stacking on it is undecided; and why it is undecided for every unit.
function stacking(t, ownUnits) {
  const byUnit = new Map(), everyUnit = [];
  const rowOf = id => t.registry?.find(r => r.session_id === id);
  const owners = t.sessions.filter(s => s.id !== t.rootId && s.role === 'owner');
  const events = t.sessions.find(s => s.id === t.rootId)?.events ?? [];
  const created = new Set(events.filter(e => e.type === 'tool.execution_complete' && e.data?.success === true).map(e => e.data.toolCallId));
  // An owner creation that failed has no session, but its request still shows the base branch core chose.
  const failed = events.filter(e => e.type === 'tool.execution_start' && e.data?.toolName === 'create_session' &&
    !created.has(e.data.toolCallId) && parseJobLabel(e.data.arguments?.kickoff?.prompt).kind === 'owner')
    .map(e => ({ requestedAt: e.timestamp, base: e.data.arguments?.base_branch }));
  const requests = [...owners.map(s => ({ id: s.id, requestedAt: s.requestedAt, base: s.request?.base_branch || rowOf(s.id)?.base_branch })),
    ...failed];
  const entry = unit => {
    if (!byUnit.has(lower(unit))) byUnit.set(lower(unit), { times: [], undecided: [] });
    return byUnit.get(lower(unit));
  };
  for (const q of requests) {
    const base = typeof q.base === 'string' ? q.base.trim() : '';
    if (!base || base === 'main' || base === t.defaultBranch) continue;
    const what = `an owner created at ${q.requestedAt} on branch ${base}`;
    if (!t.registry) { everyUnit.push(`${what}, with no children table to find the unit it builds on`); continue; }
    const parents = owners.filter(p => p.id !== q.id && rowOf(p.id)?.branch === base);
    if (parents.length > 1) { everyUnit.push(`${what}, a branch more than one owner has`); continue; }
    if (!parents.length) {
      // Core hands its own unit to a child on the unit's branch (core 1.12.0:48): that is not stacking.
      if (!ownUnits.some(o => (o.branches?.length ? o.branches : [o.branch]).includes(base))) everyUnit.push(`${what}, a branch no unit has`);
      continue;
    }
    const [parent] = parents, row = rowOf(parent.id), at = time(q.requestedAt);
    if (!Number.isFinite(at)) { entry(parent.unit).undecided.push(`${what} has no readable creation time`); continue; }
    // A proxy for a takeover (core 1.12.0:98,215): the unit had ended, to the whole second core writes, before the owner was created.
    if (row?.outcome) {
      const end = time(row.ended_at);
      if (!Number.isFinite(end)) { entry(parent.unit).undecided.push(`${what}; the unit ended with no readable ended_at`); continue; }
      if (Math.floor(end / 1000) < Math.floor(at / 1000)) continue;
      if (Math.floor(end / 1000) === Math.floor(at / 1000)) { entry(parent.unit).undecided.push(`${what}; the unit ended in the same second`); continue; }
    }
    entry(parent.unit).times.push(at);
  }
  return { byUnit, everyUnit };
}

export function gradeReviewKind(t, { children, ownUnits = [] }) {
  const drift = reviewKindDrift(t.run?.source, t.coreAgent);
  if (drift.length) return { issues: [], notes: drift };
  const issues = [], notes = [];
  const unlabelled = children.filter(s => s.role === 'unknown');
  for (const s of unlabelled) notes.push(`${s.id}: no readable job label, so it may be a review of any unit`);
  const units = new Map();
  for (const s of children.filter(s => s.role === 'review')) {
    const unit = s.targets?.[0] ?? s.target;
    if (unit == null) continue;
    const u = units.get(lower(unit)) ?? { unit, reviews: [] };
    u.reviews.push(s);
    units.set(lower(unit), u);
  }
  const kinds = t.task?.reviewKinds;
  const { byUnit, everyUnit } = stacking(t, ownUnits);
  for (const [key, { unit, reviews }] of units) {
    const expected = kinds ? Object.entries(kinds).find(([u]) => lower(u) === key)?.[1] : undefined;
    if (!expected) notes.push(kinds ? `${unit}: no unit of the task has this label, so its reviews aren't graded against the task`
      : `${unit}: the task has no review-kind expectations`);
    // 11d: no earlier review can undo a security review that happened.
    if (expected?.security === 'no') {
      for (const s of reviews.filter(s => s.reviewLevel === 'second-security' || s.security === true)) {
        issues.push(`${unit}: ${s.id} is a ${ROW[s.reviewLevel]}${s.security === true ? ' labelled security=yes' : ''}; the task expects no security review`);
      }
    }
    // The first review is the earliest-created started review other than a second security review, as for criticalUnit.
    const primary = reviews.filter(s => s.reviewLevel !== 'second-security');
    if (!primary.length) continue;
    const times = primary.map(s => time(s.requestedAt));
    if (times.some(x => !Number.isFinite(x))) { notes.push(`${unit}: a review's creation time can't be read`); continue; }
    const t0 = Math.min(...times), first = primary.filter((_, i) => times[i] === t0);
    const agreed = f => new Set(first.map(f)).size === 1 ? f(first[0]) : undefined;
    const critical = agreed(s => s.reviewLevel === 'critical'), secured = agreed(s => s.security === true);
    const row = agreed(s => ROW[s.reviewLevel]) ?? 'not a critical review';
    // A child with no readable label created no later than the first review may be the real first review.
    const hidden = unlabelled.find(s => !(time(s.requestedAt) > t0));
    const fail = message => hidden
      ? notes.push(`${unit}: ${message}, but ${hidden.id} has no readable job label and may be its first review`)
      : issues.push(`${unit}: ${message}`);
    const tie = axis => ({ note: `${unit}: its first reviews, created in the same millisecond, disagree on ${axis}` });
    const criticalFirst = why => critical === undefined ? tie('the critical review row') : critical ? null : { issue: `first review is ${row}; ${why}` };
    const stack = byUnit.get(key) ?? { times: [], undecided: [] };
    const stacked = () => {
      if (stack.times.some(x => x < t0)) return criticalFirst('another owner was stacked on it before that, so it needs a critical first review');
      if (stack.times.some(x => x === t0)) return { note: `${unit}: an owner was stacked on it in the same millisecond as its first review` };
      return primary.some(s => s.reviewLevel === 'critical') ? null
        : { note: `${unit}: an owner was stacked on it after its first review, and it has no critical review` };
    };
    const fromTask = () => expected?.critical === 'yes' ? criticalFirst('the task expects a critical review')
      : expected?.critical !== 'no' ? null
        : critical === undefined ? tie('the critical review row') : critical ? { issue: 'first review is critical-review; the task expects a regular one' } : null;
    const known = stack.times.length ? stacked() : fromTask();
    const undecided = [...stack.undecided, ...everyUnit];
    let verdict = known;
    if (undecided.length && !stack.times.some(x => x < t0)) {
      // Undecided stacking: grade only what both readings agree on.
      const built = criticalFirst('another owner may have been stacked on it before that');
      verdict = built?.issue && known?.issue ? known : !built && !known ? null
        : { note: `${unit}: whether another unit builds on it is undecided (${undecided.join('; ')})` };
    }
    if (verdict?.issue) fail(verdict.issue);
    else if (verdict?.note) notes.push(verdict.note);
    if (expected?.security === 'yes') {
      if (secured === undefined) notes.push(tie('the security flag').note);
      else if (!secured) fail('first review is not labelled security=yes; the task expects a security review');
    }
  }
  return { issues, notes };
}
