/** `Meetings/Lab meeting.md` as `Lab meeting (Meetings)`: the user picks by these, so they must be told apart. */
export function friendlyName(path: string): string {
  const parts = path.split('/');
  const name = parts.pop()!.replace(/\.(md|json)$/, '');
  return parts.length ? `${name} (${parts.join(', ')})` : name;
}

export const AGENT_CHOICES = [
  ['off', 'Off', 'Agents cannot see or change anything.'],
  ['read', 'Can read', 'Agents can read your notes and may send what they read to their AI provider.'],
  [
    'write',
    'Can read and change',
    'Agents can read and change notes, never delete. You can undo changes in the AI log. What they read may go to their AI provider.',
  ],
] as const;
