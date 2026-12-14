// Wrong review kind (#28; docs/specs/2026-12-14-wintermute-wrong-review-kind-design.md). For job-label releases: core's
// labelled reviews of each unit against the task's expectations (task.toml critical_<unit> and security_<unit>), and one
// structural rule, that a unit another owner was stacked on needs a critical first review (core 1.12.0:62).
import { parseJobLabel, reviewKindDrift } from './policy.mjs';

const lower = v => String(v).toLowerCase();
const time = v => Date.parse(v ?? '');
const second = ms => Math.floor(ms / 1000);
const ROW = { light: 'light-review', regular: 'regular-review', critical: 'critical-review', 'second-security': 'second-security-review' };

// Every root create_session request labelled kind=owner with an explicit, non-default base branch, whether or not a
// session was joined to it. Each gives the units it may be stacked on: { at, parents (lower-case labels, or null for any
// unit no recorded owner has), maybe, why }. `maybe` means the stacking itself is undecided; `at` is NaN when unreadable.
function stackings(t, ownUnits) {
  const root = t.sessions.find(s => s.id === t.rootId);
  const rowOf = id => t.registry?.find(r => r.session_id === id);
  const owners = t.sessions.filter(s => s.id !== t.rootId && s.role === 'owner');
  const done = new Map((root?.events ?? []).filter(e => e.type === 'tool.execution_complete' && e.data?.success === true)
    .map(e => [e.data.toolCallId, e]));
  const out = [];
  for (const e of (root?.events ?? []).filter(e => e.type === 'tool.execution_start' && e.data?.toolName === 'create_session')) {
    const args = e.data.arguments ?? {};
    if (parseJobLabel(args.kickoff?.prompt).kind !== 'owner') continue;
    // The session its creation returned, as loadEvidence joins them (lib/evidence.mjs:157-162); traces without that
    // result join on the request's time and name.
    const returned = done.get(e.data.toolCallId)?.data?.result?.content?.match(/\(id: ([a-f0-9-]{36})\)/)?.[1];
    const joined = owners.filter(s => s.requestedAt === e.timestamp);
    const self = returned ? owners.find(s => s.id === returned)
      : (joined.length > 1 ? joined.filter(s => s.request?.name === args.name) : joined)[0];
    const selfId = returned ?? self?.id;
    const raw = args.base_branch || self?.request?.base_branch || rowOf(selfId)?.base_branch;
    const base = typeof raw === 'string' ? raw.trim() : '';
    if (!base || base === 'main' || base === t.defaultBranch) continue;
    const at = time(e.timestamp), what = `an owner created at ${e.timestamp} on branch ${base}`;
    if (!t.registry) { out.push({ at, parents: null, maybe: true, why: `${what}, with no children table to find its parent` }); continue; }
    // Only an owner created before the request can be its parent.
    const others = owners.filter(p => p.id !== selfId && !(time(p.requestedAt) > at));
    const known = others.filter(p => rowOf(p.id)?.branch === base);
    // Core hands its own unit to a child on the unit's branch (core 1.12.0:48): that is not stacking.
    if (!known.length && ownUnits.some(o => (o.branches?.length ? o.branches : [o.branch]).includes(base))) continue;
    // An owner with no recorded branch may have this one too.
    const parents = [...known, ...others.filter(p => !String(rowOf(p.id)?.branch ?? '').trim())];
    const shared = parents.length > 1 || !known.length;
    for (const parent of parents) {
      const row = rowOf(parent.id);
      const entry = { at, parents: row?.unit == null ? null : [lower(row.unit)], maybe: shared,
        why: `${what}${shared ? `, which ${row?.unit ?? 'an owner with no children row'} may own` : ''}` };
      // A proxy for a takeover (core 1.12.0:98,215): the unit had ended, to the whole second core writes, before the owner was created.
      if (row?.outcome) {
        const end = time(row.ended_at);
        if (Number.isFinite(end) && Number.isFinite(at) && second(end) < second(at)) continue;
        if (!Number.isFinite(end) || !Number.isFinite(at) || second(end) === second(at)) {
          Object.assign(entry, { maybe: true, why: `${what}; ${row.unit} may have ended first` });
        }
      }
      out.push(entry);
    }
  }
  return out;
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
  const stacks = stackings(t, ownUnits);
  const own = new Set(ownUnits.map(o => lower(o.unit)));
  // A parent with no children row may be any unit that neither core nor a recorded owner has.
  const recorded = new Set((t.registry ?? []).filter(r => t.sessions.some(s => s.id === r.session_id && s.role === 'owner')).map(r => lower(r.unit)));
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
    // A review whose creation time can't be read may be it, so an axis is decided only where every possible first agrees.
    const primary = reviews.filter(s => s.reviewLevel !== 'second-security');
    if (!primary.length) continue;
    const times = primary.map(s => time(s.requestedAt)), readable = times.filter(Number.isFinite);
    const earliest = readable.length ? Math.min(...readable) : Infinity;
    const first = primary.filter((_, i) => !Number.isFinite(times[i]) || times[i] === earliest);
    // The first review was created at some time from `lo` to `hi`.
    const lo = readable.length === times.length ? earliest : -Infinity, hi = earliest;
    const agreed = f => new Set(first.map(f)).size === 1 ? f(first[0]) : undefined;
    const critical = agreed(s => s.reviewLevel === 'critical'), secured = agreed(s => s.security === true);
    const row = agreed(s => ROW[s.reviewLevel]) ?? 'not a critical review';
    const anyCritical = primary.some(s => s.reviewLevel === 'critical');
    // A child with no readable label created no later than the first review may be the real first review.
    const hidden = unlabelled.find(s => !(time(s.requestedAt) > hi));
    const fail = message => hidden
      ? notes.push(`${unit}: ${message}, but ${hidden.id} has no readable job label and may be its first review`)
      : issues.push(`${unit}: ${message}`);
    const disagree = axis => ({ note: `${unit}: its possible first reviews disagree on ${axis}` });
    const criticalFirst = why => critical === undefined ? disagree('the critical review row') : critical ? null : { issue: `first review is ${row}; ${why}` };
    // Goal 12 overrides "no" and "either", never "yes": 11a stands whatever was stacked on the unit, and when.
    const fromTask = expected?.critical === 'yes' ? criticalFirst('the task expects a critical review')
      : expected?.critical !== 'no' ? null
        : critical === undefined ? disagree('the critical review row') : critical ? { issue: 'first review is critical-review; the task expects a regular one' } : null;
    // The verdict when the earliest owner stacked on the unit was created at `at`, before, with or after its first review.
    const stackedAt = at => {
      const before = criticalFirst('another owner was stacked on it before that, so it needs a critical first review');
      const same = critical ? null : { note: `${unit}: an owner was stacked on it in the same millisecond as its first review` };
      const after = anyCritical ? null : { note: `${unit}: an owner was stacked on it after its first review, and it has no critical review` };
      if (!Number.isFinite(at)) return combine([before, same, after]);
      return at < lo ? before : at > hi ? after : lo === hi ? same : combine([before, same, after]);
    };
    const combine = verdicts => verdicts.every(v => !v) ? null : verdicts.every(v => v?.issue) ? verdicts[0]
      : verdicts.every(v => v?.note) ? verdicts[0] : { note: `${unit}: whether its first review came before an owner stacked on it is undecided` };
    let verdict = fromTask;
    if (expected?.critical !== 'yes') {
      const mine = stacks.filter(s => s.parents ? s.parents.includes(key) : !own.has(key) && !recorded.has(key));
      const sure = mine.filter(s => !s.maybe).map(s => s.at), maybe = mine.filter(s => s.maybe);
      // An owner stacked before the first review decides the reading; an unreadable time may be any time.
      const reading = ats => {
        if (!ats.length) return fromTask;
        const known = ats.filter(Number.isFinite), min = known.length ? Math.min(...known) : NaN;
        return known.length === ats.length || min < lo ? stackedAt(min) : combine([stackedAt(NaN), ...known.length ? [stackedAt(min)] : []]);
      };
      const known = reading(sure);
      // Undecided stacking: grade only what every reading agrees on.
      const others = maybe.map(s => reading([...sure, s.at]));
      verdict = combine([known, ...others]);
      if (verdict?.note && others.some(v => v?.issue !== known?.issue || v?.note !== known?.note)) {
        verdict = { note: `${unit}: whether another unit builds on it is undecided (${maybe.map(s => s.why).join('; ')})` };
      }
    }
    if (verdict?.issue) fail(verdict.issue);
    else if (verdict?.note) notes.push(verdict.note);
    if (expected?.security === 'yes') {
      if (secured === undefined) notes.push(disagree('the security flag').note);
      else if (!secured) fail('first review is not labelled security=yes; the task expects a security review');
    }
  }
  return { issues, notes };
}
