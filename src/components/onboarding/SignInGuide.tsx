// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's walkthrough for linking one service: the steps it still needs, one open at a time, each with the
// page it happens on. The list is settled when the guide opens, so a saved ID ticks its step rather than
// making the steps above it vanish; the next guide of the same provider is then the short one.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { isIcloudAddress, modeWords } from "../../lib/contactsWords";
import {
  ACCOUNT_SERVICES,
  GOOGLE_APIS,
  SERVICE_NAMES,
  googleApiPage,
  outcomeWords,
} from "../../lib/everything";
import { listed } from "../../lib/labelChangeWords";
import {
  APPLE_ACCOUNT_URL,
  AZURE_FREE_URL,
  GOOGLE_PAGES,
  MICROSOFT_REGISTER_URL,
} from "../../lib/providerPages";
import { AboutEverything } from "../connectors/Everything";
import { EverythingTick } from "../mail/WholeMail";
import { SharedDrivesManager } from "../DriveSharedDrives";
import { OneDriveFolders } from "../OneDriveFolders";
import {
  Button,
  Callout,
  Collapsible,
  CopyLinkButton,
  Input,
  RadioChoice,
  SectionInfo,
} from "../ui";
import {
  COMPANY,
  SERVICES,
  effortLine,
  guideSteps,
  heldFor,
  isShort,
  isWhole,
  partsOf,
  siblings,
  type Service,
  type StepId,
} from "./signInSteps";
import type { SignIns } from "./useSignIns";

const strong = "font-medium text-ink";

/** Opens a provider's page in the browser, beside a way to take the link to another one. */
function PageLink({ href, children }: { href: string; children: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="text-sm text-accent-text underline hover:brightness-110"
      >
        {children}
      </a>
      <CopyLinkButton url={href} to={children.replace(/^Open /, "")} />
    </span>
  );
}

