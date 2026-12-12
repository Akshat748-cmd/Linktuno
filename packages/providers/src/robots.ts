const MAX_RULES = 200;
const MAX_RULE_LEN = 500;

/**
 * Linear-time wildcard matcher (`*` = any sequence, trailing `$` = end-of-string anchor).
 * Avoids compiling untrusted `/robots.txt` rules into backtracking RegExps (ReDoS-safe).
 */
function matchesRobotsPattern(rawPattern: string, input: string): boolean {
  const anchoredEnd = rawPattern.endsWith('$');
  const clean = (anchoredEnd ? rawPattern.slice(0, -1) : rawPattern).replace(/\*+/g, '*');
  const parts = clean.split('*');

  if (parts.length === 1) {
    const lit = parts[0] ?? '';
    return anchoredEnd ? input === lit : input.startsWith(lit);
  }

  const first = parts[0] ?? '';
  if (!input.startsWith(first)) return false;
  let pos = first.length;

  for (let i = 1; i < parts.length - 1; i++) {
    const seg = parts[i] ?? '';
    if (seg.length === 0) continue;
    const found = input.indexOf(seg, pos);
    if (found === -1) return false;
    pos = found + seg.length;
  }

  const last = parts[parts.length - 1] ?? '';
  if (anchoredEnd) {
    return input.length - pos >= last.length && input.endsWith(last);
  }
  if (last.length === 0) return true;
  return input.indexOf(last, pos) !== -1;
}

/**
 * Minimal robots.txt check for our crawler. Applies the group for our own token if present, else `*`.
 * Longest matching rule wins; Allow beats Disallow on ties; `*` and `$` wildcards are supported.
 */
export class RobotsRules {
  private readonly rules: { allow: boolean; path: string; length: number }[] = [];

  constructor(txt: string, agentToken: string) {
    const token = agentToken.toLowerCase();
    type Group = { agents: string[]; rules: { allow: boolean; path: string }[] };
    const groups: Group[] = [];
    let cur: Group | null = null;
    let lastWasAgent = false;
    for (const rawLine of txt.slice(0, 200_000).split(/\r?\n/)) {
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
        if (value && value.length <= MAX_RULE_LEN && cur.rules.length < MAX_RULES) {
          cur.rules.push({ allow: key === 'allow', path: value });
        }
      } else {
        lastWasAgent = false;
      }
    }
    const own = groups.filter((g) => g.agents.some((a) => a !== '*' && token.includes(a)));
    const chosen = own.length > 0 ? own : groups.filter((g) => g.agents.includes('*'));
    for (const g of chosen) {
      for (const r of g.rules) {
        if (this.rules.length >= MAX_RULES) break;
        this.rules.push({ allow: r.allow, path: r.path, length: r.path.length });
      }
    }
  }

  allows(pathAndQuery: string): boolean {
    let best: { allow: boolean; length: number } | null = null;
    for (const r of this.rules) {
      if (!matchesRobotsPattern(r.path, pathAndQuery)) continue;
      if (!best || r.length > best.length || (r.length === best.length && r.allow)) best = r;
    }
    return best ? best.allow : true;
  }
}
