import { RunCancelledError, type LlmClient, type LlmRequest } from "../llm/types";

/** With nothing answered or asked for this long, the assistant has gone. */
const IDLE_MS = 30 * 60_000;

/** What the run wants to know next from whoever is playing `who`. */
export interface Question {
  who: string;
  /** Counts up per `who`, so an answer sent twice, or late, is never taken for the next question's. */
  turn: number;
  system: string;
  message: string;
  /** A JPEG of the page. */
  picture?: Buffer;
  /** Set on a question about the last reply ("your last reply was not valid…"): what was first asked. */
  about?: string;
}

interface Parked extends Question {
  resolve: (reply: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Lets a coding assistant (Claude Code, Codex) be the model. A run asks its questions through
 * LlmClient as it always does; here each one waits on the desk until the assistant picks it up and
 * answers it. Debutly itself calls no model and needs no key.
 */
export class Desk {
  private readonly parked = new Map<string, Parked[]>();
  private readonly turns = new Map<string, number>();
  private readonly watchers = new Set<() => void>();
  private closed?: Error;
  private lastHeard = Date.now();

  constructor(private readonly idleMs: number = IDLE_MS) {}

  /** The model one agent (or the run's own set-up questions) talks to. */
  client(who: string): LlmClient {
    return { complete: (req) => this.park(who, req) };
  }

  /** The oldest unanswered question for `who`. */
  waiting(who: string): Question | undefined {
    return this.parked.get(who)?.[0];
  }

  /** The assistant is still there. Playing one customer keeps the others waiting, however long it takes. */
  touch(): void {
    this.lastHeard = Date.now();
  }

  /** False when that question isn't waiting: answered already, or given up on. */
  answer(who: string, turn: number, reply: string): boolean {
    const question = this.parked.get(who)?.find((q) => q.turn === turn);
    if (!question) return false;
    this.touch();
    this.remove(question);
    question.resolve(reply);
    return true;
  }

  /** Resolves when something here changes, or after `ms`. */
  change(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.watchers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.watchers.add(done);
    });
  }

  /** Tells whoever is watching that the run moved on without a question (an agent finished). */
  notify(): void {
    for (const done of [...this.watchers]) done();
  }

  /** Ends every wait, now and later: agents stop where they are and the report is still written. */
  close(): void {
    this.closed = new RunCancelledError();
    for (const question of [...this.parked.values()].flat()) {
      this.remove(question);
      question.reject(this.closed);
    }
  }

  private park(who: string, req: LlmRequest): Promise<string> {
    if (this.closed) return Promise.reject(this.closed);
    const turn = (this.turns.get(who) ?? 0) + 1;
    this.turns.set(who, turn);
    return new Promise((resolve, reject) => {
      const message = req.messages.at(-1)?.content ?? "";
      const about = req.messages.length > 1 ? req.messages[0].content : undefined;
      this.touch(); // the run moved on, so whoever answers has only just got this to do
      const expire = () => {
        const left = this.lastHeard + this.idleMs - Date.now();
        if (left > 0) {
          question.timer = setTimeout(expire, left);
          return;
        }
        this.remove(question);
        reject(new Error(`nobody answered for ${Math.round(this.idleMs / 60_000)} minutes, so this customer stopped`));
      };
      const question: Parked = { who, turn, system: req.system, message, about, picture: about === undefined ? req.picture : undefined, resolve, reject, timer: setTimeout(expire, this.idleMs) };
      this.parked.set(who, [...(this.parked.get(who) ?? []), question]);
      this.notify();
    });
  }

  private remove(question: Parked): void {
    clearTimeout(question.timer);
    this.parked.set(question.who, (this.parked.get(question.who) ?? []).filter((q) => q !== question));
    this.notify();
  }
}
