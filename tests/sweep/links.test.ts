import { expect, it } from "vitest";
import { onlyShows } from "../../src/sweep/links";

it.each([
  ["Log out", "/logout"],
  ["Log off", "/account/logoff"],
  ["", "/account/LogOff"],
  ["Abmelden", "/abmelden"],
  ["Déconnexion", "/deconnexion"],
  ["Cerrar sesión", "/fin"],
  ["تسجيل الخروج", "/x"],
  ["Çıkış yap", "/x"],
  ["Выйти", "/x"],
  ["退出登录", "/x"],
  ["Exit", "/session/end"],
  ["", "/session/end"],
  ["Archive", "/projects/3/archive"],
  ["Approve", "/requests/8"],
  ["Löschen", "/clients/2"],
  ["Add to cart", "/p/red-shoe"],
  ["+", "/cart/add/12"],
  ["♥", "/posts/9/like"],
  ["Report", "/files/report.pdf"],
  ["Confirm", "/confirm/abcdef123456"],
])("never opens %s %s", (name, path) => {
  expect(onlyShows(path, name)).toBe(false);
});

it("reads what an icon link is called and shows, not only its text", () => {
  expect(onlyShows("/items/5/x", "", "Delete")).toBe(false);
  expect(onlyShows("/items/5/x", "", undefined, "trash 2")).toBe(false);
  expect(onlyShows("/items/5/trash", "")).toBe(false);
});

it.each([
  ["Clients", "/clients"],
  ["Dana Fields", "/clients/1"],
  ["Add client", "/clients/new"],
  ["Edit", "/clients/1/edit"],
  ["Cancellation policy", "/cancellation-policy"],
  ["Log in", "/login"],
  ["Sign up", "/signup"],
  ["Getting started", "/docs/start"],
  ["Getting started", "/docs/v2/start"],
  ["Existing customers", "/existing"],
  ["Silver plan", "/silver"],
])("opens %s %s", (name, path) => {
  expect(onlyShows(path, name)).toBe(true);
});
