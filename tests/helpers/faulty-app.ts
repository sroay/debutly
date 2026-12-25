import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** A small app with one of each fault the checks look for, and right things beside them that must not be reported. */
export async function startFaultyApp(slowMs = 5_300) {
  const page = (title: string, body: string, head = "") =>
    `<!doctype html><html lang="en"><head><title>${title} | Faulty</title><meta name="viewport" content="width=device-width">${head}</head><body><h1>${title}</h1>${body}</body></html>`;
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    seen.push(url.pathname);
    const member = /faulty_session=ok/.test(req.headers.cookie ?? "");
    const send = (body: string, status = 200, headers: Record<string, string> = {}) => res.writeHead(status, { "content-type": "text/html", ...headers }).end(body);
    const secret = `<p>Client: Dana Fields</p><p>Phone: 555 0100</p><p>Balance: 120 EUR</p><p>Notes: prefers mornings</p>`;
    switch (url.pathname) {
      case "/":
        return send(page("Home", `<a href="/about">About</a> <a href="/gone">Old offer</a> <a href="#nowhere">Jump</a> <a href="#here">Here</a><p id="here">Here</p><a href="/slow">Report</a> <a href="/wide">Wide</a> <a href="/login">Log in</a><img src="/missing.png" alt="Team"><img src="/ok.svg"><img src="/ok.svg" alt="">`));
      case "/about":
        return send(page("About", `<p>Fine.</p><button id="dead">Subscribe</button><button id="live" onclick="document.getElementById('m').textContent='Thanks'">Thank</button><p id="m"></p>`));
      case "/slow":
        return void setTimeout(() => send(page("Report", "<p>Ready.</p>")), slowMs);
      case "/wide":
        return send(page("Wide", `<div style="width:900px">Wide</div>`));
      case "/ok.svg":
        return void res.writeHead(200, { "content-type": "image/svg+xml" }).end(`<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>`);
      case "/login":
        return send(page("Log in", `<form method="post" action="/login"><label>Name <input name="n"></label><button>Go</button></form>`), 200, req.method === "POST" ? { "set-cookie": "faulty_session=ok; Path=/", refresh: "0; url=/dashboard" } : {});
      case "/dashboard":
        return member ? send(page("Dashboard", `<a href="/clients/1">Dana</a> <a href="/logout">Log out</a><p>One</p><p>Two</p><p>Three</p><p>Four</p>`)) : void res.writeHead(303, { location: "/login" }).end();
      case "/clients/1": // opens for anyone, as members see it
        return send(page("Client", `${secret}<a href="/logout">Log out</a>`));
      case "/menu":
        return send(page("Menu", `<button id="open" onclick="document.getElementById('d').style.transform='none'">Menu</button>
<nav id="d" style="position:fixed;top:0;left:0;width:200px;height:100%;overflow-y:auto;transform:translateX(-100%);background:#fff"><a href="/about">Analyse</a></nav>
<div style="width:200px;overflow-x:auto;white-space:nowrap"><span style="display:inline-block;width:1500px"></span><button>Last slide</button></div>
<div style="height:3000px"></div><button>Far down</button>`));
      case "/fetching":
        return send(page("Fetching", `<button onclick="fetch('/slow').then(()=>document.getElementById('m').textContent='Loaded')">Load</button><p id="m"></p>`));
      default:
        return send(page("Page not found", ""), 404);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise<void>((resolve) => void (server.closeAllConnections(), server.close(() => resolve()))) };
}
