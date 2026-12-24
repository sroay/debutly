---
title: Debutly docs
description: How to rehearse your launch with Debutly. AI agents use a test copy of your web app like its first customers and report what broke.
---

# Debutly docs

Debutly sends AI agents through a test copy of your web app, as if they were your first customers. In a real browser they sign up, confirm their email, pick a plan, invite teammates and use the product. Then they tell you what broke, where they got stuck and where they gave up, with the steps to reproduce each problem and screenshots. It can also send [software testers](/docs/testers-and-customers), who go looking for what is broken or badly set up.

It runs on your machine, played by Claude Code or Codex on the plan you already have, or by a model of your choice with your own key. With a key, a quick run costs a few cents and can run unattended in GitHub Actions.

## Start here

- **[Quick start](/docs/quick-start).** Your first run in about five minutes: `npx debutly init`, a key, `npx debutly`.
- **[Use your Claude or ChatGPT plan](/docs/your-plan).** No key: your coding assistant plays the customers.
- **[Testers and customers](/docs/testers-and-customers).** The two ways to test, and how to choose how many of each and who they are.
- **[GitHub Actions](/docs/github-actions).** Run the agents on a schedule against a throwaway copy of your app.
- **[Reading the report](/docs/reports).** What each finding means, how sure Debutly is, and what it leaves out.

## What you need

- Node.js 20.12 or later.
- Claude Code or Codex, or a model key. An [OpenRouter](https://openrouter.ai/keys) key is the simplest: one key, and Debutly picks models that are cheap and good at this. An Anthropic key works too.
- A test copy of your app: on your machine, a staging site, or one built fresh in CI.

> **Never point Debutly at production.** Agents create accounts, submit forms and pay with test cards. Use a local, staging or throwaway copy with test keys. [Test environments](/docs/test-environments) explains how to set one up.

## How a run works

1. Debutly reads who your customers are and what they should get done, and casts made-up customers like them: owners with budgets, their teammates, and people who use the web differently.
2. Each agent gets its own browser and, if you have a mail catcher, its own inbox. It reads the page, decides what that person would do next and does it, one step at a time.
3. Debutly watches for server errors, page errors, controls that can't be pressed, unlabeled buttons, slow pages and agents going round in circles.
4. You get a report: every problem with how many agents hit it, the steps to reproduce it and screenshots. Failures your test environment caused are listed apart.

The first agents in each run act out an access need: one hears what a screen reader would and works by keyboard only; one works at about 200% zoom, and its pages are also measured at 400%; one is on a slow connection; one reads as a non-native English speaker. Problems they hit show up next to the rest, for a person to check. They are not an accessibility audit; [Reading the report](/docs/reports#access-needs-what-is-measured-and-what-is-acted-out) says what is measured and what is acted out.
