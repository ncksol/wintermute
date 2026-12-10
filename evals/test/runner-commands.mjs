// The workflow commands the GitHub Actions runner would process in a step's output, after
// actions/runner src/Runner.Common/ActionCommand.cs (TryParseV2: a line that starts with `::` once leading space is
// trimmed; TryParse, the legacy form: `##[` anywhere in a line) and src/Runner.Worker/ActionCommandManager.cs
// (stop-commands pauses both until `::<token>::`). The runner reads lines split at \r\n, \n or a lone \r.
const COMMANDS = ['add-mask', 'add-matcher', 'remove-matcher', 'warning', 'error', 'notice', 'debug', 'group', 'endgroup',
  'echo', 'save-state', 'set-output', 'set-env', 'add-path', 'stop-commands'];

function parse(line, registered) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('::')) {
    const end = trimmed.indexOf('::', 2);
    if (end >= 0) {
      const info = trimmed.slice(2, end), name = info.split(' ')[0];
      if (registered.has(name.toLowerCase())) return { command: name, data: trimmed.slice(end + 2) };
    }
  }
  const prefix = line.indexOf('##[');
  if (prefix < 0) return null;
  const close = line.indexOf(']', prefix);
  if (close < 0) return null;
  const name = line.slice(prefix + 3, close).split(' ')[0];
  return registered.has(name.toLowerCase()) ? { command: name, data: line.slice(close + 1) } : null;
}

export function runnerCommands(output) {
  const registered = new Set(COMMANDS), found = [];
  let stopToken = null;
  for (const line of String(output).split(/\r\n|\n|\r/)) {
    const command = parse(line, registered);
    if (!command) continue;
    // The runner processes stop-commands and its resume token too; while stopped it processes nothing else.
    if (stopToken) {
      if (command.command.toLowerCase() === stopToken.toLowerCase()) {
        registered.delete(stopToken.toLowerCase());
        stopToken = null;
        found.push(command);
      }
      continue;
    }
    if (command.command.toLowerCase() === 'stop-commands') {
      stopToken = command.data;
      registered.add(stopToken.toLowerCase());
    }
    found.push(command);
  }
  return found;
}
