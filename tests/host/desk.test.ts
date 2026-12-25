import { describe, expect, it } from "vitest";
import { Desk } from "../../src/host/desk";
import { RunCancelledError } from "../../src/llm/types";

const ask = (content: string, system = "You are Ana.") => ({ system, messages: [{ role: "user" as const, content }] });

describe("Desk", () => {
  it("holds a question until it is answered, and hands the answer back to whoever asked", async () => {
    const desk = new Desk();
    const reply = desk.client("p1").complete(ask("page one"));
    expect(desk.waiting("p1")).toMatchObject({ who: "p1", turn: 1, system: "You are Ana.", message: "page one" });
    expect(desk.answer("p1", 1, "click")).toBe(true);
    await expect(reply).resolves.toBe("click");
    expect(desk.waiting("p1")).toBeUndefined();
  });

  it("does not take a late or repeated answer for the next question's", async () => {
    const desk = new Desk();
    const first = desk.client("p1").complete(ask("page one"));
    desk.answer("p1", 1, "a");
    await first;
    const second = desk.client("p1").complete(ask("page two"));
    expect(desk.answer("p1", 1, "a again")).toBe(false);
    expect(desk.waiting("p1")?.message).toBe("page two");
    desk.answer("p1", 2, "b");
    await expect(second).resolves.toBe("b");
  });

  it("keeps agents apart, and one agent's questions in order", async () => {
    const desk = new Desk();
    const replies = [desk.client("setup").complete(ask("one")), desk.client("setup").complete(ask("two")), desk.client("p1").complete(ask("page"))];
    expect(desk.waiting("setup")?.message).toBe("one");
    desk.answer("setup", 1, "1");
    expect(desk.waiting("setup")?.message).toBe("two");
    desk.answer("setup", 2, "2");
    desk.answer("p1", 1, "p");
    await expect(Promise.all(replies)).resolves.toEqual(["1", "2", "p"]);
  });

  it("tells a question about the last reply from a page, and keeps the page with it", () => {
    const desk = new Desk();
    void desk.client("p1").complete({
      system: "s",
      messages: [{ role: "user", content: "the page" }, { role: "assistant", content: "??" }, { role: "user", content: "Your last reply was not valid" }],
    });
    expect(desk.waiting("p1")).toMatchObject({ message: "Your last reply was not valid", about: "the page" });
  });

  it("keeps the others waiting as long as someone is being played", async () => {
    const desk = new Desk(300);
    let gaveUp = false;
    desk.client("p2").complete(ask("page")).catch(() => (gaveUp = true));
    for (let i = 0; i < 8; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      desk.touch();
    }
    expect(gaveUp).toBe(false);
    await expect.poll(() => gaveUp, { timeout: 2_000 }).toBe(true);
  });

  it("gives up on a question nobody answers", async () => {
    const desk = new Desk(20);
    await expect(desk.client("p1").complete(ask("page"))).rejects.toThrow(/nobody answered/);
    expect(desk.waiting("p1")).toBeUndefined();
  });

  it("wakes a watcher on a new question, and otherwise after the time given", async () => {
    const desk = new Desk();
    const woken = desk.change(60_000);
    void desk.client("p1").complete(ask("page"));
    await woken;
    await desk.change(5);
  });

  it("cancels what is waiting, and anything asked later, when closed", async () => {
    const desk = new Desk();
    const reply = desk.client("p1").complete(ask("page"));
    desk.close();
    await expect(reply).rejects.toBeInstanceOf(RunCancelledError);
    await expect(desk.client("p2").complete(ask("page"))).rejects.toBeInstanceOf(RunCancelledError);
  });
});