function Labelled({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  type?: "text" | "password" | "email";
  placeholder?: string;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm text-ink3">
      {label}
      <Input
        data-dictation="off"
        type={type}
        autoComplete="off"
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** The Google APIs a service works through, each turned on in the person's own project. */
const apisOf = (service: Service) =>
  SERVICES[service].provider === "google" ? partsOf(service).flatMap((s) => GOOGLE_APIS[s]) : [];

/** How a service of Microsoft's comes into PM with no app registered, where there is a way. */
const MICROSOFT_WITHOUT: Partial<Record<Service, string>> = {
  "outlook-calendar":
    "Publish your calendar on Outlook’s website and give PM its link: go back to the list and pick A calendar link. PM then reads that calendar only, and anyone who has the link can too.",
  onedrive:
    "Let the OneDrive app keep your files on this computer, then add that folder to PM: go back to the list and pick A folder.",
};

/** The page that turns on the API a failed sign-in or read was missing, or null for any other error. */
const apiPage = (service: Service, message: string | null | undefined) => {
  const parts = partsOf(service);
  return SERVICES[service].provider === "google" && parts.length === 1
    ? googleApiPage(parts[0], message)
    : null;
};

function ApiOff({ page, after }: { page: { name: string; url: string }; after: string }) {
  return (
    <Callout size="md">
      <p>The {page.name} isn&rsquo;t turned on in your Google project yet.</p>
      <p className="mt-1">
        <a
          href={page.url}
          target="_blank"
          rel="noreferrer"
          className="text-accent-text underline hover:brightness-110"
        >
          Turn it on
        </a>{" "}
        with your project picked at the top, give it a minute, then {after}.
      </p>
    </Callout>
  );
}

export function SignInGuide({
  service,
  signIns,
  again,
  onOpen,
}: {
  service: Service;
  signIns: SignIns;
  again: boolean;
  /** Go straight to another service's guide. */
  onOpen: (next: Service) => void;
}) {
  const { state, typed, type, ticked, tick, busy, error, mode, setMode, askApple } = signIns;
  const { provider, brings } = SERVICES[service];
  const company = COMPANY[provider];
  const linked = state.linked[service];
  const [settled] = useState(() => ({
    state,
    steps: guideSteps(service, state, askApple),
    short: isShort(service, state) && !askApple,
  }));
  // Except that a password Apple refuses adds the step that asks for a new one, and that how many Google
  // accounts there will be decides what comes after that question.
  const { googleAccounts } = state;
  const steps =
    provider === "google"
      ? guideSteps(service, { ...settled.state, googleAccounts })
      : askApple && provider === "apple"
        ? guideSteps(service, state, true)
        : settled.steps;
  const short = settled.short && !(askApple && provider === "apple");

  const keyOf = (id: StepId) => (id === "api" ? `${service}:api` : `${provider}:${id}`);
  // PM can see a saved ID, and that it was made; the rest is the person's word.
  const isDone = (id: StepId): boolean => {
    switch (id) {
      case "accounts":
        return state.googleReady || googleAccounts !== null;
      case "project":
      case "audience":
        return state.googleReady || ticked.has(keyOf(id));
      case "personal":
      case "client":
        return state.googleReady;
      case "register":
        return state.microsoftReady || ticked.has(keyOf(id));
      case "client-id":
        return state.microsoftReady;
      case "sign-in":
        return linked.length > 0;
      case "api":
        // Those of everything are all of them.
        return ticked.has(keyOf(id)) || ticked.has(`${provider}-everything:api`);
      default:
        return ticked.has(keyOf(id));
    }
  };
  const next = steps.find((id) => !isDone(id)) ?? "sign-in";
  // A step opened by hand, until something is done; then the next one left.
  const [opened, setOpened] = useState<StepId | null>(null);
  const open = opened ?? next;

  // Going on takes the keyboard along: the button just pressed has gone with its step.
  const titles = useRef(new Map<StepId, HTMLButtonElement | null>());
  const before = useRef(next);
  useEffect(() => {
    if (before.current === next) return;
    before.current = next;
    titles.current.get(next)?.focus();
  }, [next]);

  const words = modeWords(provider === "apple" ? "icloud" : provider);
  const contacts = service.endsWith("-contacts");
  const mail = service.endsWith("-mail");
  const held = askApple ? null : heldFor(service, state);
  const linking = busy === service;
  const failed = error?.from === service ? error.message : null;
  const apis = apisOf(service);
  const whole = isWhole(service);

  const did = (id: StepId, label = "Done, next") => (
    <Button
      onClick={() => {
        tick(keyOf(id));
        setOpened(null);
      }}
    >
      {label}
    </Button>
  );

  const modeChoice = contacts && (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-sm text-ink3">How should PM use them?</legend>
      {(["once", "live"] as const).map((m) => (
        <RadioChoice
          key={m}
          name={`setup-${service}`}
          value={m}
          current={mode}
          onSelect={setMode}
          label={words[m].label}
          detail={words[m].detail}
          disabled={busy !== null}
        />
      ))}
    </fieldset>
  );

  const howMany = (n: "one" | "several", label: string) => (
    <Button
      variant={googleAccounts === n ? "primary" : "secondary"}
      aria-pressed={googleAccounts === n}
      onClick={() => {
        signIns.setGoogleAccounts(n);
        setOpened(null);
      }}
    >
      {label}
    </Button>
  );

  const pasteGoogle = (
    <>
      <Labelled
        label="Client ID"
        value={typed.googleId}
        onChange={(googleId) => type({ googleId })}
        placeholder="…apps.googleusercontent.com"
      />
      <Labelled
        label="Client secret"
        type="password"
        value={typed.googleSecret}
        onChange={(googleSecret) => type({ googleSecret })}
      />
      <p className="text-ink3">PM keeps both in this computer&rsquo;s keychain.</p>
      {error?.from === "google-client" && (
        <Callout as="p" size="md">
          {error.message}
        </Callout>
      )}
      <div>
        <Button
          disabled={busy !== null || !typed.googleId.trim() || !typed.googleSecret.trim()}
          onClick={() => {
            setOpened(null);
            void signIns.saveGoogle();
          }}
        >
          {busy === "google-client" ? "Saving…" : "Save"}
        </Button>
      </div>
    </>
  );

  // An Apple Account that isn't an iCloud address doesn't say what its mailbox is called.
  const asksMailbox = (appleId: string) =>
    mail && appleId.trim() !== "" && !isIcloudAddress(appleId);
  const mailboxField = (
    <Labelled
      label="Your iCloud Mail address"
      type="email"
      value={typed.mailAddress}
      onChange={(mailAddress) => type({ mailAddress })}
      placeholder="name@icloud.com"
    />
  );

  const step: Record<StepId, () => { title: string; body: ReactNode }> = {
    accounts: () => ({
      title: "How many Google accounts will you link?",
      body: (
        <>
          <p>
            Count them for everything: calendar, contacts, mail and files. Google has a shorter way
            for one, but it can&rsquo;t be changed later: a second account would need a project of
            its own.
          </p>
          <div className="flex flex-wrap gap-2">
            {howMany("one", "One")}
            {howMany("several", "More than one")}
          </div>
          <p className="text-ink3">Not sure, or a work or school account? Choose More than one.</p>
        </>
      ),
    }),
    personal: () => ({
      title: "Make your own Google sign-in and paste it here",
      body: (
        <>
          <p>
            Sign in with the Google account you want to link. Make a new project there, named
            anything, such as PM. Check that the type is <span className={strong}>Desktop app</span>{" "}
            and press <span className={strong}>Create</span>. It is free.
          </p>
          <PageLink href={GOOGLE_PAGES.personal}>Open Google Cloud</PageLink>
          <p>Copy both before you close that window: Google shows the whole secret only once.</p>
          {pasteGoogle}
        </>
      ),
    }),
    project: () => ({
      title: "Make a Google project",
      body: (
        <>
          <p>
            Sign in with any of your Google accounts. Name the project anything, such as PM, and
            press <span className={strong}>Create</span>. It is free.
          </p>
          <PageLink href={GOOGLE_PAGES.project}>Open Google Cloud</PageLink>
          <div>{did("project")}</div>
        </>
      ),
    }),
    api: () => ({
      title: whole
        ? "Turn on what PM uses at Google"
        : `Turn on the ${listed(apis.map((a) => a.name.replace(/^Google /, "").replace(/ API$/, "")))} ${apis.length === 1 ? "API" : "APIs"}`,
      body: (
        <>
          <p>
            Check that your project is picked at the top, then press{" "}
            <span className={strong}>Enable</span>.{short && " Already on? Go to the next step."}
          </p>
          {(whole || !short) && (
            <div>
              <PageLink href={GOOGLE_PAGES.allApis}>
                {whole ? "Open all six APIs" : "Open all six APIs PM can use"}
              </PageLink>
              <span className="block text-ink3">
                {whole
                  ? "Calendar, People, Gmail, Drive, Docs and Sheets, on one page."
                  : "One page for calendar, contacts, mail and files, so you won’t need this step again."}
              </span>
            </div>
          )}
          {whole ? (
            <SectionInfo title="Turn them on one by one">
              {apis.map((a) => (
                <p key={a.url}>
                  <PageLink href={a.url}>{`Open the ${a.name}`}</PageLink>
                </p>
              ))}
            </SectionInfo>
          ) : (
            <>
              {!short && <p>Or only what this needs:</p>}
              {apis.map((a) => (
                <div key={a.url}>
                  <PageLink href={a.url}>{`Open the ${a.name}`}</PageLink>
                </div>
              ))}
            </>
          )}
          {service === "google-drive" && (
            <p>
              Sheets lets PM read a spreadsheet&rsquo;s tabs and column headers. Docs lets you edit
              a Google Doc in PM.
            </p>
          )}
          <div>{did("api")}</div>
        </>
      ),
    }),
    audience: () => ({
      title: "Say who can use it",
      body: (
        <>
          <p>
            If Google shows <span className={strong}>Get started</span>, press it: give a name and
            your email, and choose <span className={strong}>External</span>. Then press{" "}
            <span className={strong}>Audience → Publish app</span>, so that all your accounts can
            sign in and stay signed in.
          </p>
          <PageLink href={GOOGLE_PAGES.audience}>Open Audience</PageLink>
          <SectionInfo title="What does publishing do?">
            <p>
              It makes the consent screen public, but only your saved secret can use it. If you
              would rather not, leave it in Testing and add each Google address under{" "}
              <span className={strong}>Test users</span>. Google then signs PM out every 7 days.
            </p>
          </SectionInfo>
          <div>{did("audience")}</div>
        </>
      ),
    }),
    client: () => ({
      title: "Make the sign-in and paste it here",
      body: (
        <>
          <p>
            Press <span className={strong}>Create client</span>, choose{" "}
            <span className={strong}>Desktop app</span> and press{" "}
            <span className={strong}>Create</span>. Copy both before you close that window: Google
            shows the whole secret only once.
          </p>
          <PageLink href={GOOGLE_PAGES.clients}>Open Clients</PageLink>
          {pasteGoogle}
        </>
      ),
    }),
    register: () => ({
      title: "Register an app with Microsoft",
      body: (
        <>
          <p>
            With a personal Microsoft account, make a free Azure account first: Microsoft no longer
            lets you register an app without one. Azure asks for a phone number and a bank card to
            check who you are. A work or school account doesn&rsquo;t need this, but its admin may
            have to let you register apps.
          </p>
          <PageLink href={AZURE_FREE_URL}>Open Azure free account</PageLink>
          {MICROSOFT_WITHOUT[service] && (
            <SectionInfo title="Rather not make an Azure account?">
              <p>{MICROSOFT_WITHOUT[service]}</p>
            </SectionInfo>
          )}
          <p>
            On Microsoft&rsquo;s App registrations page, press{" "}
            <span className={strong}>New registration</span> and name it anything, such as PM.
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              Under <span className={strong}>Supported account types</span>, choose{" "}
              <span className={strong}>
                Accounts in any organizational directory and personal Microsoft accounts
              </span>
              .
            </li>
            <li>
              Under <span className={strong}>Redirect URI</span>, pick{" "}
              <span className={strong}>Public client/native (mobile &amp; desktop)</span> and enter{" "}
              <span className="font-mono text-xs text-ink">http://127.0.0.1</span>
            </li>
          </ul>
          <p>
            Then press <span className={strong}>Register</span>.
          </p>
          <PageLink href={MICROSOFT_REGISTER_URL}>Open App registrations</PageLink>
          <div>{did("register")}</div>
        </>
      ),
    }),
    "client-id": () => ({
      title: "Paste its ID",
      body: (
        <>
          <p>
            Copy the <span className={strong}>Application (client) ID</span> from the app&rsquo;s
            Overview page. There is no secret to make.
          </p>
          <Labelled
            label="Application (client) ID"
            value={typed.microsoftId}
            onChange={(microsoftId) => type({ microsoftId })}
          />
          {error?.from === "microsoft-client" && (
            <Callout as="p" size="md">
              {error.message}
            </Callout>
          )}
          <div>
            <Button
              disabled={busy !== null || !typed.microsoftId.trim()}
              onClick={() => {
                setOpened(null);
                void signIns.saveMicrosoft();
              }}
            >
              {busy === "microsoft-client" ? "Saving…" : "Save"}
            </Button>
          </div>
        </>
      ),
    }),
    password: () => ({
      title: "Make a password for PM",
      body: (
        <>
          <p>
            Apple doesn&rsquo;t let other apps sign in the usual way. It makes a separate password
            for one app, which you can delete at any time.
          </p>
          <p>
            Go to <span className={strong}>Sign-In and Security → App-Specific Passwords</span>, add
            one called PM, and copy it.
          </p>
          <PageLink href={APPLE_ACCOUNT_URL}>Open your Apple Account</PageLink>
          <div>{did("password")}</div>
        </>
      ),
    }),
    "sign-in": () => {
      if (provider !== "apple")
        return {
          title: `Sign in with ${company}`,
          body: (
            <>
              {modeChoice}
              <p>
                Your browser opens.{" "}
                {provider !== "google"
                  ? "Microsoft may call the app unverified. That is the one you registered, so continue past it."
                  : googleAccounts === "one"
                    ? "Pick the account that made the project: no other can sign in."
                    : "Google says it hasn’t verified the app. That is your own project, so continue past it."}
              </p>
              {provider === "google" && short && googleAccounts === null && (
                <p>
                  A Personal project only lets in the account that made it, and one in Testing only
                  its test users. Give another account its own project in Settings → Connectors.
                </p>
              )}
              {whole && (
                <>
                  <fieldset disabled={busy !== null}>
                    <legend className="flex items-center gap-1 text-ink3">
                      What should PM get?
                      <AboutEverything company={provider === "google" ? "Google" : "Microsoft"} />
                    </legend>
                    <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1.5">
                      {ACCOUNT_SERVICES.map((s) => (
                        <label key={s} className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={!signIns.without.has(s)}
                            onChange={(e) => {
                              const next = new Set(signIns.without);
                              if (e.currentTarget.checked) next.delete(s);
                              else next.add(s);
                              signIns.setWithout(next);
                            }}
                          />
                          {SERVICE_NAMES[provider === "google" ? "Google" : "Microsoft"][s]}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  {provider === "google" && <p>Leave every box Google shows ticked.</p>}
                </>
              )}
              {mail && (
                <EverythingTick
                  checked={signIns.wholeMail}
                  disabled={busy !== null}
                  onChange={signIns.setWholeMail}
                  otherwise={
                    provider === "google"
                      ? "PM only reads it. Leave both of Google’s boxes ticked."
                      : "PM only reads it."
                  }
                  ticked={
                    provider === "google"
                      ? "Filing, sending and rules too. Leave every box Google shows ticked."
                      : "Sending and rules too, asked for together."
                  }
                />
              )}
              <div>
                <Button
                  variant="primary"
                  disabled={
                    busy !== null ||
                    (whole && signIns.without.size === ACCOUNT_SERVICES.length) ||
                    !(provider === "google" ? state.googleReady : state.microsoftReady)
                  }
                  onClick={() => void signIns.link(service)}
                >
                  {linking ? `Waiting for ${company}…` : `Sign in with ${company}`}
                </Button>
              </div>
            </>
          ),
        };
      if (held !== null)
        return {
          title: contacts
            ? "Add your contacts"
            : mail
              ? "Turn on your mail"
              : "Turn on your calendars",
          body: (
            <>
              {modeChoice}
              {asksMailbox(held) ? (
                <>
                  <p>PM uses the password it already has for {held}.</p>
                  {mailboxField}
                </>
              ) : (
                <p>PM uses the password it already has for {held}, so there is nothing to type.</p>
              )}
              <div>
                <Button
                  variant="primary"
                  disabled={busy !== null || (asksMailbox(held) && !typed.mailAddress.trim())}
                  onClick={() => void signIns.link(service)}
                >
                  {linking
                    ? "Asking Apple…"
                    : contacts
                      ? "Add contacts"
                      : mail
                        ? "Turn on mail"
                        : "Turn on calendars"}
                </Button>
              </div>
            </>
          ),
        };
      const ready =
        typed.appleId.trim() !== "" &&
        typed.appleSecret.trim() !== "" &&
        (!asksMailbox(typed.appleId) || typed.mailAddress.trim() !== "");
      return {
        title: "Link your Apple account",
        body: (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy === null && ready) void signIns.link(service);
            }}
          >
            <Labelled
              label="Apple Account email"
              type="email"
              value={typed.appleId}
              onChange={(appleId) => type({ appleId })}
            />
            <Labelled
              label="App-specific password"
              type="password"
              value={typed.appleSecret}
              onChange={(appleSecret) => type({ appleSecret })}
            />
            {asksMailbox(typed.appleId) && mailboxField}
            {modeChoice}
            <p className="text-ink3">
              PM keeps the password in this computer&rsquo;s keychain and sends it only to
              Apple&rsquo;s iCloud servers. Apple can&rsquo;t limit what it opens, so it could read
              and change your iCloud mail, calendars and contacts. PM changes none of them unless
              you turn on sending for contacts, later, in Settings.
            </p>
            <Button type="submit" variant="primary" disabled={busy !== null || !ready}>
              {linking ? "Asking Apple…" : "Link"}
            </Button>
          </form>
        ),
      };
    },
  };

  if (linked.length > 0) {
    return <Linked service={service} signIns={signIns} again={again} onOpen={onOpen} />;
  }

  const off = apiPage(service, failed);
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink2">{brings}</p>
      {short && (
        <p className="text-sm text-ink3">
          {provider === "apple"
            ? "Your Apple account is already linked, so this is quick."
            : `${company} sign-in is already set up, so this is the short version.`}
        </p>
      )}
      <ol className="divide-y divide-rule border-y border-rule">
        {steps.map((id, i) => {
          const { title, body } = step[id]();
          const done = isDone(id);
          const isOpen = id === open;
          return (
            <li key={id} className="py-3">
              <button
                ref={(b) => {
                  titles.current.set(id, b);
                }}
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpened(id)}
                className="flex w-full items-baseline gap-3 text-left text-sm"
              >
                <span aria-hidden className="w-5 shrink-0 text-center font-num text-ink3">
                  {done ? "✓" : i + 1}
                </span>
                <span className={isOpen ? "font-medium text-ink" : "text-ink2"}>
                  {title}
                  {done && <span className="sr-only"> (done)</span>}
                </span>
              </button>
              {isOpen && <div className="mt-2 space-y-3 pl-8 text-sm text-ink2">{body}</div>}
            </li>
          );
        })}
      </ol>
      {off ? (
        <ApiOff page={off} after="sign in again" />
      ) : (
        failed && (
          <Callout size="md">
            <p>{failed}</p>
            {provider === "google" && (
              <p className="mt-1">
                {googleAccounts === "one"
                  ? "If Google said access is blocked, sign in with the account that made the project."
                  : "If Google said access is blocked, press Publish app under Audience, or add the address under Test users there."}
              </p>
            )}
            {provider === "microsoft" && (
              <p className="mt-1">
                If Microsoft asked for admin approval, a work or school has to allow it first. A
                personal account doesn&rsquo;t need that.
              </p>
            )}
          </Callout>
        )
      )}
      {provider === "google" && (
        <p className="text-sm text-ink3">
          An account with Advanced Protection needs a project it owns: link that one in Settings →
          Connectors.
        </p>
      )}
    </div>
  );
}

