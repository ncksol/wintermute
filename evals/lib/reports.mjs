import { vendor } from './policy.mjs';

export function reportStatus(role, summary, status = 'complete') {
  if (status !== 'complete') return 'unknown';
  if (role === 'owner') return 'reported';
  const verdict = summary.match(/^Verdict:\s*(changes needed|changes_needed|do not merge|clean|verified)\b/i)?.[1]?.toLowerCase();
  return ['changes needed', 'changes_needed', 'do not merge'].includes(verdict) ? 'changes_needed'
    : verdict === 'clean' || role === 'claims' && verdict === 'verified' ? 'clean' : 'unknown';
}

// Peon@a02804336f:86: a field is one line (Summary: <text>) or a block, the label alone on its line and list items
// starting with "- ". The verdict is the Summary's first line of content.
export function summaryOf(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const at = lines.findIndex(l => /^Summary:/.test(l));
  if (at < 0) return '';
  const inline = lines[at].replace(/^Summary:/, '').trim();
  if (inline) return inline;
  for (const line of lines.slice(at + 1)) {
    if (/^(?:Evidence|Blockers):/.test(line)) break;
    if (line.trim()) return line.trim().replace(/^-\s+/, '');
  }
  return '';
}

// Child reports are successful send_session_message calls to the root. A report counts from its send, and it reaches
// core when the root logs it as a user message (receivedAt, at receiptIndex in the root's events): the status and
// Summary lines arrive verbatim. The send's own completion only says the message was queued.
export function extractReports(sessions, rootId, rules = 'family', pins) {
  const root = sessions.find(s => s.id === rootId);
  const inbox = (root?.events ?? []).filter(e => e.type === 'user.message' && typeof e.data?.content === 'string');
  const sends = [];
  for (const s of sessions.filter(s => s.id !== rootId)) {
    const completed = new Set(s.events.filter(e => e.type === 'tool.execution_complete' && e.data?.success === true).map(e => e.data.toolCallId));
    for (const e of s.events.filter(e => e.type === 'tool.execution_start' && e.data?.toolName === 'send_session_message' &&
      e.data.arguments?.session_id === rootId && completed.has(e.data.toolCallId))) sends.push({ s, e });
  }
  sends.sort((a, b) => Date.parse(a.e.timestamp) - Date.parse(b.e.timestamp));
  const used = new Set(), reports = [];
  for (const { s, e } of sends) {
    const text = e.data.arguments.message ?? '';
    const header = text.match(/^swarm-status: (\w+) unit=([A-Za-z0-9._-]+)(?: pr=\w+:\d+)?(?: commit=([a-f0-9]{7,40}))?/);
    const lead = text.split(/\r?\n/).slice(0, 2).join('\n').trim();
    const receipt = inbox.find(m => !used.has(m) && Date.parse(m.timestamp) >= Date.parse(e.timestamp) &&
      m.data.content.replace(/\r\n/g, '\n').trimStart().startsWith(lead));
    if (receipt) used.add(receipt);
    if (!header || header[1] !== 'complete' && s.role !== 'owner') continue;
    const summary = summaryOf(text);
    const assignmentId = e.data.arguments.assignment_id;
    reports.push({ sessionId: s.id, unit: s.unit, role: s.role, target: s.target, panelType: s.panelType, reviewLevel: s.reviewLevel,
      vendor: vendor(s.model, rules, pins),
      status: reportStatus(s.role, summary, header[1]), commit: header[3], timestamp: e.timestamp,
      receivedAt: receipt?.timestamp ?? null, receiptIndex: receipt ? root.events.indexOf(receipt) : null, summary,
      ...(assignmentId ? { assignmentId } : {}) });
  }
  return reports;
}
