---
title: Testers and customers
description: Debutly tests an app two ways. Testers look for what is broken or badly set up, customers show how it feels to use. Choose how many of each, and who they are.
---

# Testers and customers

Debutly works two ways, alone or together:

- **Testers** work like software testers. They go through pages, forms, accounts and lists, try wrong input, do the sums, and note what is broken, wrong or badly set up, so you can fix it.
- **Customers** are people who want something from your app. They show what it is like to arrive there: what they press, where it takes them, whether they find what they came for, how long they wait, and where they give up.

```json
{
  "url": "http://localhost:3000",
  "goal": "Sign up, find jobs that fit you and save one",
  "as": "both",
  "testers": 2,
  "customers": [
    "looking for a job in finance",
    "a software developer who works with Java",
    "a software developer who works with Python",
    "a shop assistant looking for work in retail",
    "a nurse who wants to move to another hospital"
  ]
}
```

With Claude Code or Codex, say it in your own words instead: *"Test http://localhost:3000 with two testers and five customers: one looking for a finance job, two developers with different skills, one in retail and a nurse."*

## Choosing customers

`customers` is a number, or a list that says who each one is. With a list, Debutly gives each person a name and a background and keeps to your description. The report shows how each one fared, so you can see that the nurse found nothing while the developers did.

With a number, Debutly makes up people like the ones in `icp`. Customers need a `goal` and an `icp`. When you describe each one, both can be left out: each person then goes after what you described. In a run with testers too, `goal` is also what they test first.

Some customers use a phone, and the first few have an access need (`"inclusion": "off"` leaves those out).

## Choosing testers

`testers` is a number from 1 to 5, or a list of up to 10 that says what each one looks at.

| Name | What it looks at |
|---|---|
| `pages` | Every page, link and button: does each go where it says, and is what it shows right? |
| `forms` | Whether what is saved is really saved, and what happens with wrong input. |
| `accounts` | Signing up and in, passwords, and who may see what. |
| `data` | Lists, search, sums, dates and limits. |
| `design` | How it looks and how easy it is to use, on a computer and a phone. This tester is shown pictures of the pages. |
| `function` | The first four together. |

Anything else is taken as your own words: `"security"`, `"the Arabic version"`, `"what happens when someone cancels"`. Those testers see pictures of the pages too.

Given a number, testers share the areas. With two, one takes `function` and one takes `design`. With five, each has one area. A tester with more areas gets more steps, and fills in a whole form in one of them. Testers read the emails your app sends them and the start of text files they download, such as a CSV export.

## The page check

After the testers, Debutly opens every page they found, without any AI, signed out and signed in. It measures loading times, follows links, and looks for missing images, images without a description, text too pale to read, pages too wide for a phone, buttons and fields hidden behind another bar on a phone (a Save button under the tab bar), cookies and headers that are set wrong, and private pages that open for a stranger. With `--queue` it runs on the machine that started the run, once the workers are done. It only opens pages: it never submits a form, it leaves alone links that look as if they sign out, delete or change something, and it says how many it left.

Signed in, it uses one agent's session and opens only pages of that agent's account, so another account's pages don't come up as errors. A page counts as open to strangers only when it shows someone who isn't signed in something an agent typed in, or a button or link to sign out. A private page that shows neither is not reported, so check who may see what yourself, or send a tester for `accounts`.

## Security

The [Claude Code plugin](/docs/your-plan) has a code reader. It reads your project for holes that no browser shows: routes that don't check who is asking, missing database rules, keys in the code, queries built from what someone typed, reset links that never end. It changes nothing, and it needs no running app. It starts along with your testers, or on its own when you ask in your project's folder:

```text
Is my app safe? Use Debutly to read the code.
```

Each hole comes with the file and line, what someone could do with it, and the change that closes it. Claude then looks each one up before telling you.

We tried it on two practice apps with 30 faults hidden in them, 16 in one and 14 in the other. It found all 30 and raised no false alarm. Both are small apps that an AI wrote for the purpose, so expect less from a large, real one.

**No findings doesn't mean secure.** The reader sees code, not your live settings, and it can miss things. Nothing here replaces a test by a security professional, least of all when your app keeps health, money or identity details.

## Which to use

- **After a change:** testers for the area you changed, for example `"testers": ["forms"]`.
- **Before a launch:** both.
- **When people sign up but don't stay:** customers, described like the people you lose.

What testers and customers note is a lead, not a verdict: check it by hand or in the code. A run that finds nothing doesn't prove that nothing is wrong. **What was tested** in the [report](/docs/reports) lists what each tester covered and the pages nobody opened.
