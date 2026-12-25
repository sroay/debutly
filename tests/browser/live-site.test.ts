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
