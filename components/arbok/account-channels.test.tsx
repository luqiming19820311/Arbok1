import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { AccountChannels, ChannelImport } from "./account-channels";

function setup() {
  return {
    subscriptions: [
      { id: "a", platform: "youtube" as const, name: "Alpha", shortLabel: "A", gradient: "#123", externalId: "UC1" },
      { id: "b", platform: "youtube" as const, name: "Beta", shortLabel: "B", gradient: "#234" },
    ],
    add: vi.fn(async () => ({ ok: true })), remove: vi.fn(), refresh: vi.fn(),
  };
}

test("only selected new channels are imported", async () => {
  const actions = setup();
  const close = vi.fn();
  const user = userEvent.setup();
  render(<ChannelImport actions={actions} close={close} items={["1", "2", "3"].map(id => ({
    id: "UC" + id, name: "Show " + id, url: "https://www.youtube.com/channel/UC" + id,
  }))} />);
  expect(screen.queryByText("Show 1")).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: "Show 2" }));
  await user.click(screen.getByRole("button", { name: "导入所选（1）" }));
  expect(actions.add).toHaveBeenCalledExactlyOnceWith("https://www.youtube.com/channel/UC2");
  expect(close).toHaveBeenCalled();
});

test("filters, refreshes and confirms before unsubscribing, validating platform URLs", async () => {
  const actions = setup();
  const user = userEvent.setup();
  render(<AccountChannels platform="youtube" actions={actions} />);
  await user.type(screen.getByLabelText("筛选已订阅频道"), "alp");
  expect(screen.queryByText("Beta")).toBeNull();
  await user.click(screen.getByRole("button", { name: /更新.*Alpha/ }));
  expect(actions.refresh).toHaveBeenCalledWith("a");
  await user.click(screen.getByRole("button", { name: /退订.*Alpha/ }));
  expect(actions.remove).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: /确认从 Arbok 退订/ }));
  expect(actions.remove).toHaveBeenCalledWith(["a"]);
  const input = screen.getByLabelText("YouTube 频道或视频链接");
  await user.type(input, "https://youtube.com.example.org/@name{Enter}");
  expect(actions.add).not.toHaveBeenCalled();
  await user.clear(input);
  await user.type(input, "@name{Enter}");
  await waitFor(() => expect(actions.add).toHaveBeenCalledWith("https://www.youtube.com/@name"));
});
