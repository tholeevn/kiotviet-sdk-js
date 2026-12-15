export type FakeResponse = {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
  throws?: Error;
};

export type FakeCall = { url: string; init: RequestInit; body: unknown };

function parseBody(body: BodyInit | null | undefined): unknown {
  if (typeof body !== 'string') return undefined;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

export function fakeFetch(responses: FakeResponse[]): {
  fetch: typeof fetch;
  calls: FakeCall[];
} {
  const calls: FakeCall[] = [];
  let i = 0;
  const fn = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    calls.push({ url: String(input), init, body: parseBody(init.body) });
    const r = responses[Math.min(i++, responses.length - 1)];
    if (!r) throw new Error('fakeFetch: no response configured');
    if (r.throws) throw r.throws;
    const body = r.text ?? JSON.stringify(r.json ?? null);
    return new Response(body, { status: r.status ?? 200, headers: r.headers });
  };
  return { fetch: fn as typeof fetch, calls };
}
