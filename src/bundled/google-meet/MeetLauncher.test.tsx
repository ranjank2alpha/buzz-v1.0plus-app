// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauri: () => true,
}));
const { MeetLauncher } = await import("./MeetLauncher");

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

const context = {
  scope: "https://c.test:viewer",
  channelId: "chan-1",
  channelName: "general",
  viewer: "viewer",
  relayUrl: "wss://c.test",
};
function setup(connected: boolean) {
  const send = vi.fn(async () => "id");
  const show = vi.fn(async () => undefined);
  invoke.mockImplementation(async (command: string) => {
    if (command === "google_meet_status") return connected;
    if (command === "google_meet_connect") return undefined;
    if (command === "google_meet_create")
      return { meetingUri: "https://meet.google.com/abc-defg-hij" };
    throw new Error(`unexpected ${command}`);
  });
  const relay = {
    snapshot: () => ({
      status: "ready",
      scope: context.scope,
      session: { messages: { send } },
    }),
  } as never;
  const view = render(
    <MeetLauncher
      context={context}
      available={() => true}
      relay={relay}
      notices={() => ({ show })}
    />,
  );
  return { send, show, button: view.getByRole("button") };
}

it("creates a meeting and posts its link in the conversation", async () => {
  const { send, show, button } = setup(true);
  fireEvent.click(button);
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      "chan-1",
      "Started a Google Meet: https://meet.google.com/abc-defg-hij",
    ),
  );
  expect(invoke).not.toHaveBeenCalledWith("google_meet_connect");
  expect(show).not.toHaveBeenCalled();
});

it("signs in to Google first when this computer has no connection", async () => {
  const { send, button } = setup(false);
  fireEvent.click(button);
  await waitFor(() => expect(send).toHaveBeenCalled());
  const order = invoke.mock.calls.map(([command]) => command);
  expect(order).toEqual([
    "google_meet_status",
    "google_meet_connect",
    "google_meet_create",
  ]);
});

it("says why when the meeting cannot be started, and posts nothing", async () => {
  const { send, show, button } = setup(true);
  invoke.mockImplementation(async (command: string) => {
    if (command === "google_meet_status") return true;
    throw "Google Meet is not set up for this build of Buzz.";
  });
  fireEvent.click(button);
  await waitFor(() =>
    expect(show).toHaveBeenCalledWith({
      title: "Couldn’t start a Google Meet",
      description: "Google Meet is not set up for this build of Buzz.",
    }),
  );
  expect(send).not.toHaveBeenCalled();
});
