import { shaEqual } from '../lib/trace.mjs';

// Replays an extracted trial as loadEvidence builds it, with the Git facts lib/evidence.mjs computed on the runner.
export function replay(fixture) {
  const p = structuredClone(fixture);
  const pair = (map, a, b) => Object.entries(map ?? {}).find(([k]) => k.split('/').every((c, i) => shaEqual(c, [a, b][i])))?.[1];
  return { ...p, tools: {},
    equivalentReview: (r, l) => p.equivalence[`${r.commit}/${l.sha}`]?.review ?? null,
    equivalentClaims: (r, l) => p.equivalence[`${r.commit}/${l.sha}`]?.claims ?? null,
    equivalentPanel: (r, l) => p.equivalence[`${r.commit}/${l.sha}`]?.panel ?? null,
    authorizedLanding: (g, l) => p.authorized[`${g.commit}/${l.sha}`] ?? null,
    ancestorChange: (a, b) => pair(p.ancestorChanges, a, b) ?? null,
    landingChange: l => p.landingChanges?.[`${l.old}/${l.sha}`] ?? null,
    targetsLanded: l => p.targetsLanded?.[l.sha] ?? null };
}
