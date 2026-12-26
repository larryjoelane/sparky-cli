// Run as root in an agent's container. Installs the settings and the release gate where
// Claude Code always applies them and the agent can't change them: outside the project,
// owned by root. The scripts themselves are in /settings, which is mounted read-only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const read = (file) => JSON.parse(readFileSync(`/settings/${file}`, 'utf8'));
const settings = read('claude/settings.json'), gate = read('claude/workspace/.claude/settings.json');

for (const [event, hooks] of Object.entries(gate.hooks)) settings.hooks[event] = [...(settings.hooks[event] || []), ...hooks];
for (const hook of Object.values(settings.hooks).flat().flatMap((entry) => entry.hooks)) {
  hook.command = hook.command
    .replace('"$CLAUDE_PROJECT_DIR/scripts/release-gate.js"', '/settings/shared/scripts/release-gate.js')
    .replace('~/.claude/hooks/', '/settings/claude/hooks/');
  if (!hook.command.startsWith('node /settings/')) throw new Error(`unexpected hook: ${hook.command}`);
}
// Sparky does these after checking the work.
settings.permissions.deny.push('Bash(git push)', 'Bash(git push *)', 'Bash(gh *)');

mkdirSync('/etc/claude-code', { recursive: true });
writeFileSync('/etc/claude-code/managed-settings.json', JSON.stringify(settings, null, 2), { mode: 0o644 });
