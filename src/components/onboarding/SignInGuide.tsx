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
  addedSince,
  effortLine,
  guideSteps,
  heldFor,
  isShort,
  isWhole,
  partsOf,
  siblings,
  takesAnother,
  type Service,
  type StepId,
} from "./signInSteps";
import type { SignIns } from "./useSignIns";
import { say, sayCommas, sayCount, sayWith } from "../../kit/lib/words";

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
  "outlook-calendar": say(
    "Publish your calendar on Outlook’s website and give PM its link: go back to the list and pick A calendar link. PM then reads that calendar only, and anyone who has the link can too.",
  ),
  onedrive: say(
    "Let the OneDrive app keep your files on this computer, then add that folder to PM: go back to the list and pick A folder.",
  ),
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
      <p>{say("The {name} isn’t turned on in your Google project yet.", { name: page.name })}</p>
      <p className="mt-1">
        {sayWith(
          "<page>Turn it on</page> with your project picked at the top, give it a minute, then {after}.",
          {
            after,
            page: (c) => (
              <a
                href={page.url}
                target="_blank"
                rel="noreferrer"
                className="text-accent-text underline hover:brightness-110"
              >
                {c}
              </a>
            ),
          },
        )}
      </p>
    </Callout>
  );
}

export function SignInGuide({
  service,
  had,
  signIns,
  again,
  onOpen,
}: {
  service: Service;
  /** The accounts it was linked to when this was opened for another one, by name. Else none. */
  had: string[];
  signIns: SignIns;
  again: boolean;
  /** Go straight to another service's guide. */
  onOpen: (next: Service) => void;
}) {
  const { state, typed, type, ticked, tick, busy, error, mode, setMode, askApple } = signIns;
  const { provider, brings } = SERVICES[service];
  const company = COMPANY[provider];
  const linked = addedSince(had, state.linked[service]);
  const adding = had.length > 0;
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
      ? guideSteps(service, { ...settled.state, googleAccounts }).filter(
          // Another account of a service that is linked goes through the same project: its API is on.
          (id) => !(adding && settled.state.googleReady && id === "api"),
        )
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

  const did = (id: StepId, label = say("Done, next")) => (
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
      <legend className="text-sm text-ink3">{say("How should PM use them?")}</legend>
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
        label={say("Client ID")}
        value={typed.googleId}
        onChange={(googleId) => type({ googleId })}
        placeholder={say("…apps.googleusercontent.com")}
      />
      <Labelled
        label={say("Client secret")}
        type="password"
        value={typed.googleSecret}
        onChange={(googleSecret) => type({ googleSecret })}
      />
      <p className="text-ink3">{say("PM keeps both in this computer’s keychain.")}</p>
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
          {busy === "google-client" ? say("Saving…") : say("Save")}
        </Button>
      </div>
    </>
  );

  // An Apple Account that isn't an iCloud address doesn't say what its mailbox is called.
  const asksMailbox = (appleId: string) =>
    mail && appleId.trim() !== "" && !isIcloudAddress(appleId);
  const mailboxField = (
    <Labelled
      label={say("Your iCloud Mail address")}
      type="email"
      value={typed.mailAddress}
      onChange={(mailAddress) => type({ mailAddress })}
      placeholder={say("name@icloud.com")}
    />
  );

  const step: Record<StepId, () => { title: string; body: ReactNode }> = {
    accounts: () => ({
      title: say("How many Google accounts will you link?"),
      body: (
        <>
          <p>
            {say(
              "Count them for everything: calendar, contacts, mail and files. Google has a shorter way for one, but it can’t be changed later: a second account would need a project of its own.",
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            {howMany("one", say("One"))}
            {howMany("several", say("More than one"))}
          </div>
          <p className="text-ink3">
            {say("Not sure, or a work or school account? Choose More than one.")}
          </p>
        </>
      ),
    }),
    personal: () => ({
      title: say("Make your own Google sign-in and paste it here"),
      body: (
        <>
          <p>
            {sayWith(
              "Sign in with the Google account you want to link. Make a new project there, named anything, such as PM. Check that the type is <span>Desktop app</span> and press <span2>Create</span2>. It is free.",
              {
                span: (c) => <span className={strong}>{c}</span>,
                span2: (c) => <span className={strong}>{c}</span>,
              },
            )}
          </p>
          <PageLink href={GOOGLE_PAGES.personal}>{say("Open Google Cloud")}</PageLink>
          <p>
            {say(
              "Copy both before you close that window: Google shows the whole secret only once.",
            )}
          </p>
          {pasteGoogle}
        </>
      ),
    }),
    project: () => ({
      title: say("Make a Google project"),
      body: (
        <>
          <p>
            {sayWith(
              "Sign in with any of your Google accounts. Name the project anything, such as PM, and press <span>Create</span>. It is free.",
              { span: (c) => <span className={strong}>{c}</span> },
            )}
          </p>
          <PageLink href={GOOGLE_PAGES.project}>{say("Open Google Cloud")}</PageLink>
          <div>{did("project")}</div>
        </>
      ),
    }),
    api: () => ({
      title: whole
        ? say("Turn on what PM uses at Google")
        : sayCount(apis.length, "Turn on the {listed} API", "Turn on the {listed} APIs", {
            listed: listed(apis.map((a) => a.name.replace(/^Google /, "").replace(/ API$/, ""))),
          }),
      body: (
        <>
          <p>
            {say("Check that your project is picked at the top, then press")}{" "}
            <span className={strong}>{say("Enable")}</span>.
            {short ? ` ${say("Already on? Go to the next step.")}` : ""}
          </p>
          {(whole || !short) && (
            <div>
              <PageLink href={GOOGLE_PAGES.allApis}>
                {whole ? say("Open all six APIs") : say("Open all six APIs PM can use")}
              </PageLink>
              <span className="block text-ink3">
                {whole
                  ? say("Calendar, People, Gmail, Drive, Docs and Sheets, on one page.")
                  : say(
                      "One page for calendar, contacts, mail and files, so you won’t need this step again.",
                    )}
              </span>
            </div>
          )}
          {whole ? (
            <SectionInfo title={say("Turn them on one by one")}>
              {apis.map((a) => (
                <p key={a.url}>
                  <PageLink href={a.url}>{say("Open the {name}", { name: a.name })}</PageLink>
                </p>
              ))}
            </SectionInfo>
          ) : (
            <>
              {!short && <p>{say("Or only what this needs:")}</p>}
              {apis.map((a) => (
                <div key={a.url}>
                  <PageLink href={a.url}>{say("Open the {name}", { name: a.name })}</PageLink>
                </div>
              ))}
            </>
          )}
          {service === "google-drive" && (
            <p>
              {say(
                "Sheets lets PM read a spreadsheet’s tabs and column headers. Docs lets you edit a Google Doc in PM.",
              )}
            </p>
          )}
          <div>{did("api")}</div>
        </>
      ),
    }),
    audience: () => ({
      title: say("Say who can use it"),
      body: (
        <>
          <p>
            {sayWith(
              "If Google shows <span>Get started</span>, press it: give a name and your email, and choose <span2>External</span2>. Then press <span3>Audience → Publish app</span3>, so that all your accounts can sign in and stay signed in.",
              {
                span: (c) => <span className={strong}>{c}</span>,
                span2: (c) => <span className={strong}>{c}</span>,
                span3: (c) => <span className={strong}>{c}</span>,
              },
            )}
          </p>
          <PageLink href={GOOGLE_PAGES.audience}>{say("Open Audience")}</PageLink>
          <SectionInfo title={say("What does publishing do?")}>
            <p>
              {sayWith(
                "It makes the consent screen public, but only your saved secret can use it. If you would rather not, leave it in Testing and add each Google address under <span>Test users</span>. Google then signs PM out every 7 days.",
                { span: (c) => <span className={strong}>{c}</span> },
              )}
            </p>
          </SectionInfo>
          <div>{did("audience")}</div>
        </>
      ),
    }),
    client: () => ({
      title: say("Make the sign-in and paste it here"),
      body: (
        <>
          <p>
            {sayWith(
              "Press <span>Create client</span>, choose <span2>Desktop app</span2> and press <span3>Create</span3>. Copy both before you close that window: Google shows the whole secret only once.",
              {
                span: (c) => <span className={strong}>{c}</span>,
                span2: (c) => <span className={strong}>{c}</span>,
                span3: (c) => <span className={strong}>{c}</span>,
              },
            )}
          </p>
          <PageLink href={GOOGLE_PAGES.clients}>{say("Open Clients")}</PageLink>
          {pasteGoogle}
        </>
      ),
    }),
    register: () => ({
      title: say("Register an app with Microsoft"),
      body: (
        <>
          <p>
            {say(
              "With a personal Microsoft account, make a free Azure account first: Microsoft no longer lets you register an app without one. Azure asks for a phone number and a bank card to check who you are. A work or school account doesn’t need this, but its admin may have to let you register apps.",
            )}
          </p>
          <PageLink href={AZURE_FREE_URL}>{say("Open Azure free account")}</PageLink>
          {MICROSOFT_WITHOUT[service] && (
            <SectionInfo title={say("Rather not make an Azure account?")}>
              <p>{MICROSOFT_WITHOUT[service]}</p>
            </SectionInfo>
          )}
          <p>
            {sayWith(
              "On Microsoft’s App registrations page, press <span>New registration</span> and name it anything, such as PM.",
              { span: (c) => <span className={strong}>{c}</span> },
            )}
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              {sayWith("Under <span>Supported account types</span>, choose", {
                span: (c) => <span className={strong}>{c}</span>,
              })}{" "}
              <span className={strong}>
                {say("Accounts in any organizational directory and personal Microsoft accounts")}
              </span>
              .
            </li>
            <li>
              {sayWith(
                "Under <span>Redirect URI</span>, pick <span2>Public client/native (mobile & desktop)</span2> and enter",
                {
                  span: (c) => <span className={strong}>{c}</span>,
                  span2: (c) => <span className={strong}>{c}</span>,
                },
              )}{" "}
              <span className="font-mono text-xs text-ink">{say("http://127.0.0.1")}</span>
            </li>
          </ul>
          <p>
            {sayWith("Then press <span>Register</span>.", {
              span: (c) => <span className={strong}>{c}</span>,
            })}
          </p>
          <PageLink href={MICROSOFT_REGISTER_URL}>{say("Open App registrations")}</PageLink>
          <div>{did("register")}</div>
        </>
      ),
    }),
    "client-id": () => ({
      title: say("Paste its ID"),
      body: (
        <>
          <p>
            {sayWith(
              "Copy the <span>Application (client) ID</span> from the app’s Overview page. There is no secret to make.",
              { span: (c) => <span className={strong}>{c}</span> },
            )}
          </p>
          <Labelled
            label={say("Application (client) ID")}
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
              {busy === "microsoft-client" ? say("Saving…") : say("Save")}
            </Button>
          </div>
        </>
      ),
    }),
    password: () => ({
      title: say("Make a password for PM"),
      body: (
        <>
          <p>
            {say(
              "Apple doesn’t let other apps sign in the usual way. It makes a separate password for one app, which you can delete at any time.",
            )}
          </p>
          <p>
            {sayWith(
              "Go to <span>Sign-In and Security → App-Specific Passwords</span>, add one called PM, and copy it.",
              { span: (c) => <span className={strong}>{c}</span> },
            )}
          </p>
          <PageLink href={APPLE_ACCOUNT_URL}>{say("Open your Apple Account")}</PageLink>
          <div>{did("password")}</div>
        </>
      ),
    }),
    "sign-in": () => {
      if (provider !== "apple")
        return {
          title: say("Sign in with {company}", { company }),
          body: (
            <>
              {modeChoice}
              <p>
                {provider !== "google"
                  ? say(
                      "Your browser opens. Microsoft may call the app unverified. That is the one you registered, so continue past it.",
                    )
                  : googleAccounts === "one"
                    ? say(
                        "Your browser opens. Pick the account that made the project: no other can sign in.",
                      )
                    : say(
                        "Your browser opens. Google says it hasn’t verified the app. That is your own project, so continue past it.",
                      )}
              </p>
              {provider === "google" && short && googleAccounts === null && (
                <p>
                  {say(
                    "A Personal project only lets in the account that made it, and one in Testing only its test users. Give another account its own project in Settings → Connectors.",
                  )}
                </p>
              )}
              {whole && (
                <>
                  <fieldset disabled={busy !== null}>
                    <legend className="flex items-center gap-1 text-ink3">
                      {say("What should PM get?")}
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
                  {provider === "google" && <p>{say("Leave every box Google shows ticked.")}</p>}
                </>
              )}
              {mail && (
                <EverythingTick
                  checked={signIns.wholeMail}
                  disabled={busy !== null}
                  onChange={signIns.setWholeMail}
                  otherwise={
                    provider === "google"
                      ? say("PM only reads it. Leave both of Google’s boxes ticked.")
                      : say("PM only reads it.")
                  }
                  ticked={
                    provider === "google"
                      ? say("Filing, sending and rules too. Leave every box Google shows ticked.")
                      : say("Sending and rules too, asked for together.")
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
                  {linking
                    ? say("Waiting for {company}…", { company })
                    : say("Sign in with {company}", { company })}
                </Button>
              </div>
            </>
          ),
        };
      if (held !== null)
        return {
          title: contacts
            ? say("Add your contacts")
            : mail
              ? say("Turn on your mail")
              : say("Turn on your calendars"),
          body: (
            <>
              {modeChoice}
              {asksMailbox(held) ? (
                <>
                  <p>{say("PM uses the password it already has for {held}.", { held })}</p>
                  {mailboxField}
                </>
              ) : (
                <p>
                  {say(
                    "PM uses the password it already has for {held}, so there is nothing to type.",
                    { held },
                  )}
                </p>
              )}
              <div>
                <Button
                  variant="primary"
                  disabled={busy !== null || (asksMailbox(held) && !typed.mailAddress.trim())}
                  onClick={() => void signIns.link(service)}
                >
                  {linking
                    ? say("Asking Apple…")
                    : contacts
                      ? say("Add contacts")
                      : mail
                        ? say("Turn on mail")
                        : say("Turn on calendars")}
                </Button>
                {adding && (
                  <Button
                    variant="tertiary"
                    className="ml-2"
                    disabled={busy !== null}
                    onClick={signIns.askOtherApple}
                  >
                    {say("Use another Apple account")}
                  </Button>
                )}
              </div>
            </>
          ),
        };
      const ready =
        typed.appleId.trim() !== "" &&
        typed.appleSecret.trim() !== "" &&
        (!asksMailbox(typed.appleId) || typed.mailAddress.trim() !== "");
      return {
        title: say("Link your Apple account"),
        body: (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy === null && ready) void signIns.link(service);
            }}
          >
            <Labelled
              label={say("Apple Account email")}
              type="email"
              value={typed.appleId}
              onChange={(appleId) => type({ appleId })}
            />
            <Labelled
              label={say("App-specific password")}
              type="password"
              value={typed.appleSecret}
              onChange={(appleSecret) => type({ appleSecret })}
            />
            {asksMailbox(typed.appleId) && mailboxField}
            {modeChoice}
            <p className="text-ink3">
              {say(
                "PM keeps the password in this computer’s keychain and sends it only to Apple’s iCloud servers. Apple can’t limit what it opens, so it could read and change your iCloud mail, calendars and contacts. PM changes none of them unless you turn on sending for contacts, later, in Settings.",
              )}
            </p>
            <Button type="submit" variant="primary" disabled={busy !== null || !ready}>
              {linking ? say("Asking Apple…") : say("Link")}
            </Button>
          </form>
        ),
      };
    },
  };

  if (linked.length > 0) {
    return <Linked service={service} had={had} signIns={signIns} again={again} onOpen={onOpen} />;
  }

  const off = apiPage(service, failed);
  return (
    <div className="space-y-4">
      {adding ? (
        <p className="break-words text-sm text-ink2">
          {provider === "apple"
            ? say("Already linked: {accounts}. Nothing changes there.", {
                accounts: sayCommas(had),
              })
            : say(
                "Already linked: {accounts}. Nothing changes there. Pick another account on {company}’s page.",
                { accounts: sayCommas(had), company },
              )}
        </p>
      ) : (
        <p className="text-sm text-ink2">{brings}</p>
      )}
      {short && !adding && (
        <p className="text-sm text-ink3">
          {provider === "apple"
            ? say("Your Apple account is already linked, so this is quick.")
            : say("{company} sign-in is already set up, so this is the short version.", {
                company,
              })}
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
                  {done && <span className="sr-only"> {say("(done)")}</span>}
                </span>
              </button>
              {isOpen && <div className="mt-2 space-y-3 pl-8 text-sm text-ink2">{body}</div>}
            </li>
          );
        })}
      </ol>
      {off ? (
        <ApiOff page={off} after={say("sign in again")} />
      ) : (
        failed && (
          <Callout size="md">
            <p>{failed}</p>
            {provider === "google" && (
              <p className="mt-1">
                {googleAccounts === "one"
                  ? say(
                      "If Google said access is blocked, sign in with the account that made the project.",
                    )
                  : say(
                      "If Google said access is blocked, press Publish app under Audience, or add the address under Test users there.",
                    )}
              </p>
            )}
            {provider === "microsoft" && (
              <p className="mt-1">
                {say(
                  "If Microsoft asked for admin approval, a work or school has to allow it first. A personal account doesn’t need that.",
                )}
              </p>
            )}
          </Callout>
        )
      )}
      {provider === "google" && (
        <p className="text-sm text-ink3">
          {say(
            "An account with Advanced Protection needs a project it owns: link that one in Settings → Connectors.",
          )}
        </p>
      )}
    </div>
  );
}

