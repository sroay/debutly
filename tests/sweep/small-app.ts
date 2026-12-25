import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface Reply {
  body?: string;
  status?: number;
  headers?: Record<string, string>;
  /** How long the answer takes. Waited for, not busy: the test's own clock runs in this process. */
  afterMs?: number;
}

/** An app of a few pages for one test. answer gets the path and whether the session cookie came with it. */
export async function startSmallApp(answer: (path: string, member: boolean) => Reply | undefined) {
  const seen: { path: string; member: boolean }[] = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url!, "http://x").pathname;
    const member = /session=ok/.test(req.headers.cookie ?? "");
    seen.push({ path, member });
    const { body = "", status = 200, headers = {}, afterMs = 0 } = answer(path, member) ?? { status: 404, body: "<h1>Page not found</h1>" };
    const send = () => res.writeHead(status, { "content-type": "text/html", ...headers }).end(`<!doctype html><html lang="en"><head><title>Small</title><meta name="viewport" content="width=device-width"></head><body>${body}</body></html>`);
    if (afterMs) setTimeout(send, afterMs);
    else send();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const state = { cookies: [{ name: "session", value: "ok", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" as const }], origins: [] };
  return { url, seen, state, close: () => new Promise<void>((resolve) => void (server.closeAllConnections(), server.close(() => resolve()))) };
}
