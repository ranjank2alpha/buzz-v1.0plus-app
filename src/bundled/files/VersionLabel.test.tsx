// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ComposerAccessoryProps } from "../../features/conversation/contracts";
import { VersionLabel } from "./VersionLabel";

const channel = "11111111-1111-4111-8111-111111111111";

afterEach(cleanup);

describe("version label on a message just sent", () => {
  it("looks for the message again once the relay accepts it", async () => {
    let reads = 0;
    const session = {
      readPage: async () => {
        reads += 1;
        return { events: [], relayCount: 0 };
      },
    };
    const message = (delivery?: string) => ({
      id: "1".repeat(64),
      attachments: [{ url: "https://relay.test/media/a.pdf" }],
      ...(delivery ? { delivery } : {}),
    });
    const props = (delivery?: string) =>
      ({
        session,
        channelId: channel,
        message: message(delivery),
        open: () => {},
      }) as unknown as ComposerAccessoryProps;
    const view = render(<VersionLabel {...props("sending")} />);
    await waitFor(() => expect(reads).toBe(1));
    // Still sending: the loader would not list it, so nothing is reloaded.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads).toBe(1);
    view.rerender(<VersionLabel {...props("accepted")} />);
    await waitFor(() => expect(reads).toBe(2), { timeout: 5000 });
  });
});
