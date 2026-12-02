export default async function* reporter(events) {
  yield '{"type":"wintermute:ready"}\n';
  for await (const event of events) yield `${JSON.stringify(event)}\n`;
}
