# Two ways to use Debutly: tester and customer

Founder, 25 December 2026: Debutly has to work two ways. As a **tester**, hunting for errors, gaps and
wrong settings so they can be fixed. As a **customer**, showing how the app feels: what they press,
where it takes them, whether they find what they came for, whether it is slow, what goes wrong.

`as: customer | tester | both`, in debutly.json, `--as`, and the add-on's `start_run`.

## Tester

- Four testers, each with an area: pages and links, forms, accounts and access, numbers and lists.
  Fixed, not made up by a model. Each turn they are told what they have not tried on the page and
  which linked pages nobody opened, so they cover ground rather than follow a goal.
- Actions a customer rarely needs: press twice fast, go back, reload, switch to a phone's size,
  second accounts (name+2@…).
- A **page check** without any model, after the others: signed out, then signed in with a tester's
  session. Broken links and images, "not found" pages, load times, sideways scrolling on a phone,
  images without a description, cookies and headers, and pages only signed-in agents found that
  open for a stranger too. It only opens pages (GET), and never links named log out, delete…

## Customer

- As before, plus: any turn can carry a `problem`, so what a customer noticed becomes a finding
  instead of a line in the closing note; how easy it was (1 to 5); their journey, page by page, and
  how long they waited. Some customers are on a phone.

## Both

- A problem noted by an agent is a finding (`reported`). The judge merges the ones that are the same.
- Controls off the screen are marked, and an agent is told when one comes into view: a closed menu's
  links looked the same as an open one's, and an agent was wrongly reported stuck.
- Pages and answers that take over 5 s after a click are timed. Before, only the first page was, and
  an agent looked at the old page while the new one was on its way.
- A button that sends nothing and changes nothing is a finding.
- A link from the test copy to the product's live site is a finding, and the agent is brought back.
