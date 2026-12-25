import { expect, it } from "vitest";
import { headline, sentences } from "../../src/detect/headline";

it("ends a title only where the sentence ends", () => {
  expect(headline('The page says "Oops! Try again" after saving an invoice')).toBe('The page says "Oops! Try again" after saving an invoice');
  expect(headline("Pricing shows $19 vs. $15 at checkout")).toBe("Pricing shows $19 vs. $15 at checkout");
  expect(headline("Invoice No. A12 is missing. Seen twice.")).toBe("Invoice No. A12 is missing");
  expect(headline("Room Nr. B is listed twice")).toBe("Room Nr. B is listed twice");
  expect(headline("Is it saved? No. Reloading empties the form")).toBe("Is it saved?");
  expect(sentences("Asked to save: No. Reloading empties it.")).toHaveLength(2);
  expect(headline("Emails break, e.g. Anna's address. Seen twice.")).toBe("Emails break, e.g. Anna's address");
  expect(headline("Paging skips a class. Page 1 ends with 'Core Pilates'.")).toBe("Paging skips a class");
  expect(headline("The landing page says 'Free for 30 days. No card needed.' The dashboard says 14.")).toBe("The landing page says 'Free for 30 days. No card needed.'");
  expect(headline("Can't save? The studios' names vanish")).toBe("Can't save?");
  expect(headline("يعرض المجموع رقما خاطئا. الصفحة بطيئة")).toBe("يعرض المجموع رقما خاطئا");
});

it("shortens a long one without breaking off in the middle of a thought", () => {
  // What is in brackets goes first.
  expect(headline('After the Add class form was refused for a past date ("Choose today or a later date."), every other field I had filled (name Ballet Morning, instructor Ben, start 09:00, end 10:00) was empty.')).toBe(
    "After the Add class form was refused for a past date, every other field I had filled was empty",
  );
  expect(headline(`Add a class: after submitting with mistakes, every field was emptied (class name, instructor, date, times, seats, price; Room went back from Loft to "Main room (holds 8)"), with only error messages left`)).toBe(
    "Add a class: after submitting with mistakes, every field was emptied, with only error messages left",
  );
  // Then it stops between two parts of the sentence, and says that there is more.
  expect(headline("On a phone, the Attendance report puts each percentage on its own line under the label at the left, while its bar sits in the value column, so the number looks quite detached from its bar")).toBe(
    "On a phone, the Attendance report puts each percentage on its own line under the label at the left, while its bar sits in the value column…",
  );
  // An unbroken text is cut between words.
  const words = headline("word ".repeat(60));
  expect(words).toMatch(/word…$/);
  expect(words.length).toBeLessThanOrEqual(160);
});

it("splits a note into its sentences", () => {
  expect(sentences("Checked: login (wrong password, e.g. short). Wrong: '1 classes'. Not tested: Help, Terms.")).toEqual(["Checked: login (wrong password, e.g. short).", "Wrong: '1 classes'.", "Not tested: Help, Terms."]);
});
