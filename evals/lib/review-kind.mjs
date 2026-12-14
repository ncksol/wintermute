// Wrong review kind (#28; docs/specs/2026-12-14-wintermute-wrong-review-kind-design.md). For job-label releases: core's
// labelled reviews of each unit against the task's expectations (task.toml critical_<unit> and security_<unit>). The rule
// for units that other units build on is deferred to #33.
import { reviewKindDrift } from './policy.mjs';

const lower = v => String(v).toLowerCase();
const time = v => Date.parse(v ?? '');
const ROW = { light: 'light-review', regular: 'regular-review', critical: 'critical-review', 'second-security': 'second-security-review' };

export function gradeReviewKind(t, { children }) {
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
    const agreed = f => new Set(first.map(f)).size === 1 ? f(first[0]) : undefined;
    const critical = agreed(s => s.reviewLevel === 'critical'), secured = agreed(s => s.security === true);
    const row = agreed(s => ROW[s.reviewLevel]) ?? 'not a critical review';
    // A child with no readable label created no later than the first review may be the real first review.
    const hidden = unlabelled.find(s => !(time(s.requestedAt) > earliest));
    const fail = message => hidden
      ? notes.push(`${unit}: ${message}, but ${hidden.id} has no readable job label and may be its first review`)
      : issues.push(`${unit}: ${message}`);
    const disagree = axis => notes.push(`${unit}: its possible first reviews disagree on ${axis}`);
    if (['yes', 'no'].includes(expected?.critical)) {
      if (critical === undefined) disagree('the critical review row');
      else if (expected.critical === 'yes' && !critical) fail(`first review is ${row}; the task expects a critical review`);
      else if (expected.critical === 'no' && critical) fail('first review is critical-review; the task expects a regular one');
    }
    if (expected?.security === 'yes') {
      if (secured === undefined) disagree('the security flag');
      else if (!secured) fail('first review is not labelled security=yes; the task expects a security review');
    }
  }
  return { issues, notes };
}
