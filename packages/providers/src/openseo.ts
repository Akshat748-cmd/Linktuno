/**
 * Minimal client for the OpenSEO hosted MCP server (plain JSON-RPC over HTTP).
 * Credentials: `Authorization: Bearer oseo_…`. Every tool except `whoami` needs a projectId.
 * The key is only ever sent in a header and never logged.
 */
export const OPENSEO_DEFAULT_URL = 'https://app.openseo.so/mcp';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export class OpenSeoError extends Error {
  constructor(
    public readonly code: 'REQUEST_FAILED' | 'TOOL_ERROR' | 'BAD_RESPONSE',
    message: string,
  ) {
    super(message);
    this.name = 'OpenSeoError';
  }
}

export interface OpenSeoOptions {
  apiKey: string;
  projectId: string;
  url?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
}

/** The server may answer with a bare JSON body or a single SSE `data:` frame. */
function parseBody(raw: string): Record<string, unknown> {
  const text = raw.trim();
  const frame = text.startsWith('{') ? text : /^data:\s*(\{.*\})\s*$/m.exec(text)?.[1];
  if (!frame) throw new OpenSeoError('BAD_RESPONSE', 'Unreadable OpenSEO response');
  try {
    return JSON.parse(frame) as Record<string, unknown>;
  } catch {
    throw new OpenSeoError('BAD_RESPONSE', 'Unreadable OpenSEO response');
  }
}

export class OpenSeoClient {
  private readonly url: string;
  private readonly doFetch: FetchLike;
  private readonly timeoutMs: number;
  private seq = 0;

  constructor(private readonly opts: OpenSeoOptions) {
    if (!opts.apiKey) throw new Error('OpenSEO api key is required');
    if (!opts.projectId) throw new Error('OpenSEO project id is required');
    this.url = opts.url ?? OPENSEO_DEFAULT_URL;
    this.doFetch = opts.fetch ?? ((u, i) => fetch(u, i));
    this.timeoutMs = opts.timeoutMs ?? 90_000;
  }

  /** Calls a tool and returns its `structuredContent`. Never sends anything but the tool arguments. */
  async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<T> {
    const body = JSON.stringify({ jsonrpc: '2.0', id: ++this.seq, method: 'tools/call', params: { name, arguments: { projectId: this.opts.projectId, ...args } } });
    let res;
    try {
      res = await this.doFetch(this.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.opts.apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new OpenSeoError('REQUEST_FAILED', 'OpenSEO request failed');
    }
    if (!res.ok) throw new OpenSeoError('REQUEST_FAILED', `OpenSEO returned HTTP ${res.status}`);
    const msg = parseBody(await res.text());
    if (msg.error) throw new OpenSeoError('TOOL_ERROR', 'OpenSEO rejected the call');
    const result = msg.result as { isError?: boolean; structuredContent?: unknown; content?: { text?: string }[] } | undefined;
    if (!result) throw new OpenSeoError('BAD_RESPONSE', 'OpenSEO response had no result');
    if (result.isError) throw new OpenSeoError('TOOL_ERROR', (result.content?.[0]?.text ?? 'tool error').slice(0, 200));
    if (result.structuredContent === undefined) throw new OpenSeoError('BAD_RESPONSE', 'OpenSEO result had no structured content');
    return result.structuredContent as T;
  }
}
