/**
 * Minimal robots.txt check for our crawler. Applies the group for our own token if present, else `*`.
 * Longest matching rule wins; Allow beats Disallow on ties; `*` and `$` wildcards are supported.
 */
export class RobotsRules {
  private readonly rules: { allow: boolean; pattern: RegExp; length: number }[] = [];

  constructor(txt: string, agentToken: string) {
    const token = agentToken.toLowerCase();
    type Group = { agents: string[]; rules: { allow: boolean; path: string }[] };
    const groups: Group[] = [];
    let cur: Group | null = null;
    let lastWasAgent = false;
    for (const rawLine of txt.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trim();
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim().toLowerCase();
      const value = line.slice(idx + 1).trim();
      if (key === 'user-agent') {
        if (!cur || !lastWasAgent) {
          cur = { agents: [], rules: [] };
          groups.push(cur);
        }
        cur.agents.push(value.toLowerCase());
        lastWasAgent = true;
      } else if ((key === 'allow' || key === 'disallow') && cur) {
        lastWasAgent = false;
        if (value) cur.rules.push({ allow: key === 'allow', path: value });
      } else {
        lastWasAgent = false;
      }
    }
    const own = groups.filter((g) => g.agents.some((a) => a !== '*' && token.includes(a)));
    const chosen = own.length > 0 ? own : groups.filter((g) => g.agents.includes('*'));
    for (const g of chosen) {
      for (const r of g.rules) {
        const source = r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$');
        this.rules.push({ allow: r.allow, pattern: new RegExp(`^${source}`), length: r.path.length });
      }
    }
  }

  allows(pathAndQuery: string): boolean {
    let best: { allow: boolean; length: number } | null = null;
    for (const r of this.rules) {
      if (!r.pattern.test(pathAndQuery)) continue;
      if (!best || r.length > best.length || (r.length === best.length && r.allow)) best = r;
    }
    return best ? best.allow : true;
  }
}
