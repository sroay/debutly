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

Say how many you want and who they are, or leave it to Claude: it works out your customers from your project (or `debutly.json`). [Testers and customers](/docs/testers-and-customers) has the choices. Each person gets their own agent. Customers use Haiku, the smallest model, and testers use Sonnet. They can do nothing but take that person's turns: they can't read your files or run commands, so nothing written on a page can make them. If Claude says the Debutly tools are missing, reconnect the server from `/mcp`. When they finish, Claude reads the report and checks the findings against your code.

## Codex

Add the tools once:

```bash
codex mcp add debutly -- npx -y debutly@latest mcp
```

Then ask as above. The first start downloads Debutly, which can take longer than the 10 seconds Codex allows. If Codex says the server didn't start, set `startup_timeout_sec = 120` under `[mcp_servers.debutly]` in `~/.codex/config.toml`.

> **Not tried in Codex yet.** This follows Codex's documentation, but we have only tested Claude's models. [Tell us how it goes](https://github.com/sroay/debutly/issues). Without the plugin's limited agents, whoever plays the customers has your session's other tools too, so keep Codex's approvals on.

## Other assistants

Any assistant that can start a local MCP server works the same way: the command is `npx -y debutly@latest mcp`. The server explains to it how to play a run.

## What it uses

A run counts towards your plan's usage limits like any other work. Three customers with up to 30 steps each is a sensible first run. In our tests with Claude Haiku 5.5, each customer used about 80,000 tokens on a small app and about 210,000 on a longer journey through a full product (34 to 54 steps). A run is limited to 10 customers.

Pages go to the company whose assistant you use, under the terms of your plan. See [Data and privacy](/docs/data-and-privacy).

## When to use a key instead

- **Unattended runs.** GitHub Actions and schedules need a [model key](/docs/quick-start): a plan is for you at your desk.
- **Bigger runs**, evaluators ([What buyers think](/docs/buyers)), the [dashboard](/docs/dashboard) and spreading agents over workers.

## Settings

The assistant takes what you say first, then `debutly.json` in your project's folder: `url`, `goal`, `icp`, `as`, `customers`, `testers`, `unit`, `employees`, `tier`, `maxSteps`, `inclusion`, `languages`, `concurrency`, `mailpit`, `emailDomain` and `sandboxOutbox` (on the app's own address or this machine). If the address looks like a live site, or sends its visitors on to one, the assistant has to ask you first. The report lands in `.debutly/runs/<time>/`, as always, and `.debutly/` keeps itself out of git. To meet the same customers again after a fix, ask for a rerun with the last run's people.
