// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A dialog with a form in it: what every one of them does the same.

import { useId, type ReactNode } from "react";
import { Button, Dialog } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";

export function FormDialog({
  title,
  subtitle,
  save,
  extra,
  onSave,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  save: string;
  /** More that can be done with it, at the other end of the buttons. */
  extra?: ReactNode;
  onSave: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const form = useId();
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      footer={
        <>
          {extra !== undefined && <span className="mr-auto flex flex-wrap gap-2">{extra}</span>}
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" type="submit" form={form}>
            {save}
          </Button>
        </>
      }
    >
      <form
        id={form}
        noValidate
        className="mt-4 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        {children}
      </form>
    </Dialog>
  );
}
