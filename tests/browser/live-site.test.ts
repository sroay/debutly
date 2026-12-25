import { expect, it } from "vitest";
import { isLiveSiteOf } from "../../src/browser/live-site";

it("knows the product's live site by a page title of the copy, or by its name in the domain", () => {
  expect(isLiveSiteOf("https://getacme.com/", "Hire faster | Acme", ["Hire faster | Acme"])).toBe(true);
  expect(isLiveSiteOf("https://www.acme.com/pricing", "Plans", ["Jobs | Acme"])).toBe(true);
  expect(isLiveSiteOf("https://app.acme.co.uk/login", "Sign in | Acme", ["Sign in | Acme"])).toBe(true);
  expect(isLiveSiteOf("https://staging.acme.com/", "Jobs | Acme", ["Jobs | Acme"])).toBe(false);
});

it("lets agents use a sign-in service or a payment page, whatever its title", () => {
  const copy = ["Sign in", "Checkout", "Sign in | Acme", "Jobs | Acme"];
  // A title half the web has says nothing about whose page it is.
  expect(isLiveSiteOf("https://acme-prod.eu.auth0.com/u/login", "Sign in", copy)).toBe(false);
  expect(isLiveSiteOf("https://unknown.example/u/login", "Sign in", copy)).toBe(false);
  expect(isLiveSiteOf("https://pay.example.net/c/1", "Checkout", copy)).toBe(false);
  // The product's own sign-in and payment hosts, and a service that shows the product's name.
  expect(isLiveSiteOf("https://auth.acme.com/login", "Log in", copy)).toBe(false);
  expect(isLiveSiteOf("https://checkout.acme.com/c/1", "Pay Acme", copy)).toBe(false);
  expect(isLiveSiteOf("https://acme-prod.eu.auth0.com/u/login", "Sign in | Acme", copy)).toBe(false);
  expect(isLiveSiteOf("https://wise-cat-12.accounts.dev/sign-in", "Sign in | Acme", copy)).toBe(false);
});

it("lets agents sign in or pay at any address made for it", () => {
  const copy = ["Jobs | Acme", "Sign in | Acme", "Acme"];
  for (const [url, title] of [
    ["https://keycloak.acme.com/realms/acme/protocol/openid-connect/auth?client_id=web", "Sign in to Acme"],
    ["https://keycloak.acme.com/realms/acme/login-actions/authenticate?client_id=web", "Sign in to Acme"],
    ["https://secure.acme.com/oauth/authorize?client_id=1", "Sign in | Acme"],
    ["https://www.acme.com/saml2/start", "Sign in | Acme"],
    ["https://secure.acme.com/u/login", "Sign in | Acme"],
    ["https://acme.frontegg.com/account/login", "Sign in | Acme"],
    ["https://acme.newprovider.com/", "Sign in | Acme"],
    ["https://acme.lemonsqueezy.com/checkout/buy/1", "Acme"],
    ["https://buy.stripe.com/abc", "Acme"],
    ["https://buy.acme.com/test_abc", "Acme"],
    ["https://billing.acme.com/p/session/1", "Acme"],
    ["https://account.acme.com/u/mfa-otp-challenge", "Verify your identity | Acme"],
  ]) expect(isLiveSiteOf(url, title, copy), url).toBe(false);
});

it("takes an equal title for the live site only when the product's name is in it", () => {
  for (const title of ["Privacy Policy", "Terms of Service", "Contact", "Welcome back", "Anmelden", "Help"]) {
    expect(isLiveSiteOf("https://other.com/x", title, [title, "Jobs | Acme", "Team | Acme"]), title).toBe(false);
  }
  expect(isLiveSiteOf("https://tryhiring.com/", "Jobs | Acme", ["Jobs | Acme", "Team | Acme"])).toBe(true);
  expect(isLiveSiteOf("https://tryhiring.com/", "Jobs | Acme", ["Jobs | Acme"])).toBe(false); // which part is the name?
});

it("doesn't take a service that one page of the copy is about for the product", () => {
  const copy = ["Jobs | Acme", "GitHub | Acme", "Stripe | Integrations | Acme"];
  expect(isLiveSiteOf("https://github.com/apps/acme", "GitHub Apps - Acme", copy)).toBe(false);
  expect(isLiveSiteOf("https://dashboard.stripe.com/connect", "Stripe", copy)).toBe(false);
  // Titles that mostly leave the name out: the first page's says it.
  expect(isLiveSiteOf("https://www.acme.com/", "Acme", ["Acme", "Profile | Settings", "Billing | Settings"])).toBe(true);
});

it("doesn't take the subject of a page for the product's name when no title gives the name", () => {
  expect(isLiveSiteOf("https://github.com/apps/example", "GitHub Apps - Example", ["Integrations", "GitHub"])).toBe(false);
  expect(isLiveSiteOf("https://slack.com/", "Slack", ["Acme", "Integrations", "Slack"])).toBe(false);
  expect(isLiveSiteOf("https://github.com/acme", "GitHub", ["GitHub | Integrations", "Slack | Integrations"])).toBe(false);
});

it("knows a live site on a hosting platform's domain by its name there", () => {
  for (const copy of [["Acme"], ["Acme", "Pricing | Acme"], ["Acme - Hiring made simple"]]) {
    expect(isLiveSiteOf("https://acme.vercel.app/signup", copy[0], copy)).toBe(true);
  }
  expect(isLiveSiteOf("https://acme.github.io/", "Acme", ["Acme"])).toBe(true);
  // Someone else's app there, a preview of this one, its sign-in service.
  for (const host of ["other.vercel.app", "acme-git-main-team.vercel.app", "acme-auth.netlify.app"]) {
    expect(isLiveSiteOf(`https://${host}/`, "Acme", ["Acme"]), host).toBe(false);
  }
});

it("never lets agents on to an address that is plainly the product's own app", () => {
  expect(isLiveSiteOf("https://www.acme.com/login", "Sign in", ["Jobs | Acme"])).toBe(true);
  expect(isLiveSiteOf("https://acme.com/signup", "Create account", ["Jobs | Acme"])).toBe(true);
  expect(isLiveSiteOf("https://getacme.com/signup", "Sign up | Acme", ["Jobs | Acme"])).toBe(true);
});
