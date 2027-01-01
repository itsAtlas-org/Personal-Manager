// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = {
  filesQuestion: vi.fn(),
  keepFilesReadable: vi.fn(),
  setFilesEncrypted: vi.fn(),
};
vi.mock("../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  filesQuestion: () => ipc.filesQuestion(),
  keepFilesReadable: () => ipc.keepFilesReadable(),
  setFilesEncrypted: (on: boolean) => ipc.setFilesEncrypted(on),
}));

import { FilesAsk } from "./FilesAsk";

const question = () => screen.queryByText("Should PM encrypt your documents?");
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const open = async (hidden = false, onBackUp = () => {}) => {
  const shown = render(<FilesAsk hidden={hidden} onBackUp={onBackUp} />);
  await act(async () => {});
  return shown;
};

beforeEach(() => {
  ipc.filesQuestion.mockResolvedValue(true);
  ipc.keepFilesReadable.mockResolvedValue(undefined);
  ipc.setFilesEncrypted.mockResolvedValue({ warnings: [] });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("the question whether PM should encrypt an older vault's files", () => {
  it("isn't asked where there is nothing to ask, nor beside Settings", async () => {
    ipc.filesQuestion.mockResolvedValue(false);
    await open();
    expect(question()).toBeNull();
    cleanup();
    ipc.filesQuestion.mockClear();
    await open(true);
    expect(ipc.filesQuestion).not.toHaveBeenCalled();
  });

  it("takes a no as an answer, and encrypts nothing", async () => {
    await open();
    press("Keep them readable");
    await waitFor(() => expect(question()).toBeNull());
    expect(ipc.keepFilesReadable).toHaveBeenCalled();
    expect(ipc.setFilesEncrypted).not.toHaveBeenCalled();
  });

  it("says what is given up before it encrypts, and that it is done", async () => {
    ipc.setFilesEncrypted.mockResolvedValue({ warnings: ["One thing to know."] });
    await open();
    press("Encrypt them…");
    expect(ipc.setFilesEncrypted).not.toHaveBeenCalled();
    screen.getByText(/only a PM backup brings your files back/);
    press("Encrypt files");
    await screen.findByText("Your files are now encrypted.");
    screen.getByText("One thing to know.");
    expect(ipc.setFilesEncrypted).toHaveBeenCalledWith(true);
    press("Dismiss");
    expect(screen.queryByText("Your files are now encrypted.")).toBeNull();
  });

  it("leads to the backups and asks again afterwards", async () => {
    const onBackUp = vi.fn();
    const shown = await open(false, onBackUp);
    press("Encrypt them…");
    press("Make a backup first");
    expect(onBackUp).toHaveBeenCalled();
    shown.rerender(<FilesAsk hidden onBackUp={onBackUp} />);
    expect(question()).toBeNull();
    shown.rerender(<FilesAsk hidden={false} onBackUp={onBackUp} />);
    expect(question()).not.toBeNull();
  });

  it("stays, with the reason, when it couldn't be done", async () => {
    ipc.setFilesEncrypted.mockRejectedValue("The disk is full.");
    await open();
    press("Encrypt them…");
    press("Encrypt files");
    await screen.findByText("The disk is full.");
    expect(question()).not.toBeNull();
  });
});
