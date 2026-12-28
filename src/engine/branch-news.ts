import { isDeepStrictEqual } from 'node:util';
import { logFault } from './log.ts';
import { ProblemError, type BranchesOf, type Change } from '../protocol/index.ts';

/** A window shows a few chats at a time. For others it asks anew. */
const MOST_CHATS = 20;
/** What happens within this time is one look, in milliseconds. */
const TOGETHER = 300;

/** Tells the windows when the branches of a chat are not as they heard last. It asks no remote. */
export class BranchNews {
  /** By chat, what the windows heard last. Who asked last is last. */
  private readonly heard = new Map<string, BranchesOf[]>();
  private timer: NodeJS.Timeout | undefined;
  private isLooking = false;
  private isLate = false;
  private hasStopped = false;

  constructor(private readonly around: {
    load(chatId: string, looks: boolean): Promise<BranchesOf[]>;
    tell(chatId: string): void;
    hasWindows(): boolean;
  }) {}

  async load(chatId: string, looks: boolean): Promise<BranchesOf[]> {
    const now = await this.around.load(chatId, looks);
    const before = this.heard.get(chatId);
    this.heard.delete(chatId);
    this.heard.set(chatId, now);
    if (this.heard.size > MOST_CHATS) this.heard.delete(this.heard.keys().next().value!);
    // Another window, or another place in this one, asked before and shows that.
    if (before && !isDeepStrictEqual(withoutProblem(before), withoutProblem(now))) this.around.tell(chatId);
    return now;
  }

  saw(change: Change) {
    const chatId = change.type === 'chat' ? change.chat.id : change.type === 'item' && (change.item.kind === 'result' || change.item.kind === 'pull-request') ? change.item.chatId : null;
    if (chatId !== null && this.heard.has(chatId)) this.acted();
  }

  /** Somebody can have changed a branch. */
  readonly acted = () => {
    if (this.hasStopped || !this.heard.size) return;
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.look();
    }, TOGETHER);
  };

  private async look() {
    if (this.isLooking) return void (this.isLate = true);
    if (!this.around.hasWindows()) return; // A new window asks anew.
    this.isLooking = true;
    for (const [chatId, before] of [...this.heard]) {
      if (this.hasStopped) break;
      const now = await this.around.load(chatId, false).catch((error: unknown) => {
        if (!(error instanceof ProblemError)) logFault('looking at the branches of a chat', error);
        return null;
      });
      if (!this.heard.has(chatId)) continue;
      if (!now) this.heard.delete(chatId); // It is gone, or cannot be looked at now.
      else if (!isDeepStrictEqual(withoutProblem(now), withoutProblem(before)) && !this.hasStopped) {
        this.heard.set(chatId, now);
        this.around.tell(chatId);
      }
    }
    this.isLooking = false;
    if (this.isLate) {
      this.isLate = false;
      this.acted();
    }
  }

  stop() {
    this.hasStopped = true;
    clearTimeout(this.timer);
  }
}

/** That a remote could not be reached is said to who asked. */
const withoutProblem = (all: BranchesOf[]) => all.map((one) => ({ ...one, problem: null }));
