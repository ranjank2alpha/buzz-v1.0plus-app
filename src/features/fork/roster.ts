import type { RelaySession } from "../relay/session";

/** Fork (k2alpha): community members from the relay's roster (kind 13534),
 * or undefined when the community keeps none. */
export async function readMembers(
  session: Pick<RelaySession, "readRemote" | "relayAuthor">,
  signal: AbortSignal,
): Promise<readonly string[] | undefined> {
  const authority = session.relayAuthor;
  if (!authority) return undefined;
  const [roster] = await session.readRemote(
    [{ kinds: [13534], authors: [authority], limit: 1 }],
    { signal },
  );
  if (!roster) return undefined;
  return [
    ...new Set(
      roster.tags.flatMap(([name, value]) =>
        // NIP-43 names people in `member` tags; some relays use `p`.
        (name === "member" || name === "p") &&
        value &&
        /^[0-9a-f]{64}$/.test(value)
          ? [value]
          : [],
      ),
    ),
  ];
}
