// `debutly mcp`: lets a coding assistant (Claude Code, Codex) play the customers itself, on the
// plan its user is signed in to. Debutly calls no model here and needs no key.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { hostServer } from "./host/server";
import { chromiumInstalled } from "./util/chromium";

// Standard output carries the protocol, so anything the engine prints goes to standard error.
console.log = console.error;
console.info = console.error;

const require = createRequire(import.meta.url);

/** Like installChromium(), without blocking the server or writing to its standard output. */
function downloadChromium(): Promise<void> {
  const cli = join(dirname(require.resolve("playwright/package.json")), "cli.js");
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error("couldn't download the browser. Run: npx playwright install chromium"));
    spawn(process.execPath, [cli, "install", "chromium"], { stdio: ["ignore", 2, 2] })
      .on("error", failed)
      .on("exit", (code) => (code === 0 ? resolve() : failed()));
  });
}

const { server, close } = hostServer({
  version: require("../package.json").version,
  // Claude Code names the project here; elsewhere the server starts in it.
  folder: process.env.CLAUDE_PROJECT_DIR ?? process.cwd(),
  sandboxToken: process.env.DEBUTLY_SANDBOX_TOKEN,
  prepareBrowser: async () => {
    if (!chromiumInstalled()) await downloadChromium();
  },
  appProblem: async (url) => {
    try {
      await fetch(url, { signal: AbortSignal.timeout(10_000) });
      return undefined;
    } catch {
      return `Nothing answers at ${url}. Start the app's test copy first, then start_run again.`;
    }
  },
});

let closing = false;
const leave = async () => {
  if (closing) return;
  closing = true;
  // The assistant is gone: write what there is, close the browser, and don't linger if either hangs.
  setTimeout(() => process.exit(0), 10_000).unref();
  await close().catch(() => {});
  process.exit(0);
};
process.stdin.on("end", leave).on("close", leave);
process.on("SIGINT", leave).on("SIGTERM", leave);

await server.connect(new StdioServerTransport());