/** The guide once its account is linked: what happens now, and what of the same provider is quick to add. */
function Linked({
  service,
  had,
  signIns,
  again,
  onOpen,
}: {
  service: Service;
  had: string[];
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
  const emails = addedSince(had, state.linked[service]).map((a) => a.name);
  const reading =
    service === "google-contacts"
      ? contactStatuses.find((s) => s.provider === "google" && emails.includes(s.account))?.error
      : service === "google-mail"
        ? mailboxes.find(
            (m) => m.provider === "gmail" && emails.includes(m.address) && m.live.error,
          )?.live.error
        : undefined;
  const failed = error?.from === service ? error.message : null;
  const off = apiPage(service, failed ?? reading);
  // An Apple account is typed, so another one begins on the list.
  const another = provider !== "apple" && takesAnother(service, state);

  // The page the steps were on has gone, and the button with it.
  const said = useRef<HTMLDivElement>(null);
  useEffect(() => said.current?.focus(), []);

  return (
    <div className="space-y-5">
      <div ref={said} tabIndex={-1} role="status">
        <p className="break-words text-sm text-ink">
          {sayCount(emails.length, "✓ {join} is linked.", "✓ {join} are linked.", {
            join: sayCommas(emails),
          })}
        </p>
        <p className="mt-1 text-sm text-ink3">
          {say("{x} The rest of its choices are in Settings → Connectors.", {
            x: whole
              ? again
                ? say("PM is reading it now, and your files at its next check, within 15 minutes.")
                : say("PM is reading it now, and your files when you finish setup.")
              : files
                ? again
                  ? say("PM starts reading it at its next check, within 15 minutes.")
                  : say("PM starts reading it when you finish setup.")
                : service.endsWith("-contacts")
                  ? say("PM is reading your contacts now. You can go on.")
                  : service.endsWith("-mail")
                    ? say("PM is copying your mail now, the newest first. You can go on.")
                    : say("PM is reading your events now. You can go on."),
          })}
        </p>
      </div>
      {came && (
        <div className="space-y-2 text-sm text-ink2">
          {outcomeWords(company, came).on && (
            <p>{say("Everything is on for {on}.", { on: outcomeWords(company, came).on })}</p>
          )}
          {outcomeWords(company, came).rest.map(({ service: part, text }) => {
            const page =
              provider === "google"
                ? googleApiPage(part, came.services.find((s) => s.service === part)?.says)
                : null;
            return page ? (
              <ApiOff
                key={part}
                page={page}
                after={say("link {part} below", { part: SERVICE_NAMES[company][part] })}
              />
            ) : (
              <p key={part}>{text}</p>
            );
          })}
        </div>
      )}
      {another && (
        <Button disabled={busy !== null} onClick={() => void signIns.link(service)}>
          {busy === service
            ? say("Waiting for {company}…", { company })
            : whole
              ? say("Link another {company} account", { company })
              : say("Link another account's {name}", { name })}
        </Button>
      )}
      {off ? (
        <ApiOff
          page={off}
          after={
            failed
              ? say("try again")
              : service === "google-mail"
                ? say("press Refresh in the Mail tab")
                : say("press Sync now in Settings → Connectors")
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
            title={
              service === "onedrive"
                ? sayCount(
                    emails.length,
                    "Choose what PM reads (all of your OneDrive unless you do)",
                    "Choose what PM reads of {email} (all of your OneDrive unless you do)",
                    { email },
                  )
                : sayCount(
                    emails.length,
                    "Choose what PM reads (all of your My Drive unless you do)",
                    "Choose what PM reads of {email} (all of your My Drive unless you do)",
                    { email },
                  )
            }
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
          <h2 className="pm-h2">
            {provider === "apple"
              ? say("Also from iCloud")
              : say("Also from {provider}", { provider: COMPANY[provider] })}
          </h2>
          <ul className="mt-2 divide-y divide-rule border-y border-rule">
            {more.map((s) => (
              <li key={s} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0 text-sm">
                  <span className="block text-ink">{SERVICES[s].name}</span>
                  <span className="block text-ink3">{effortLine(s, state)}</span>
                </span>
                <Button
                  size="sm"
                  aria-label={say("Link {name}", { name: SERVICES[s].name })}
                  onClick={() => onOpen(s)}
                >
                  {say("Link")}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