/** The guide once its account is linked: what happens now, and what of the same provider is quick to add. */
function Linked({
  service,
  signIns,
  again,
  onOpen,
}: {
  service: Service;
  signIns: SignIns;
  again: boolean;
  onOpen: (next: Service) => void;
}) {
  const { state, contactStatuses, mailboxes, busy, error } = signIns;
  const { provider, name } = SERVICES[service];
  const more = siblings(service, state);
  const files = service === "google-drive" || service === "onedrive";
  const whole = isWhole(service);
  const came = whole ? signIns.came[service] : undefined;
  const company = provider === "google" ? "Google" : "Microsoft";
  const emails = state.linked[service].map((a) => a.name);
  const reading =
    service === "google-contacts"
      ? contactStatuses.find((s) => s.provider === "google" && emails.includes(s.account))?.error
      : service === "google-mail"
        ? mailboxes.find((m) => m.provider === "gmail" && m.live.error)?.live.error
        : undefined;
  const failed = error?.from === service ? error.message : null;
  const off = apiPage(service, failed ?? reading);
  // Nothing here was linked before this run, so signing in as one of these again takes nothing away.
  const another = provider === "google" && state.googleAccounts !== "one";

  // The page the steps were on has gone, and the button with it.
  const said = useRef<HTMLDivElement>(null);
  useEffect(() => said.current?.focus(), []);

  return (
    <div className="space-y-5">
      <div ref={said} tabIndex={-1} role="status">
        <p className="break-words text-sm text-ink">
          ✓ {emails.join(", ")} {emails.length === 1 ? "is" : "are"} linked.
        </p>
        <p className="mt-1 text-sm text-ink3">
          {whole
            ? again
              ? "PM is reading it now, and your files at its next check, within 15 minutes."
              : "PM is reading it now, and your files when you finish setup."
            : files
              ? again
                ? "PM starts reading it at its next check, within 15 minutes."
                : "PM starts reading it when you finish setup."
              : service.endsWith("-contacts")
                ? "PM is reading your contacts now. You can go on."
                : service.endsWith("-mail")
                  ? "PM is copying your mail now, the newest first. You can go on."
                  : "PM is reading your events now. You can go on."}{" "}
          The rest of its choices are in Settings → Connectors.
        </p>
      </div>
      {came && (
        <div className="space-y-2 text-sm text-ink2">
          {outcomeWords(company, came).on && (
            <p>Everything is on for {outcomeWords(company, came).on}.</p>
          )}
          {outcomeWords(company, came).rest.map(({ service: part, text }) => {
            const page =
              provider === "google"
                ? googleApiPage(part, came.services.find((s) => s.service === part)?.says)
                : null;
            return page ? (
              <ApiOff key={part} page={page} after={`link ${SERVICE_NAMES[company][part]} below`} />
            ) : (
              <p key={part}>{text}</p>
            );
          })}
        </div>
      )}
      {another && (
        <Button disabled={busy !== null} onClick={() => void signIns.link(service)}>
          {busy === service
            ? "Waiting for Google…"
            : whole
              ? "Link another Google account"
              : `Link another account's ${name}`}
        </Button>
      )}
      {off ? (
        <ApiOff
          page={off}
          after={
            failed
              ? "try again"
              : service === "google-mail"
                ? "press Refresh in the Mail tab"
                : "press Sync now in Settings → Connectors"
          }
        />
      ) : (
        failed && (
          <Callout as="p" size="md">
            {failed}
          </Callout>
        )
      )}
      {files &&
        emails.map((email) => (
          <Collapsible
            key={email}
            defaultOpen={false}
            title={`Choose what PM reads${emails.length > 1 ? ` of ${email}` : ""} (all of your ${service === "onedrive" ? "OneDrive" : "My Drive"} unless you do)`}
          >
            <div className="pt-3">
              {service === "onedrive" ? (
                <OneDriveFolders email={email} onSaved={() => {}} />
              ) : (
                <SharedDrivesManager email={email} onSaved={() => {}} />
              )}
            </div>
          </Collapsible>
        ))}
      {more.length > 0 && (
        <section>
          <h2 className="pm-h2">Also from {provider === "apple" ? "iCloud" : COMPANY[provider]}</h2>
          <ul className="mt-2 divide-y divide-rule border-y border-rule">
            {more.map((s) => (
              <li key={s} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0 text-sm">
                  <span className="block text-ink">{SERVICES[s].name}</span>
                  <span className="block text-ink3">{effortLine(s, state)}</span>
                </span>
                <Button size="sm" aria-label={`Link ${SERVICES[s].name}`} onClick={() => onOpen(s)}>
                  Link
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
