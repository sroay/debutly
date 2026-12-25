import { expect, it } from "vitest";
import { onlyShows, safeForStranger, signsOut, workspaceIn } from "../../src/sweep/links";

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
  ["Close account", "/account/close"],
  ["", "/account/close"],
  ["Refund", "/invoices/7/refund"],
  ["Ship", "/orders/5/ship"],
  ["Clear cart", "/cart/clear"],
  ["Add", "/cart/add/blue-shirt"],
  ["Reset demo data", "/reset-demo"],
  ["Mark all as read", "/notifications/read-all"],
  ["♥", "/posts/my-first-post/like"],
  ["Kick", "/teams/5/kick/9"],
  ["Français", "/lang/set/fr"],
  ["Cerrar la sesión", "/x"],
  ["KALDIR", "/x"],
  ["Hesabı sil", "/x"],
  ["Se déconnecter", "/x"],
  ["", "/orders/fulfill/3"],
  ["OK", "/orders/dispatch/5"],
  ["", "/users/make-admin/3"],
  ["", "/requests/deny/3"],
  ["Rotate key", "/api-keys/rotate"],
  ["Choose Pro", "/subscribe/pro"],
  ["Generate invoices", "/invoices/generate"],
  ["Stop", "/timer/stop"],
  ["Clear all", "/clear-notifications"],
  ["Als erledigt markieren", "/a"],
  ["Marquer comme lu", "/a"],
  ["Zurücksetzen", "/a"],
  ["Vaciar carrito", "/a"],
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
  ["Start free, cancel any time", "/signup"],
  ["How to", "/blog/how-to-delete"],
  ["Notes", "/clients/1/notes"],
  ["Inbox", "/w/12/inbox"],
  ["Dashboard", "/acme-yoga/dashboard"],
  ["Leave requests", "/leaves"],
  ["Claim history", "/claims"],
  ["Assign shifts", "/assignments"],
  ["Follow ups", "/follow-ups"],
  ["Pricing", "/2024/pricing"],
  ["Wallet", "/web3/wallet"],
  ["Order 3", "/orders/view/3"],
  ["Order 3", "/app/order/3"],
  ["Task 4", "/projects/3/tasks/4"],
])("opens %s %s", (name, path) => {
  expect(onlyShows(path, name)).toBe(true);
});

it.each([
  ["Start free, cancel any time", "/signup"],
  ["Network switch engineer", "/jobs/switch-engineer"],
  ["How to", "/blog/how-to-delete"],
  ["Start a business", "/blog/2024/start-a-business"],
  ["Start", "/courses/12/start-here"],
  ["Invite", "/invite/colleagues"],
  ["How", "/verify/how-it-works"],
])("opens %s %s signed out", (name, path) => {
  expect(safeForStranger(path, name)).toBe(true);
});

it.each([
  ["Log out", "/bye"],
  ["", "/account/logoff"],
  ["Delete", "/clients/2/x"],
  ["", "/clients/2/delete"],
  ["Join", "/invite/x7kd92ma"],
  ["Join", "/invite/aBcdEfgHij"],
  ["Join", "/join?token=abc"],
  ["Report", "/files/report.pdf"],
])("doesn't open %s %s signed out either", (name, path) => {
  expect(safeForStranger(path, name)).toBe(false);
});

it("tells a workspace, whose sections most links lead to, from a record with things to do to it", () => {
  const sections = ["dashboard", "schedule", "payroll", "crm", "reports"].map((s) => `/w/12/${s}`);
  expect(workspaceIn([...sections, "/help", "/logout"])).toBe("/w/12");
  expect(workspaceIn(sections.slice(1))).toBeUndefined();
  const order = ["ship", "hold", "label", "invoice", "notes"].map((s) => `/orders/5/${s}`);
  expect(workspaceIn([...order, "/", "/orders", "/clients", "/reports", "/settings"])).toBeUndefined();
  expect(workspaceIn(["/orders/1", "/orders/2", "/orders/3", "/orders/4", "/orders/5"])).toBeUndefined();
});

it("knows a control that signs out from one that only mentions it", () => {
  for (const name of ["Log out", "Sign out", "Logout", "Abmelden", "Se déconnecter", "Cerrar sesión", "Çıkış yap", "Выйти", "تسجيل الخروج", "退出登录"]) expect(signsOut(name), name).toBe(true);
  for (const name of ["Log in", "How to log out", "Exit", "", undefined]) expect(signsOut(name), name).toBe(false);
});
