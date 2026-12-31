// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's questions about the vault: file encryption and search language, both free to choose while PM
// holds no files, so both are asked plainly. A joined shared vault has neither to choose.

import { PLATFORM } from "../../lib/setupGuide";
import type { LanguageOptions } from "../../lib/types";
import { SectionInfo, SegmentedControl, SettingRow, Toggle } from "../ui";
import { say, sayWith } from "../../kit/lib/words";

export function VaultStep({
  joined,
  filesEncrypted,
  encrypt,
  setEncrypt,
  languages,
  language,
  setLanguage,
}: {
  joined: boolean;
  /** Whether the files are encrypted now; null until known. */
  filesEncrypted: boolean | null;
  encrypt: boolean;
  setEncrypt: (next: boolean) => void;
  languages: LanguageOptions | null;
  language: string;
  setLanguage: (next: string) => void;
}) {
  if (joined) {
    return (
      <div className="space-y-3 text-sm text-ink2">
        <p>
          {say(
            "You’re connected to the shared vault. Its documents, chats, and projects are already here, and its search language travels with it.",
          )}
        </p>
        <p>{say("Two things are yours alone on this account:")}</p>
        <ul className="ml-5 list-disc space-y-1">
          <li>
            {PLATFORM === "windows"
              ? sayWith(
                  "Your own <b>AI key</b>: OpenRouter, or your own. AI features wake up once it’s saved. Keys never travel between Windows accounts.",
                  { b: (c) => <strong>{c}</strong> },
                )
              : sayWith(
                  "Your own <b>AI key</b>: OpenRouter, or your own. AI features wake up once it’s saved. Keys never travel between accounts.",
                  { b: (c) => <strong>{c}</strong> },
                )}
          </li>
          <li>
            {sayWith(
              "Your own <b>sign-ins</b>: reconnect Drive, OneDrive, and calendars under Settings → Connectors when you’re ready.",
              { b: (c) => <strong>{c}</strong> },
            )}
          </li>
        </ul>
      </div>
    );
  }

  const chosen = languages?.options.find((o) => o.id === language);
  return (
    <div className="space-y-6">
      <section>
        <p className="text-sm text-ink2">
          {say(
            "PM’s database (projects, notes, chats, the search index) is encrypted. Its key stays in this device’s keychain, so there’s nothing to remember.",
          )}
        </p>
        {filesEncrypted !== null && (
          <SettingRow
            label={say("Encrypt your files too")}
            description={say(
              "Off: your documents, chats and saved notes are also Markdown files that any tool can open, not encrypted by PM. On: other tools can no longer open them, and if the key in this computer's keychain is ever lost, only a PM backup brings them back.",
            )}
          >
            {(a11y) => <Toggle {...a11y} checked={encrypt} onChange={setEncrypt} />}
          </SettingRow>
        )}
        <SectionInfo title={say("What protects the files when this is off?")}>
          <p>
            {say(
              "Your computer’s own disk encryption (BitLocker on Windows, FileVault on macOS, LUKS on Linux) protects them.",
            )}
          </p>
          <p>
            {say(
              "Encrypting them does not slow PM down. You can change this later in Settings → Data & Security.",
            )}
          </p>
        </SectionInfo>
      </section>

      {languages && languages.options.length > 1 && (
        <section className="border-t border-rule pt-4">
          <h2 className="pm-h2">{say("Search language")}</h2>
          <p className="mt-1 text-sm text-ink3">
            {say(
              "How your library is searched. Pick the one that fits what you write; neither is better.",
            )}
          </p>
          <div className="mt-3">
            <SegmentedControl
              ariaLabel={say("Search language")}
              value={language}
              onChange={setLanguage}
              options={languages.options.map((o) => ({ value: o.id, label: o.label }))}
            />
          </div>
          <p className="mt-2 text-sm text-ink2">
            {chosen?.multilingual
              ? say(
                  "For libraries with real non-English content: it finds meaning across 100+ languages, not just matching words. It downloads a larger model the first time (about 1 GB, once) and uses a little more disk and time per search.",
                )
              : say(
                  "For libraries that are mostly English. It works straight away and stays small and fast. Files in other languages can still be found by keyword.",
                )}
          </p>
          <p className="mt-2 text-sm text-ink3">
            {say(
              "You can switch later in Settings → Search. PM then re-indexes your library (longer for a large one). Your original files are never touched.",
            )}
          </p>
          <SectionInfo title={say("Compare the two")}>
            <LanguageCompareTable />
          </SectionInfo>
        </section>
      )}

      {/* Windows only: the guided share flow it points at is offered nowhere else (VaultCard), so on a
          Mac or Linux the line would name a button that isn't there. */}
      {PLATFORM === "windows" && (
        <p className="border-t border-rule pt-4 text-sm text-ink3">
          {say(
            "Want to open the same vault from another Windows account on this PC? Set that up after setup, under Settings → Data & Security → Share with other accounts.",
          )}
        </p>
      )}
    </div>
  );
}

/** English against Multilingual, framed as "which fits your content", never better or worse. */
function LanguageCompareTable() {
  const rows: Array<[string, string, string]> = [
    [say("Best for"), say("Mostly-English libraries"), say("Real non-English content")],
    [say("Languages"), say("English"), say("100+ languages")],
    [
      say("Finds meaning in other languages?"),
      say("No, keyword matches only"),
      say("Yes, understands meaning"),
    ],
    [say("First-time download"), say("None, built in"), say("About 1 GB, once (then kept)")],
    [say("Disk per vault"), say("Smallest"), say("Larger (about 2.7× the search data)")],
    [say("Speed"), say("Fastest"), say("A little slower per search")],
    [say("Model"), "bge-small-en", "multilingual-e5-large"],
  ];
  return (
    <table className="w-full text-left text-xs">
      <thead className="text-ink3">
        <tr className="border-b border-rule">
          <th className="py-1 font-medium">
            <span className="sr-only">{say("What is compared")}</span>
          </th>
          <th className="py-1 font-medium">{say("English")}</th>
          <th className="py-1 font-medium">{say("Multilingual")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, en, ml]) => (
          <tr key={label} className="border-b border-rule align-top">
            <td className="py-1 pr-2 text-ink3">{label}</td>
            <td className="py-1 pr-2 text-ink2">{en}</td>
            <td className="py-1 text-ink2">{ml}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
