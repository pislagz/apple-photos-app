import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import TransferHud from "./TransferHud";
import { useDesktopTransfer } from "./useDesktopTransfer";

// A plain function, not vi.fn(): vitest tracks the promises a mock returns, and
// would report a deliberate rejection as unhandled.
let outcome: () => Promise<void> = async () => {};
vi.mock("./downloadItem", () => ({ downloadItem: () => outcome() }));

function Harness() {
  const transfer = useDesktopTransfer(1);
  return (
    <>
      <button type="button" onClick={() => transfer.download([{ id: "a1", filename: "a1.jpg" }])}>
        Download
      </button>
      <TransferHud flow={transfer.flow} layout="desktop" />
    </>
  );
}

beforeEach(() => {
  outcome = async () => {};
});

describe("desktop Download feedback (#534)", () => {
  it("says Downloading once the browser has been handed the file", async () => {
        render(<Harness />);
    fireEvent.click(screen.getByText("Download"));
    const hud = await screen.findByTestId("transfer-hud");
    expect(hud).toHaveTextContent("Downloading");
    expect(hud).toHaveAttribute("data-phase", "notice");
  });

  it("shows a clear error with OK when the download cannot start", async () => {
    outcome = () => Promise.reject(new Error("boom"));
    render(<Harness />);
    fireEvent.click(screen.getByText("Download"));
    expect(await screen.findByText("Download Failed")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("transfer-ok"));
    await waitFor(() => expect(screen.queryByTestId("transfer-hud")).toBeNull());
  });
});
