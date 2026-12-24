import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { expect, it } from "vitest";

// The command a plugin or `codex mcp add` starts: nothing but the protocol on standard output, no
// key needed, and no process left behind when the assistant goes away.
it("serves its tools as `debutly mcp`, without a model key", async () => {
  const folder = await mkdtemp(join(tmpdir(), "debutly-mcp-"));
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !/API_KEY$/.test(e[0])));
  const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(__dirname, "../../bin/debutly.mjs"), "mcp"], cwd: folder, env });
  const client = new Client({ name: "test", version: "1" });
  try {
    await client.connect(transport);
    expect(client.getInstructions()).toContain("You play the customers");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["answer_question", "run_status", "start_run", "stop_run", "take_turn"]);
    const res = await client.callTool({ name: "start_run", arguments: { url: "http://127.0.0.1:9", goal: "g", icp: "i" } });
    expect(JSON.stringify(res.content)).toContain("Nothing answers at http://127.0.0.1:9");
  } finally {
    const { pid } = transport;
    await client.close();
    if (pid) await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false);
    await rm(folder, { recursive: true, force: true });
  }
}, 60_000);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
