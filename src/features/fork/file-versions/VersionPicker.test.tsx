// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DraftAttachment } from "../../messages/attachment-draft";
import type { VisibleEvent } from "../../relay/projection";
import { AttachmentVersionPicker } from "./VersionPicker";

const channel = "11111111-1111-4111-8111-111111111111";
const origin = "https://relay.test";
const fileMessage = (id: string, hash: string): VisibleEvent => ({
  id: id.repeat(64),
  pubkey: "a".repeat(64),
  created_at: 100,
  kind: 9,
  content: `[plan.pdf](<${origin}/media/${hash}.pdf>)`,
  tags: [
    ["h", channel],
    [
      "imeta",
      `url ${origin}/media/${hash}.pdf`,
      "m application/pdf",
      "size 3",
      `x ${hash}`,
      "filename plan.pdf",
    ],
  ],
});

afterEach(cleanup);

const draft = (version: unknown) =>
  ({
    id: "draft-file",
    file: new File(["abc"], "plan v2.pdf"),
    uploaded: {
      name: "plan v2.pdf",
      url: `${origin}/media/${"d".repeat(64)}.pdf`,
      type: "application/pdf",
      size: 3,
      sha256: "d".repeat(64),
    },
    version,
  }) as unknown as DraftAttachment;

describe("earlier version picker", () => {
  it("keeps a saved choice the channel's files hold", async () => {
    let reads = 0;
    const session = {
      readPage: async () => {
        reads += 1;
        return { events: [fileMessage("1", "c".repeat(64))], relayCount: 1 };
      },
    };
    const setVersion = vi.fn();
    const view = render(
      <AttachmentVersionPicker
        session={session as never}
        channelId={channel}
        item={draft({
          messageId: "1".repeat(64),
          url: `${origin}/media/${"c".repeat(64)}.pdf`,
        })}
        setVersion={setVersion}
      />,
    );
    await waitFor(() => expect(reads).toBe(1));
    await waitFor(() => expect(view.getByText(/Replaces/)).toBeTruthy());
    expect(setVersion).not.toHaveBeenCalled();
  });

  it("clears a saved choice the channel's files no longer hold", async () => {
    const session = {
      readPage: async () => ({
        events: [fileMessage("1", "c".repeat(64))],
        relayCount: 1,
      }),
    };
    const setVersion = vi.fn();
    // A send that failed: never on the relay.
    const item = draft({ messageId: "9".repeat(64) });
    render(
      <AttachmentVersionPicker
        session={session as never}
        channelId={channel}
        item={item}
        setVersion={setVersion}
      />,
    );
    await waitFor(() =>
      expect(setVersion).toHaveBeenCalledWith("draft-file", null),
    );
  });
});
