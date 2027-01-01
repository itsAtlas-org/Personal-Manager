// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A form in a window, and a line of words in it.

import { useId, type FormEvent, type ReactNode } from "react";
import { Button, Dialog, Input } from "../../../../src/kit";
import { Field } from "./Field";
import { say } from "../../../../src/kit/lib/words";

export function FormDialog({
  title,
  action,
  onSubmit,
  onDelete,
  onClose,
  children,
}: {
  title: string;
  /** What the button that keeps it says. */
  action: string;
  onSubmit: () => void;
  onDelete?: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          {onDelete && (
            <Button variant="tertiary" className="mr-auto" onClick={onDelete}>
              {say("Take it out")}
            </Button>
          )}
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" type="submit" form={id}>
            {action}
          </Button>
        </>
      }
    >
      <form
        id={id}
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onSubmit();
        }}
        className="mt-4 space-y-4"
      >
        {children}
      </form>
    </Dialog>
  );
}

export function TextField({
  label,
  value,
  most,
  number = false,
  fault,
  onChange,
}: {
  label: string;
  value: string;
  most: number;
  /** It holds figures. */
  number?: boolean;
  fault?: string | null;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label} fault={fault}>
      {(field) => (
        <Input
          {...field}
          className={number ? "font-num" : undefined}
          inputMode={number ? "decimal" : undefined}
          value={value}
          maxLength={most}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}
