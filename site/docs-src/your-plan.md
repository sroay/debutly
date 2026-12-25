---
title: Use your Claude or ChatGPT plan
description: Run Debutly without a model key. Claude Code or Codex plays the customers on the plan you already have, and Debutly drives the browser and writes the report.
---

# Use your Claude or ChatGPT plan

You don't need a model key to run Debutly. If you use Claude Code or Codex, it can play the testers and customers itself, on the plan you are signed in to. Debutly opens the browser, shows it each page, does what it decides, watches for errors and writes the same report as any other run.

Debutly never handles your sign-in. It is a tool your assistant calls on your own machine, and it calls no model itself.

## Claude Code

First let npm download Debutly, once, in a terminal. It takes a minute or two, longer than Claude Code waits for a plugin to start:

```bash
npx -y debutly@0.5 --version
```

Then, in Claude Code, add the plugin:

```text
/plugin marketplace add sroay/debutly
/plugin install debutly@debutly
```

Start your app's test copy, then ask in its folder, for example:

```text
Test http://localhost:3000 with Debutly: two testers and five different customers.
```

Say how many you want and who they are, or leave it to Claude: it works out your customers from your project (or `debutly.json`). [Testers and customers](/docs/testers-and-customers) has the choices. Each person gets their own agent. Customers use Haiku, the smallest model, and testers use Sonnet. They can do nothing but take that person's turns: they can't read your files or run commands, so nothing written on a page can make them. When you send testers from your project's folder, one more agent, the [code reader](/docs/testers-and-customers#security), reads your code; it can read files and nothing else. If Claude says the Debutly tools are missing, reconnect the server from `/mcp`. When they finish, Claude reads the report and checks the findings against your code.

## Codex

Add the tools once:

```bash
codex mcp add debutly -- npx -y debutly@latest mcp
```

Then ask as above. The first start downloads Debutly, which can take longer than the 10 seconds Codex allows. If Codex says the server didn't start, set `startup_timeout_sec = 120` under `[mcp_servers.debutly]` in `~/.codex/config.toml`.

> **Tried once in Codex.** On 25 December 2026 a run of one tester and one customer, 15 steps each, went from start to report with the Codex app's command line (0.167), signed in with a ChatGPT plan. The server was started from Debutly's code, so the `npx` line above and Codex's default approval prompts have not been tried. [Tell us how it goes](https://github.com/sroay/debutly/issues). Without the plugin's limited agents, whoever plays the customers has your session's other tools too, so keep Codex's approvals on.

## Other assistants

Any assistant that can start a local MCP server works the same way: the command is `npx -y debutly@latest mcp`. The server explains to it how to play a run.

## What it uses

A run counts towards your plan's usage limits like any other work. Three customers with up to 40 steps each is a sensible first run. In our tests with Claude Haiku 5.5, each customer used about 80,000 tokens on a small app and 130,000 to 230,000 on a longer journey through a full product (20 to 54 steps). A run is limited to 10 customers.

Measured on 25 December 2026, on a small booking app unless the row says otherwise:

| Run | Tokens | Time |
|---|---|---|
| Claude Code, 2 testers and 5 customers, each played by a sub-agent | about 920,000 | 13 minutes |
| Claude Code, 5 testers, each played by a sub-agent | about 740,000 | 12 minutes |
| Claude Code, 5 customers going through a full job-search product (24 to 39 steps), each played by a sub-agent | about 910,000 | 18 minutes |
| Codex, 1 tester and 1 customer, 15 steps each (31 turns) | about 1.3 million of input, nearly all of it cached | not measured |

The Claude Code runs used sub-agents without the plugin. The plugin itself installs and its server connects in Claude Code 2.1; a whole run through it has not been tried yet.

Pages go to the company whose assistant you use, under the terms of your plan. See [Data and privacy](/docs/data-and-privacy).

## When to use a key instead

- **Unattended runs.** GitHub Actions and schedules need a [model key](/docs/quick-start): a plan is for you at your desk.
- **Bigger runs**, evaluators ([What buyers think](/docs/buyers)), the [dashboard](/docs/dashboard) and spreading agents over workers.

## Settings

The assistant takes what you say first ([who goes](/docs/configuration#who-goes) when the two differ), then `debutly.json` in your project's folder: `url`, `goal`, `icp`, `as`, `customers`, `testers`, `unit`, `employees`, `tier`, `maxSteps`, `inclusion`, `languages`, `concurrency`, `mailpit`, `emailDomain` and `sandboxOutbox` (on the app's own address or this machine). If the address looks like a live site, or sends its visitors on to one, the assistant has to ask you first. The report lands in `.debutly/runs/<time>/`, as always, and `.debutly/` keeps itself out of git. To send the same people after the same goal once you have fixed something, ask for a rerun with the last run's people.
