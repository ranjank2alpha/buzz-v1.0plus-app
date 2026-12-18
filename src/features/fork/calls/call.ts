/**
 * Fork (Video call, docs/designs/fork-ports-1.0.md section 12): a call is an
 * ordinary chat message, `Video call · <Meet link>`, whose `p` tags name the
 * people rung and the caller. Its state is the reactions on it.
 */
import type { MessageReaction } from "../../relay/contracts";

const MEET = /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
const PREFIX = "Video call · ";

/** How long a call rings. */
export const RING_SECONDS = 45;
/** A call card reads Ended this long after the call, without 📴. */
export const CALL_LIFETIME_SECONDS = 2 * 60 * 60;
export const JOINED = "✅";
export const DECLINED = "❌";
export const ENDED = "📴";
/** Mentions `messages.send` takes; one is the caller. */
export const MAX_RUNG = 31;

export function callText(meetUri: string) {
  if (!MEET.test(meetUri)) throw new Error("Not a Google Meet link");
  return `${PREFIX}${meetUri}`;
}

/** The Meet link of a call message's text, if it is one. */
export function callLink(content: string): string | undefined {
  const text = content.trim();
  if (!text.startsWith(PREFIX)) return undefined;
  const link = text.slice(PREFIX.length);
  return MEET.test(link) ? link : undefined;
}

export const isCallContent = (content: string) => !!callLink(content);

export type PersonState = "ringing" | "joined" | "declined" | "no-answer";

export type CallState = Readonly<{
  link: string;
  caller: string;
  /** People rung, in tag order, never the caller. */
  rung: readonly string[];
  state: ReadonlyMap<string, PersonState>;
  ended: boolean;
}>;

const reactors = (
  reactions: readonly MessageReaction[],
  content: string,
): ReadonlySet<string> =>
  new Set(
    reactions
      .filter((reaction) => reaction.content === content)
      .flatMap((reaction) => reaction.events.map((event) => event.authorId)),
  );

/** A call's state at `now` (unix seconds). ✅ and ❌ count only from people
 * rung, 📴 only from the caller; ✅ wins over ❌ (two devices). */
export function callState(
  call: Readonly<{
    content: string;
    authorId: string;
    createdAt: number;
    mentions: readonly string[];
    reactions: readonly MessageReaction[];
  }>,
  now: number,
  /** Agents a DM call `p`-tags as Buzz does for every DM message; never rung. */
  isAgent: (pubkey: string) => boolean = () => false,
): CallState | undefined {
  const link = callLink(call.content);
  if (!link) return undefined;
  const caller = call.authorId;
  const rung = [...new Set(call.mentions)].filter(
    (key) => key !== caller && !isAgent(key),
  );
  const joined = reactors(call.reactions, JOINED);
  const declined = reactors(call.reactions, DECLINED);
  const ended =
    reactors(call.reactions, ENDED).has(caller) ||
    now - call.createdAt >= CALL_LIFETIME_SECONDS;
  const ringing = !ended && now - call.createdAt < RING_SECONDS;
  const state = new Map<string, PersonState>(
    rung.map((key) => [
      key,
      joined.has(key)
        ? "joined"
        : declined.has(key)
          ? "declined"
          : ringing
            ? "ringing"
            : "no-answer",
    ]),
  );
  return Object.freeze({ link, caller, rung, state, ended });
}

export const STATE_LABEL: Readonly<Record<PersonState, string>> = {
  ringing: "Ringing",
  joined: "Joined",
  declined: "Declined",
  "no-answer": "No answer",
};
