// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createContext, useContext } from "react";

/** One section's plain-language explanation, shown by the HelpOverlay (Step 4b). */
export interface HelpEntry {
  title: string;
  body: string;
}

/**
 * The help registry: every `data-help="<id>"` in the UI maps to an entry here.
 * Keep these short and jargon-free — the point is to let the user learn what each
 * part of PM does just by hovering it with help mode on.
 */
export const HELP: Record<string, HelpEntry> = {
  // Sidebar / navigation
  "nav-focus": {
    title: "Focus",
    body: "Your home screen: every active project on one page, each with a single status that answers 'should I look at this now?' — Due soon, Quick win, Take a look, Blocked, or On track. Click a project to narrow everything to just it. Right-click any tab in this list to pin it to the top or hide it, or hold one for a second and drag it to a new place.",
  },
  "nav-chat": {
    title: "Chats",
    body: "Ask questions in plain language. PM answers using your own documents and shows which files it drew from, so you can trust and trace every answer. The tab lists your projects alongside your global chats: open a project to work inside it with its own files and its own history, or start a global chat to search everything at once.",
  },
  "nav-calendar": {
    title: "Calendar",
    body: "One place to see everything from the calendars you've connected (Google, Outlook, iCloud and iCal subscriptions), laid over each other. PM keeps every event they've ever had: the first sync downloads each calendar's whole history, events that ended over a year ago are stored compressed, and months more than a year ahead load as you scroll to them. Switch between Day, Week, Month, Year and Agenda (your tasks on the Runway board, or a dated list of events), jump to today, and choose which calendars show. On a Google account with editing turned on you can do most of what Google Calendar does from here: create events, change, move and delete the ones you can edit, and answer invitations, and every change goes straight to Google. PM also reads these events to answer schedule questions in chat and to flag a project 'Due soon' when an event that doesn't repeat is linked to it or names it.",
  },
  "nav-people": {
    title: "People",
    body: "Your own address book, kept on this computer and encrypted with the rest of your PM. Everyone you know lives here with their details, labels and a star. Search by name, nickname, email, company or phone number, and press Ctrl K anywhere to jump straight to someone. People you delete wait in Trash for 30 days. Right-click this tab in the sidebar to pin it to the top or hide it.",
  },
  "people-list": {
    title: "The People list",
    body: "Pick a filter on the left: everyone, starred people, a label (with the labels under it), people with no label, or Trash. Once someone has a relation to you, the same list offers Family, Friends and each relation in use, with how many people have it; searching for one, such as mum, finds them. Sort by first name, last name or who you met most recently, and tick Starred first to keep starred people at the top of the list (not while you search); both choices are remembered on this computer. Tick the box beside someone to select them, and Shift-click a second box to tick everyone between. The box at the top of the list ticks everyone it shows, or clears them all. Once anyone is ticked, a bar offers Star, Label, Relation, Export and Move to Trash for all of them, and Merge when exactly two are ticked. Birthdays in the next 30 days show at the top of the full list. Right-click a person (or press the Menu key) for the same actions.",
  },
  "people-me": {
    title: "This is me",
    body: "Tell PM which person in the list is you: choose yourself from the line above the list, or use This is me in a person's ⋯ or right-click menu. You are then marked You and kept first in the list, your email addresses count as you when PM asks who you met, and you are left out of birthday reminders and time differences. Your own record leaves out Where you met and when you last met, and says Where you are now. You still appear in search, labels, export and sync. Google and Apple aren't told. This isn't me undoes it, and Don't ask again hides the line.",
  },
  "people-record": {
    title: "A person's record",
    body: "Everything PM holds about this person, in sections you can fold: contact details, work and school, dates, where you met, where they are now, relations, custom fields, notes, projects and sources. A section with nothing in it stays hidden; Add details offers them and opens the editor there. Under their name: when you last met, and the time where they are. Web links open in your browser; anything else has a Copy button. An address, and where they are now, also has Show on map while a map mod that can open there, and may show your people, is running. Star and labels change right away. Sources shows where their details came from (a file, a Google account or an Apple one) and, for each synced account, an In Google Contacts or In iCloud Contacts switch: off stops PM sending and receiving for them, and on needs an account PM is sending for. When an account is linked, anything not kept in every place says where it is, like In PM and Google, not iCloud; a line near Sources covers the rest.",
  },
  "people-time": {
    title: "Their time",
    body: "How far their clock is from this computer's, worked out on this computer with nothing looked up online. PM reads a current “Where they are now” entry first, else the address labelled home, else the first one. A pin at a town or closer settles it; otherwise the country, then a US, Canadian or Australian state, then a town that names a time zone. A place PM can't settle on one clock gets no time: a country in the address (for a big country, the state or region too) or where they are now helps. The list shows a difference only when there is one.",
  },
  "people-editor": {
    title: "Adding and editing a person",
    body: "Fill in what you know: names, emails, phone numbers, addresses, links and socials, work and school, a birthday, where you met, and your own fields. Each value has a label: pick a suggestion, or choose Other label and write your own. Use the arrows to put values in order: the first of each kind is their main one. They also move a whole group, like phones before emails, or a section by its heading, for this person only. Dates are three boxes, day, month and year, and a birthday's year is optional. For 29 February PM asks whether to mark it on 28 February or 1 March in other years, and uses 28 February until you say. When PM is sending changes to a Google or Apple account, a new person can be added to it with the In Google Contacts or In iCloud Contacts box: ticked the first time, then as you last left it. Nothing is saved until you press Save. If this person changed elsewhere while you were editing, PM keeps what you typed, says so, and lets you load their latest details instead.",
  },
  "people-relation": {
    title: "Relation to you",
    body: "What someone is to you: Mum, Friend, Colleague or your own word, as many as fit. It shows under their name, the People list filters by it, and searching for one finds them. It is kept in PM only: Google and Apple aren't told, and an exported file leaves it out. Their relations is something else: who they are related to, by name.",
  },
  "people-social": {
    title: "Social profiles",
    body: "Instagram, LinkedIn, Facebook and WhatsApp take a username, with or without the @, or a profile link you paste. PM shows the username and opens the profile. For a company on LinkedIn, write company/ before its name. WhatsApp takes a phone number too: type it, or press Use beside a number they already have. WhatsApp is still bringing usernames in, so a username's link may not work for everyone yet. Anything PM can't read as a username or that network's own link stays as the text you typed, and is not made into a link. Every one is optional. They travel to Google and Apple contacts and into vCard files as profile links under the network's name.",
  },
  "people-phone": {
    title: "A phone number's country",
    body: "The button beside a phone number shows its country, like GB +44. A new number starts with the country of your time zone, and the button opens a list of countries by name with their calling codes, because several countries share +1 and +7. The number lays itself out as you type, and when you save, it is kept in its international form, so 020 7946 0000 becomes +44 20 7946 0000. Start a number with a plus and the country follows it. Short numbers like 999, codes like *123 and anything PM can't read are saved exactly as typed, an extension such as ext. 12 is kept, and PM never refuses a number. A number saved earlier stays as it is until you change it or pick a country for it. Search finds a saved number typed either way.",
  },
  "people-address": {
    title: "An address",
    body: "Type the address as you would write it. PM looks nothing up online. Flat, floor or unit is its own box. On an address PM only has as plain text, a flat is just a line in that text, so it does not come back into the box when you reopen the address. Some addresses saved earlier have a pin on the map, shown as how exact it is, such as Pinned to the building. Edit the address text yourself and the pin goes, because it was for the old words. A pin stays in PM and is never sent to Google or Apple.",
  },
  "people-labels": {
    title: "Labels",
    body: "Labels group people any way you like, and a person can carry several. Add one under the filter list, then put it on people from their record, the selection bar or the right-click menu. A label can sit under another: drag it there (onto All takes it out), or use its three dots, which also rename and delete it. Clicking a label shows everyone in it and in those under it. Adding someone to a label under Friends adds them to Friends too, unless you turn that off in Friends' three dots; taking them out leaves them in Friends. Deleting a label never deletes anyone, the labels under it move up, and Undo at the bottom of the window puts it back. Where you keep lists in sync with an account PM sends to, its iCloud list or Google label is renamed or deleted too, by its whole path, like Friends/Hiking, and PM says so first. If PM has deleted one there by the time you undo, it makes a new one with only the people it syncs there.",
  },
  "people-duplicates": {
    title: "Possible duplicates",
    body: "PM looks for people you may have twice: the same email address, the same phone number, the same name, or names that are alike, like Sam and Samuel. The button shows how many pairs it found and only appears when there are some, or when PM couldn't compare everyone or you have hidden pairs. Each pair is shown side by side with the reason. Merge asks you to choose where the two differ, Not the same person hides the pair for good (Show them again brings hidden pairs back), and Decide later leaves it for now. Pairs that differ in nothing can be merged in one go. PM never merges on its own, and a group of 200 or more people with one key is skipped and said so rather than called clean.",
  },
  "people-merge": {
    title: "Merging two people",
    body: "A merge puts everything from both records on one: details, labels, timeline, project links and where each came from, with the same detail kept once. Where the two differ, in the name, birthday, where and when you met, or the notes, you choose which to keep, and the one you don't choose is dropped (for notes you can also keep both). Right after, a note at the bottom has an Undo for 30 seconds, and Ctrl+Z (Cmd+Z on a Mac) presses it. It stops working if you change that person in the meantime, and then PM says so. Select exactly two people and press Merge, or right-click one and choose Merge with.",
  },
  "people-import": {
    title: "Importing people",
    body: "Import… offers a vCard file, Google Contacts or Apple Contacts. The last two open Settings to link an account, or to change one already linked. From a vCard file… reads a .vcf file, the kind phones, iCloud, Google Contacts and most address books export. PM opens the file picker and shows what the file holds before anything is saved: how many people, how many you already have or look like people you have, and anything it skipped, like cards with no name, email or phone, and photos. People you already have keep what PM holds; only what is missing is filled in, and anyone from Trash comes back. You can put one label on everyone imported, and Review possible duplicates opens the merge review after. Files over 128 MB are refused, usually because of photos. When PM sends changes to a Google or Apple account, the preview also offers to add the new people to it; anyone who looks like someone you have is left out and listed for review, so it never gets a second copy.",
  },
  "people-export": {
    title: "Exporting people",
    body: "Export writes people to a vCard file (.vcf) you can open in any address book or phone. Use it from the header for everyone, from a label for the people in it and in the labels under it, or from the selection bar for the people you ticked. PM asks where to save the file; it never writes anywhere else. Tick Include the timeline to also get a spreadsheet file, people-timeline.csv, with one row for each person and each time you met. People in Trash are left out, and so is what each person is to you. A file exported from PM and imported again adds nobody twice. Copy as table, in the same menu, writes no file: it puts the people you ticked, or else the ones the list shows, on your clipboard as a table to paste into a spreadsheet, a document or a Pinboard note.",
  },
  "people-timeline": {
    title: "A person's timeline",
    body: "The Timeline section keeps what happened with this person, newest first: a meeting, a call, a message or a note, each with its day and an optional note. At the top it says when you last met, or that you haven't yet. Press + Log, or Log a meeting in the record or its right-click menu, to add one: pick what happened, type the day (today to begin with) and add a note. Edit changes an entry, and Delete asks first, then takes it off everyone it names. A meeting PM asked you about shows the event it came from. Show earlier entries reads further back. Someone in Trash has a timeline you can read but not change.",
  },
  "people-meet": {
    title: "Who did you meet?",
    body: "After a meeting with guests, PM asks who you met so it can remember for you. The question is the Who did you meet? panel on the Focus tab, and it opens on the meeting's own details in the Calendar; the People tab lists the waiting ones too, with a count beside People in the sidebar. Guests who accepted the invite start ticked, so Save is one press. A guest who said maybe, never answered or declined is shown with that and starts unticked; if nobody accepted, everyone already in People is ticked except anyone who declined. Guests PM doesn't know sit under Not in People yet, and ticking one adds them. Someone else picks anyone from People, and a note is optional. Skip stops PM asking about that meeting, Don't ask about this series silences a repeating one, and Skip all skips every card shown (on the Focus tab, while some meetings are folded away it reads Skip these and leaves the folded ones waiting). Not now hides the panel until tomorrow or until another meeting is waiting. Log who you met, in any past event's details or right-click menu, opens the same card.",
  },
  "people-trash": {
    title: "People in Trash",
    body: "Moving someone to Trash keeps everything about them for 30 days, then PM deletes them for good. Right after you move someone, a note at the bottom of the window has an Undo, and Ctrl+Z (Cmd+Z on a Mac) presses it when you aren't typing in a box. In the Trash filter, Restore brings people back with their labels and details. Delete now removes them for good after asking, and that can't be undone. If someone is linked to Google or iCloud Contacts on an account PM sends changes to, moving them to Trash asks first, with a box for each account to also delete their contact there. It starts unticked, so Google or iCloud keeps its copy. Ticked, PM deletes it at its next send, and Undo before then cancels that.",
  },
  "people-changes": {
    title: "Changes to check",
    body: "Things Google Contacts or iCloud Contacts left for you to decide, each saying which account it is from. When PM and the account changed the same detail differently, you choose Keep PM's, use the account's (Use Google's or Use iCloud's) or, for a whole item like a phone number, Keep both. When a contact was deleted there, you choose Keep in PM only, Move to Trash or Add back. A contact or iCloud list that changed before PM could delete it is asked about: delete it anyway, or keep it. A label deleted there can be deleted in PM or kept only there, and a rename onto another label's name can keep PM's name or merge the two. Where PM can't write your change without losing something, it says so and keeps it in PM. Nothing is decided for you, however old, and the count beside People includes these. Answers reach an account only while PM is sending for it.",
  },
  "settings-contacts": {
    title: "Google Contacts",
    body: "Link a Google account to bring its contacts into People. Copy once copies them now and lets go of the sign-in; Keep in sync checks Google every 15 minutes while PM is open, and when you open People or return to the window. With Sync paused, PM reads and sends nothing, but keeps the sign-in, links and waiting changes; turning it on carries on from there, asking first if changes wait to be sent. Lists (Google calls them labels) can be kept in step with your PM labels, copied once, or left alone. Remove… never removes anyone from PM: keep each person linked in case you sync again, or forget the links too, and the next link brings everyone in as new people. Photos and a few rare fields stay in Google. If Google signs PM out, the account shows Reconnect and your people are safe. Google's People API must be turned on in your Cloud project.",
  },
  "settings-apple-contacts": {
    title: "Apple (iCloud) accounts",
    body: "Link an Apple account to show its iCloud calendars (read-only) and bring its contacts into People. For contacts: Copy once copies them and deletes PM's copy of the password, unless your iCloud calendars use it; Keep in sync checks iCloud every 15 minutes while PM is open, and when you open People or return. With Sync paused, PM reads and sends nothing, and keeps the password and links. Your calendars are only read. Your contact changes go to iCloud only while Send my PM changes to iCloud is on for the account. Your iPhone's lists can arrive as labels (kept in step, copied once, or left alone). Remove… keeps each person linked to their iCloud contact, or forgets the links so the next link brings everyone in as new people. Unlink removes the account and PM's copy of the password. PM can't cancel a password, so delete it at account.apple.com. If the account shows Reconnect, make a new app-specific password.",
  },
  "settings-apple-calendar": {
    title: "Apple (iCloud) Calendar",
    body: "Shows this Apple account's iCloud calendars in PM, read-only (CalDAV): PM never changes your iCloud calendars. Tick the calendars you want, mark one Quiet to keep it out of reminders, the briefing, chat and connected apps, or type it work or personal. Changes made in iCloud show within about 2 minutes while PM is on screen. Reminders lists aren't calendars, so they aren't listed. Remove calendars takes them and their events out of PM; nothing changes in iCloud. It uses the same app-specific password as Contacts, so turning it on asks for no second one.",
  },
  "settings-apple-link": {
    title: "Linking an Apple account",
    body: "Apple doesn't let other apps sign in the usual way, so PM asks for an app-specific password: one you make for PM at account.apple.com, under Sign-In and Security, App-Specific Passwords, and can delete at any time. One password opens both Calendar and Contacts. PM asks Apple before saving anything, keeps the password only in this computer's keychain, sends it only to Apple's iCloud servers and never shows it again. Apple's passwords can't be limited, so it could read and change your iCloud mail, calendars and contacts; PM only reads your calendars, and changes your contacts only after you turn on sending.",
  },
  "settings-apple-writing": {
    title: "Send my PM changes to iCloud",
    body: "Off until you turn it on, for Keep in sync accounts only. It is PM's own switch: Apple is asked nothing, because an app-specific password could change your contacts all along. PM says which of your waiting changes will go out, and how many new lists it will make. PM sends what you change in PM, such as names, phone numbers, emails, birthdays and notes, but never relation to you, where you met, where they are now, map pins, your timeline or projects. What iCloud has no box for, such as stars and custom fields, stays in PM. It deletes an iCloud contact only when you tick the box that says so, and an iCloud list only when you delete that label or merge it with another. A contact that changed before PM could delete it is asked about. Labels go only under Keep lists in sync. Turned off, sending is Paused while reading carries on; pausing Sync stops both, and this keeps its setting.",
  },
  "settings-contacts-writing": {
    title: "Send my PM changes to Google",
    body: "Off until you turn it on, for Keep in sync accounts only. Turning it on asks Google for permission to see, edit, download and permanently delete your contacts, and says which of your waiting changes will go out. PM sends what you change in PM, such as names, phone numbers, emails, birthdays, labels and notes, but never relation to you, where you met, where they are now, map pins, your timeline or projects. It deletes a Google contact only when you tick the box that says so, and a Google label only when you delete that label or merge it with another. Paused stops sending without asking Google again, while reading carries on; pausing Sync stops both, and this keeps its setting. Labels go only under Keep lists in sync. Needs Google's permission again means Google no longer lets PM change contacts.",
  },
  "nav-documents": {
    title: "Documents",
    body: "Your ingested files. Drag files or a folder in and PM converts them to Markdown, splits them into chunks, and indexes them so they become searchable.",
  },
  "nav-review": {
    title: "Review",
    body: "The sorting queue. For each new document PM proposes a project, tags, and an importance level — you approve or correct them. Your corrections teach PM how you organise (see Learning You in Settings).",
  },
  "nav-teach": {
    title: "Teach",
    body: "Where you teach PM how your projects are named. Merge a name variant into the real project so it stops reappearing, rename a project everywhere at once, or add a name you know means the same thing — the same thing correcting a project in Review does, just directly. On for the Standard and Power presets; right-click it in the sidebar to hide it (Review goes with it) or pin it to the top.",
  },
  "nav-dev": {
    title: "Dev",
    body: "Developer mode's inspection tab: read-only views of PM's internal state — raw tables, row counts, the corrections log, and system & build info. For debugging and watching how PM works; nothing here changes your data. Turn it on or off under Settings → Developer.",
  },
  "nav-mods": {
    title: "Mods",
    body: "Mods are small add-ons made by other people. This is where you see which ones are installed, turn one off and on again, remove one, or add another. A mod that has a screen of its own gets its own tab in this list. The Mods tab is always here and can't be hidden.",
  },
  "nav-mod-tab": {
    title: "A mod's tab",
    body: "A tab an installed mod added, marked 'mod' because the mod chose its name. What's inside is the mod's own page, running in a sealed box: it can only use what you allowed it. On a computer where you haven't read the Mods notice yet (a vault you restored or joined brings its mods with it), the tab shows that notice first, and 'I understand' opens the mod. If the mod's maker wrote help for it, the About this mod button above the page shows it. Right-click the tab to pin it to the top or hide it. A hidden mod tab is still reachable with Ctrl K and from the Mods tab.",
  },
  "mod-about": {
    title: "About this mod",
    body: "What the mod's maker wrote to explain it. PM shows their words as simple text, with no links, and can't vouch for them. The mod keeps running behind this panel: Close takes you back to it exactly as it was.",
  },
  "mods-view": {
    title: "Mods",
    body: "Mods are small add-ons made by people, not part of PM itself. PM checks that a mod is the one its maker published and keeps it in a sealed box, but it can't check that a mod is good. The sections here show what's installed, what's on offer, and how to install a file.",
  },
  "mod-tab-status": {
    title: "A mod that isn't running",
    body: "This mod's tab can't show the mod right now. PM says why in plain words and, where there's something you can do about it, offers it here. Whatever the mod saved stays put while it's off. The Mods tab has the full picture and can remove the mod.",
  },
  "mod-first-open": {
    title: "Turning on a mod for the first time",
    body: "PM installed this mod for you, so it asks before the mod runs. The screen says what mods are, lists what this one wants to do, and lets you say yes or no to each thing it asks to do. Nothing of the mod runs until you press Turn on. Pressing it also counts as accepting the Mods notice on this computer.",
  },
  "mod-dev-mode-off": {
    title: "Developer mode is off",
    body: "PM paused this mod because it is one you loaded yourself (a test mod, or a file nobody has signed), and those only run while developer mode is on for this computer. Nothing it saved is lost. Open Settings, then Developer, switch developer mode on, and you can use it again.",
  },
  "mod-first-open-notice": {
    title: "The Mods notice",
    body: "What mods are, what PM checks and what it can't. It is shown in full every time you turn on a mod, and from the second time it has a box, 'Don't show this again', that you can tick if you would rather have it folded away.",
  },
  "mod-first-open-hide": {
    title: "Don't show this again",
    body: "Ticking it, and then pressing Turn on, folds the Mods notice to one line the next time a mod asks to be turned on, here on this computer and in this vault. It is not there the first time you see the notice, so you read it at least twice before you can fold it. It changes nothing else: what a mod asks to do is always listed, and nothing runs until you press Turn on. If you don't press Turn on, nothing changes.",
  },
  "mod-first-open-about": {
    title: "The Mods notice, folded",
    body: "You chose not to see the whole Mods notice again, so it is one line here. Press it to read the whole notice. What this mod asks to do, and the Turn on button, are never folded.",
  },
  "mods-disclaimer": {
    title: "Before you use mods",
    body: "A short notice you read once on this computer in this vault. Mods are made by people, PM checks what it can (the signature, the safety list, the sealed box) and can't check whether a mod is any good. 'I understand' saves that you've read it; a new computer, or a vault you join, asks again. Until you have, a mod's own tab shows this notice before the mod, and no mod runs on this computer.",
  },
  "mods-safety": {
    title: "The safety list",
    body: "PM keeps a list of known problems with mods and can pause or remove a mod on it. A paused mod keeps its data and turns back on by itself when the fix arrives; a removed one is switched off and its files go, and what it saved and made waits for you to uninstall it. These notices show at the top of the app on every tab, and inside Settings, so you see a pause or a removal wherever you are. They also say when PM hasn't been able to check the list for over 30 days, or when its record of the list on this computer is damaged: 'Reset the safety list' clears that record and downloads the list again.",
  },
  "mods-reset-safety": {
    title: "Reset the safety list",
    body: "Clears PM's note on this computer of the newest safety list it has seen and of any maker keys that list has switched off, then downloads the list again. Until that finishes PM can't tell an old list from a new one, which is why it asks first. Your mods and their data are not touched.",
  },
  "mods-installed": {
    title: "Installed mods",
    body: "Every mod on this computer, with whether it's on, paused or waiting for you, and who made it. Open Details to see what it may do, allow or turn off each thing one at a time, or uninstall it.",
  },
  "mods-installed-row": {
    title: "An installed mod",
    body: "The badge says who vouches for it: first party (the Atlas team), reviewed by Atlas, or third party (nobody has checked it). 'Test' marks a mod loaded from a developer's folder, which goes away when PM restarts. The sentence beside it says why it isn't running if it isn't, with the one button that fixes it. Pause stops it and keeps what it saved. Everything the mod says about itself, its name, description and reasons, is the mod's own words.",
  },
  "mods-permissions": {
    title: "What a mod can do",
    body: "Each line is one thing the mod asked for, in PM's words, with the maker's reason beside it. 'Allow' and 'Turn off' change it for this mod only, and take effect at once. A mod nobody has checked can be allowed to read your data or to use the internet, never both. For something sensitive PM asks you the first time the mod uses it; 'Allow now' answers that question ahead of time.",
  },
  "mods-ai-limit": {
    title: "A mod's monthly AI limit",
    body: "The most a mod's requests to a paid AI model may cost in a calendar month. The count is PM's own ledger for the limit: this month's finished requests plus any still running (or left by a crash, which count until the month ends), so it can differ a little from the Usage and cost log in Settings. Raising the limit works for the mod's next request; lowering it below what is used stops its paid requests until the month rolls over or you raise it. Leave the field empty to take the limit away: PM then asks for one again before the mod next uses a paid model. A model on your own computer is free and never counts. If you have answered whether this mod may use your own OpenAI, Google Gemini or Anthropic key, your answer is shown under the limit: Stop turns a yes into a no, and Ask me again has PM ask the next time only your key could answer. That answer is kept for this computer only.",
  },
  "mods-secret-fields": {
    title: "A mod's keys",
    body: "Some mods need a key (a password or token) for a service they talk to. You type it here, in PM's own field, never in the mod. The field says the one site PM will send it to and the one header it goes in, both taken from the mod's own list as installed, and PM adds it to the mod's request itself: the mod never sees it, and PM never shows it again once it is saved. 'Replace key' saves a new one over it; 'Remove key' deletes it. The field empties the moment you save, whether or not the save worked. If a mod update changes the site or the header, the old key is deleted and you type it again. Keys are kept in PM's encrypted store on this computer and are left out of backups.",
  },
  "mods-key-ask": {
    title: "A mod asks for a key",
    body: "A mod needs a key to use a service and asked PM for it. This window is PM's own, so the mod can't draw it, press anything in it or read what you type. It names the mod and says the one site the key will be sent to. Type or paste the key and press Save; Done closes the window, and you can close it without typing anything. The mod is only told whether PM already held a key when it asked, never the key.",
  },
  "mods-notice": {
    title: "A notice from a mod",
    body: "A mod can leave a short line at the top of PM, for when you have left its tab. The strip names the mod and says who vouches for it; the words under that are the mod's own, shown as plain text, and nothing in them is a link or a button. 'Dismiss' removes it. A mod may leave at most a few at a time, and five a day. Notices are not saved: they go when you dismiss them, when the mod is removed, or when PM restarts or locks.",
  },
  "mods-permission-prompt": {
    title: "A mod asks to do something",
    body: "A mod just tried to do something it said it would need, and you haven't answered yet. PM asks here, in its own window, so the mod can't draw or press anything in it. Allow and No switch on half a second after the window appears (and again if what the window shows changes), so a click meant for the mod can't answer for you. Allow remembers your yes and lets the mod carry on; No remembers your no and tells the mod it isn't allowed. Not now leaves it unanswered: the mod is told it needs permission and PM won't ask again until the mod is next opened. When the question is about an AI model, No waits until PM knows which model it would be. The window names the Background models the mod may use and, if that can cost money and the mod has no monthly limit yet, asks for one that is saved with your yes. If the model is on your own key, the window names the company and what it keeps, and asks once for each mod and company. If the mod was already allowed to use AI, No only keeps it off that key. You can change either answer any time in the Mods tab.",
  },
  "mods-consent": {
    title: "Approve an install or an update",
    body: "Lists everything the mod asks for, in PM's words with the maker's reason beside each, and nothing is installed until you press the button. For an update, what's new is marked and the old version keeps running meanwhile. A mod from Atlas says who made it; one Atlas has looked over says 'reviewed by Atlas' and at which version of its code. Untick anything you don't want it to have. This screen lasts ten minutes.",
  },
  "mods-consent-unsigned": {
    title: "A mod nobody has checked",
    body: "This mod comes from a file or folder nobody has signed or reviewed. Its name, maker and repository are only what the file says about itself. Each thing it asks for starts at no, and you allow only what you want. A mod like this may read your data or use the internet, never both, counting your other unchecked mods too (the screen says so whatever this file asks for, because another mod may already hold one side). To install it you type its id exactly, so it can't happen by accident.",
  },
  "mods-consent-expired": {
    title: "A screen that ran out of time",
    body: "An install screen works once and only for ten minutes: locking PM or switching vaults ends it sooner, and so does a try that fails (the screen then says what went wrong). Nothing was installed. 'Start again' reads the file or downloads the mod again and shows a fresh screen.",
  },
  "mods-available": {
    title: "Available mods",
    body: "Mods published through Atlas, from the catalogue PM keeps. Each one says who made it and everything it asks to do before you install anything. 'Install' downloads it, checks it is the one the catalogue lists, and then shows the screen where you say yes or no to each thing it asks. If PM's safety list is out of date, the catalogue is shown but nothing installs from it until the list is refreshed.",
  },
  "mods-from-file": {
    title: "Install from a file",
    body: "The one place to install a mod from a .pmmod file. A file signed by Atlas is checked and then shown on the same screen as a catalogue mod. A file nobody has signed can't be checked by anyone, so PM takes it only when developer mode is on (Settings, then Developer), and then makes you type its id to confirm.",
  },
  "mods-uninstall": {
    title: "Uninstall a mod",
    body: "Shows what goes (what the mod saved, its files, its tab) and what stays (the tasks, milestones and notes it made, which are yours). 'Also delete what it made' is off unless you turn it on, and can't be undone. What the mod saved is removed either way and can't be brought back. If it draws the map and no other mod does, the parts of it PM fetched, the areas and the lists you downloaded go too and streaming stops, for every vault on this computer, unless you untick it.",
  },
  "conversations-list": {
    title: "Projects & Global chats",
    body: "Two foldable lists. 'Projects' is every project PM knows about, with how many chats each one holds — click through to open that project, where its files sit beside a chat that searches only it. 'Global chats' is your chats that belong to no project, which search everything; click one to reopen it, or '+ New' to start another. Moving a chat into a project with the 📁 button takes it out of this list and into that project's own history. Right-click a chat (Shift+F10) to open, rename, move or delete it, or a project to open or archive it.",
  },
  "sidebar-models": {
    title: "Models in use",
    body: "The models PM is currently using — 'Chat' for your conversations and 'Background' for the work PM does on its own (sorting and learning). Each row names whatever will actually answer: if you have pointed that role at a model on your own machine, that is the name you see, and the cloud model behind it becomes the fallback. A row that says 'pick a model' is set to use a model on your own machine and has none right now (Local AI is off, or its model was cleared when you switched it off), so nothing answers it until you pick one. A '+N' badge means N more models behind it in that role's list can answer if the first one can't. 'Local' (or 'Ollama') below them is your own model server's connection. Click to change any of it in Settings. On battery, a row can say 'on battery': PM has moved that role to your cloud model under your On battery setting, and the row names the cloud model answering. 'kept local' means you asked PM to stay on this machine anyway. 'Ollama's cloud' means the model runs on Ollama's servers, not here. 'not moved' means you asked PM to leave it there on battery.",
  },
  "sidebar-search": {
    title: "Search",
    body: "Opens the command palette — a quick-jump to any project, file, past conversation, or calendar event. It does things too, such as 'add task buy milk'. You can also open it anytime with Ctrl+K (⌘K on a Mac).",
  },
  "sidebar-new-chat": {
    title: "New chat",
    body: "Starts a fresh chat that searches everything you've added, from any tab, even while a project is open. To chat about just one project, open it and use the + New over its conversations.",
  },
  "sidebar-new-project-chat": {
    title: "New chat in this project",
    body: "Starts a new conversation that only searches this project's files. The + New beside Chats starts a global one instead.",
  },
  "sidebar-chat-move": {
    title: "Move to a project",
    body: "Files this chat under a project, so from then on it searches only that project's files. Choose 'No project (global)' to make it a global chat again. Past messages stay as they are.",
  },
  "sidebar-chat-delete": {
    title: "Delete chat",
    body: "Permanently deletes this conversation and its messages, along with anything it added to search. PM asks first, and it can't be undone.",
  },
  "sidebar-whats-new": {
    title: "What's New",
    body: "A plain-English list of what changed in each version of PM, newest first. PM also opens it once after an update.",
  },
  "sidebar-settings": {
    title: "Settings",
    body: "Everything you can change: your connected accounts and folders, the AI models PM uses, how it looks, backups and security. A small dot on it means something in there is worth a look, such as a better-fitting local model or a Google account that needs reconnecting.",
  },
  "sidebar-resize": {
    title: "Resize the sidebar",
    body: "Drag this edge to make the sidebar wider or narrower. Drag it all the way to the edge of the window to hide it; a slim arrow tab stays behind to bring it back.",
  },
  "panel-reopen": {
    title: "Show the panel",
    body: "This panel is tucked away. Click to open it again at its narrowest width, then drag its edge to make it wider.",
  },

  // Teach (entity resolution)
  "teach-intro": {
    title: "Teach",
    body: "PM keeps one canonical name per project, and remembers the other names you've filed things under as aliases. Here you manage them directly — merge, rename, and add names — so the same project never shows up two ways again.",
  },
  "teach-tags": {
    title: "Tags",
    body: 'Your free-form labels, and the tools to fix them. Rename a tag and it changes on every document carrying it; remove one and it comes off all of them — in your vault too, so it sticks. PM points out labels that look like the same thing, tax and taxes, so you can fold them into one; a tag only helps if it groups things, and one that lands on a single file groups nothing. "Suggest tags" reads your whole library and proposes one set of labels for it: drop the ones you do not want, add the ones you know you need, and only then does PM re-label everything from your version. That costs model calls (roughly one per twelve documents), it never touches your projects or importance, and nothing is written until you see the before-and-after and accept it.',
  },
  "teach-entity": {
    title: "A project",
    body: "One project PM knows, with the doc count and every other name that resolves to it. Rename it (changes it on every document at once), merge it into another project, or add another name that means the same thing.",
  },
  "teach-suggestions": {
    title: "Look-alikes",
    body: "Projects whose names are identical once spacing, punctuation, and capitalisation are ignored — likely the same thing filed two ways. Merging folds one into the other so the duplicate stops appearing.",
  },
  "teach-preferences": {
    title: "Preferences",
    body: "Your typed preferences — how you like things filed, named, and answered. PM brings just the relevant ones into chat, sorting, and your briefing, instead of one long note. The “Suggested” ones were carried over from your old Learning You profile; keep, edit, or remove them.",
  },
  "teach-pref": {
    title: "A preference",
    body: "One rule, with where it applies — everywhere, one project, or a situation. Edit it, delete it, or “Keep” a suggested one to vouch for it.",
  },
  "teach-pref-nl": {
    title: "In your own words",
    body: "Type a preference as a plain sentence and PM fills in the fields for you. Check them before saving — nothing is stored until you do.",
  },
  "teach-pref-ends": {
    title: "Ends on",
    body: "For something that stops being true on a known day, like a week away or a membership. PM uses it up to and including that day, then stops. Leave it empty for no end.",
  },
  "teach-pref-ended": {
    title: "Ended preferences",
    body: "Their end date has passed, so PM no longer uses them. Nothing is deleted: edit one and give it a new date, or clear the date, to bring it back.",
  },
  "settings-sidebar-placement": {
    title: "Sidebar tabs",
    body: "Right-click a tab in the sidebar to arrange it, or select it with the keyboard and press Shift+F10 (or the Menu key). 'Pin to the top' moves it above the rest; 'Hide' takes it out of the sidebar, and Ctrl K (⌘K on a Mac) still finds it; 'Show' on any tab brings one back. To move a tab, hold it for a second, then drag it and let go; Escape puts it back. Once something is pinned, dropping a tab above the dashed line pins it there and dragging a pinned tab below the line unpins it; with nothing pinned a drag only reorders. 'Move up' and 'Move down' in the menu move it one step within its group. Review and Teach move together, and hiding them also hides the filing controls in Documents and a project's files; nothing is lost. On Minimal they start hidden, and 'Show' brings them back pinned. Focus always stays, and Dev comes and goes with Developer mode. It's remembered on this device; 'Reset sidebar placement' puts every tab back where it started, in the original order.",
  },
  "focus-panels": {
    title: "Panels",
    body: "Choose which parts of the Focus tab you want to see — today's briefing, today's tasks, who did you meet, the focus box, Upcoming, and the projects list. Switch one off and it disappears from the tab; switch it back on here whenever you want it. The count on the button is how many of the six are showing. One panel always has to stay visible, so the last one's tick can't be cleared and the tab can never end up empty. It's remembered on this device, and 'Reset Focus' in Settings brings them all back.",
  },
  "settings-briefing-sidebar": {
    title: "Today's briefing in the sidebar",
    body: "Pins today's briefing to the bottom of the left sidebar, so what needs doing today stays visible whichever tab you're on. It's the same briefing as the one on the Focus tab — same text, and refreshing either one updates both. Off by default. If you'd rather see it only here, turn the Focus tab's briefing card off from the Panels control on that tab.",
  },
  "settings-briefing-window": {
    title: "Floating briefing",
    body: "Whether today's briefing floats, and how far. 'Inside PM' is a small panel you can drag and resize that stays put as you move between tabs — it lives inside PM's own window, so it costs nothing extra to run, and it sits above PM's views but below dialogs so a pop-up is never hidden behind it. 'Always on top' is a separate little window that floats over your other applications too, so you can keep today in view while you work elsewhere; it costs a second window's worth of memory, which is why it isn't the default. 'Off' is the default and shows it only on the Focus tab.",
  },
  "settings-tray-icon": {
    title: "Tray / menu bar icon",
    body: "Puts a small PM icon in your system tray (Windows), menu bar (Mac) or panel (Linux). Click it — or right-click and choose 'Today's briefing' — to pop the briefing up without going to find PM's window. While this is on, closing PM's window leaves it running behind the icon instead of quitting, and 'Quit PM' moves to the icon's menu; switch it off and closing the window quits as it always has. On Linux a left click does nothing (the desktop never tells applications about it), so use the right-click menu — and the icon only appears if your desktop shows tray icons at all: KDE Plasma, XFCE, Cinnamon and MATE do, while GNOME needs its AppIndicator extension installed.",
  },
  "settings-open-anywhere": {
    title: "Open PM from anywhere",
    body: "A key that brings PM up while you are in another program. You choose the key, and what it opens: PM as you left it, one of its tabs, the Calendar or today's briefing in a window of its own, or a new document. It works while PM is running, behind its tray icon as well, and it never skips a lock: a locked PM comes up on its lock screen, and what you asked for opens if you unlock it within five minutes. With a dialog open in PM, a tab or a new document doesn't replace it: PM comes up as it is, so nothing you were typing is lost. On Linux your desktop asks for the key and keeps it, if PM is installed as a package (KDE Plasma does, and GNOME should from version 48); on KDE you can also choose whether you go to the desktop PM is on or PM comes to yours. On other Linux desktops, with the AppImage, and to start PM when it isn't running, use the command shown there in your system's own shortcut settings. A few desktops only light PM up in the task bar then, instead of bringing it forward. The choice belongs to this computer and is in no backup.",
  },
  "settings-focus": {
    title: "Focus",
    body: "What this section covers is where today's briefing shows up outside the Focus tab — pinned in the sidebar, floating inside PM, or in its own always-on-top window — plus the tray icon. The Focus tab's own controls (Split/Stacked, the Upcoming list-or-days toggle and its hours, and which panels the tab shows) live on that tab, in its header, beside the thing they change; there is nothing to mirror here. 'Reset Focus' still puts all of it back, the tab's controls included.",
  },
  "settings-calendar-open-on": {
    title: "Calendar opens where you left it",
    body: "By default the Calendar tab opens on today, whichever date you were looking at last time. Turn this on to have it reopen exactly where you left it instead. Either way, the Today button always brings you back — and in Week view it re-snaps to the ordinary Monday-to-Sunday week, which is how you undo a sideways swipe.",
  },
  "settings-calendar-swipe-days": {
    title: "A sideways swipe moves the calendar",
    body: "How far one sideways swipe on a trackpad (or a tilt of the mouse wheel) moves the Calendar's Week and Day views and the Focus tab's Upcoming days. One day is the default. Pick up to 7, or 'All the days on screen' to move a whole page at a time: a week in Week view, or as many days as the Day view or Upcoming is showing. However far it moves, a quick flick straight back undoes it. The ‹ › buttons don't change: on the Calendar tab they still move a whole page, and on the Focus tab one day.",
  },
  "settings-models-footer": {
    title: "Models in use",
    body: "Show or hide the small block at the bottom of the sidebar naming the models currently doing your chat and background work. It follows your preset by default — on for Standard and Power, off for Minimal — and this switch overrides that in either direction, so you can keep an eye on which model is answering even on a pared-back setup, or put it away on a busy one. It is a readout only: hiding it changes nothing about which model runs, and clicking it is still the quickest way into the model settings when it is shown.",
  },

  // Accessibility tab (each mirrors that section's own folded note, so help mode answers the same
  // question without the reader having to unfold it).
  "settings-a11y-text": {
    title: "Text size",
    body: "Scales all of PM's text AND its spacing together, the way your browser's zoom does — so lines stay comfortable rather than cramming more in. It's the same control as 'Text size' under Appearance; changing it in either place changes both. Very large sizes may reveal a few places that don't reflow perfectly yet.",
  },
  "settings-a11y-contrast": {
    title: "Text & edge contrast",
    body: "Sets how strongly PM's text and edges stand out from the background. 'AA' is the default and meets the recommended 4.5:1 for body text — enough that nothing in PM is a strain to read. 'High' goes further (AAA, 7:1) and firms up the faintest text and the borders, which is worth choosing in a bright room or on a dim screen. It changes contrast only: your theme's colours, spacing and layout stay exactly as they were.",
  },
  "settings-a11y-density": {
    title: "Density",
    body: "Sets how large PM's controls are, and with them how big a target you have to hit. 'Standard' is the default and meets the recommended 24px minimum. 'Comfortable' grows targets to 44px, which helps a lot if precise clicking is hard or you're on a touchscreen. It sizes controls only — text has its own setting above.",
  },
  "settings-a11y-motion": {
    title: "Animations",
    body: "'System' follows the reduce-motion setting your device already has, so PM matches everything else you use. 'Reduced' turns PM's animations and transitions off regardless — worth choosing if movement is distracting or causes discomfort. Nothing is hidden either way; things simply appear rather than slide.",
  },
  "settings-a11y-font": {
    title: "Legible font",
    body: "Switches PM's interface and heading text to Atkinson Hyperlegible, a typeface drawn specifically so easily-confused letters — l and I, O and 0 — stay distinct. Numbers and code keep their monospaced font, where alignment matters more.",
  },
  "settings-a11y-color": {
    title: "Colour-blind-safe palette",
    body: "Swaps the colours PM uses to TELL THINGS APART — the project status badges (Due soon, Blocked, Quick win…), Document Map nodes, and the per-calendar colours on the Calendar and Upcoming grids — for an Okabe–Ito set chosen to stay distinguishable under the common types of colour vision. It deliberately leaves your theme alone: System, Mode and Accent under Appearance are taste rather than meaning, so the look you picked stays, and only the colours that carry information change. If you switch this on and the app looks much the same, that's the point — look at a status badge or the Map to see it. Text labels and icons are unaffected either way, so nothing is ever carried by colour alone.",
  },
  "settings-a11y-keys": {
    title: "Single-key shortcuts",
    body: "Turns the Calendar's single-letter shortcuts on or off: t (today), c (new event), Shift+C (quick create), j or n (forward) and k or p (back). They're on by default. Turn them off if you use speech input, where an ordinary word can press a letter key, or if you sometimes press keys by accident; the tooltips on the Calendar then stop naming the letters. The arrow keys and every button keep working, and so do shortcuts that hold Ctrl or Cmd and the keys that only act inside a field you are typing in. It's set per device, and it applies to the pop-out Calendar too.",
  },

  // Command palette (Step 5b)
  "command-palette": {
    title: "Command palette",
    body: "Type to jump anywhere: a project opens its focus view, a file opens its project with the file highlighted, a conversation reopens it, an event opens the Calendar on its day with its details, and 'Go to' jumps to a section. Events are found by title or place, however old, with one entry per repeating event. It does things too: type 'add task', 'add event' or 'add person' and then a name, and Enter opens the form with it filled in (PM reads no date from it). 'New document', 'New chat' and 'What's new' work the same way, each only where its own button would. 'Back up…' opens Settings at Backup, where you press Back up now yourself. Use ↑↓ to move, Enter to open, Esc to close.",
  },

  // Documents view
  "documents-dropzone": {
    title: "Add documents",
    body: "Drop files or a folder here (or use the buttons). PM converts each to Markdown and saves it in your local vault — so once ingested, you can safely delete the original file.",
  },
  "documents-rebuild": {
    title: "Rebuild",
    body: "Rebuilds how PM searches your library. It re-reads every document, note and chat from your vault and re-splits them with the current settings, then re-reads your connected files (Google Drive, OneDrive, watched folders) from their source so each is indexed on its full contents — not just its saved summary. Each one is rebuilt in place, so search keeps working the whole time, and if PM is closed part-way through it picks up where it left off instead of starting over. Your documents, projects, tags and importance are never changed. Safe to run anytime; large connected sources make it take longer, and anything offline is left as it is and caught up on the next sync.",
  },
  "documents-view": {
    title: "All files, Folders or Projects",
    body: "How the list is laid out. All files is every document in one list. Folders sorts them by where each one came from: a folder for each Google account's Drive, Shared with you, shared drives, each OneDrive, each folder PM watches on this computer, the files you added, what you wrote in PM, your photos, pinboard notes and chats. Inside a connected account you find the same folders as in the account itself. Projects gives each project a folder; a document in several projects is in each of them. Click a folder to open it, and the path at the top to go back up. A folder's files have the same columns and sorting as All files. PM remembers the layout and the open folder on this computer. Right-click a file (Shift+F10 on its row) for Open, Open in the editor, Open source, Open project, Copy title and Delete…, which asks first.",
  },
  "documents-new": {
    title: "New document",
    body: "Opens a blank page to write on. Nothing is kept until you save it: Save asks for a title and a project, and from then on it's a document like any other, that search and chat can find. With a project's folder open in the Projects layout, that project is filled in for you. Ctrl K (⌘K on a Mac) has New document too, and starts it in the project you're in.",
  },
  "document-edit": {
    title: "Edit",
    body: "Opens the document's text to change it. Edit changes the document PM holds: for a file you added, that's PM's copy, and the file on your computer stays as it was. Edit a copy is there when PM shouldn't write over the text, because it came out of a PDF, a chat or a note: you can change anything, and save it as a new document. A file that lives in Google Drive, OneDrive or one of your folders is edited there, and PM picks up the change.",
  },
  "document-editor": {
    title: "The document",
    body: "Write here as you would in any document. Typing works as a shortcut too: # and a space starts a heading, - a list, [ ] a checkbox, > a quote. Tab moves a list item in, or goes to the next cell of a table; right-click a table for its rows and columns. Ctrl+Enter (⌘Enter on a Mac) ticks a checkbox. F10 goes to the buttons and Escape comes back. Hold Ctrl (⌘) and click a link to open it. Anything PM can't draw, such as a picture or a footnote, is shown as its own Markdown. What you don't touch is saved exactly as it was.",
  },
  "document-editor-format": {
    title: "Formatting",
    body: "Each button acts on the words you've selected, or on what you type next. Point at one for its name and shortcut. Table adds one with three rows and columns; in a table, the same button lists what you can do with its rows and columns. The left and right arrow keys move along the buttons, and Escape goes back to the text.",
  },
  "document-editor-markdown": {
    title: "Markdown",
    body: "Shows the document as plain text with its Markdown marks: # for a heading, ** round bold words. It's the same document either way, so you can change it here and switch back. A very long document, or one PM can't show with its formatting without changing it, is only shown like this.",
  },
  "document-editor-save": {
    title: "Save and Save as",
    body: "Save (Ctrl+S, ⌘S on a Mac) writes your changes over the document. Save as (Ctrl+Shift+S, ⌘⇧S) makes a new document and leaves the original alone; you go on with the new one. Choose its title and project there. Leave the project empty and it's Unsorted, which puts it in Review. PM doesn't save by itself: close the document or quit PM with something unsaved and it asks first. If the document changed since you opened it, PM won't write over it: Save as keeps your version, and Reload shows the newer one and drops yours.",
  },
  "documents-review-banner": {
    title: "Documents to review",
    body: "How many ingested documents are still waiting for you to confirm their project, tags, and importance. Click to jump to the Review queue.",
  },
  "documents-add": {
    title: "Add files or a folder",
    body: "Pick files, or a whole folder, to bring into PM — the same as dropping them on the drop box. PM converts each one to Markdown, splits it into searchable pieces and saves it in your vault, so once it's in you can safely delete the original.",
  },
  "documents-reset": {
    title: "Reset connected files",
    body: "Only here when you have files from connected accounts or watched folders. It removes PM's record of all of them, along with how you filed them, then fetches them again from scratch as new, unsorted files. The files themselves, and anything you added to your vault yourself, aren't touched. It asks first.",
  },
  "documents-columns": {
    title: "Choose columns",
    body: "Tick the columns you want in the table; Title always shows. Until you pick, PM follows your Depth setting, and 'Reset to depth' hands the choice back to it.",
  },
  "documents-col-title": {
    title: "Title",
    body: "The document's name. The grey line under it says where it sits at its source: the folders it's in for a connected file, or the path it was imported from for one you added yourself. Click a row to read the document.",
  },
  "documents-col-project": {
    title: "Project",
    body: "The project this document is filed under. '+2 more projects' means it's linked into others too. A small orange dot means you haven't confirmed its filing yet, which is what the Review tab is for.",
  },
  "documents-col-importance": {
    title: "Importance",
    body: "How much this document matters to you: high, medium, low or archive, or a dash if you haven't set one. It isn't about how new the file is. Change it with Edit on a row, or in Review.",
  },
  "documents-col-source": {
    title: "Source",
    body: "Where the file lives: your vault, a folder PM watches on this computer ('This device'), or a connected Google Drive or OneDrive account. A warning mark means the original has gone or can't be reached right now. Sort by this column to gather those at one end. This column is off until you tick it in Columns.",
  },
  "documents-col-chunks": {
    title: "Chunks",
    body: "How many searchable pieces PM split this document into; longer documents usually have more.",
  },
  "documents-col-author": {
    title: "Author",
    body: "Who wrote the document, as its source reported it. It says Unknown when the source didn't say; a file on your own computer, for one, has no author PM can read.",
  },
  "documents-col-modified-by": {
    title: "Modified by",
    body: "Who last changed the file, as its source reported it. It says Unknown when the source didn't say.",
  },
  "documents-col-created": {
    title: "Created",
    body: "When the document was created, or Unknown. For a file on this computer PM takes the date written inside it; if there is none, it's the day this copy was put on the disk, which can be later than Updated. For a connected account it's the date the account gives. The year is left off for dates in the current year.",
  },
  "documents-col-updated": {
    title: "Updated",
    body: "When the file last changed, by the disk or the connected account it lives in, or Unknown. That's about the file, not about PM; Last synced is the PM side.",
  },
  "documents-col-size": {
    title: "Size",
    body: "How big the original file is, as its source reported it. It says Unknown when the source didn't say; a Google Doc has no file size, for one.",
  },
  "documents-col-ingested": {
    title: "Ingested",
    body: "The date and time PM first added this document.",
  },
  "documents-col-synced": {
    title: "Last synced",
    body: "The last time PM had something new to write down about this document. It isn't the last time PM looked, so a file nobody has touched keeps an old date. A dash means PM has no date for it.",
  },
  "documents-source-badge": {
    title: "Indexed-only, or a source problem",
    body: "Marks a file from a connected account or watched folder: PM keeps its summary and search index, and reads the full text from where it lives when you open it. 'Source missing' means it was deleted there; 'Source unreachable' means PM can't get to it right now (offline, or access expired). It stays findable either way.",
  },
  "documents-row-delete": {
    title: "Delete",
    body: "Shows when you hover a row. Removes the document from PM after asking. For a connected file only PM's copy goes and the original is never touched; for one you added, PM's copy in your vault goes and the file you imported from is left alone. A saved chat is deleted with its messages.",
  },
  "documents-row-edit": {
    title: "Edit",
    body: "Shows when you hover a row. Opens a small panel to change the document's project and importance right here, without going to Review. While the panel is open the button reads Close.",
  },
  "documents-archived": {
    title: "Archived projects' files",
    body: "Files that belong to archived projects are hidden from the list so they don't crowd it. Show brings them back for a look; Hide tucks them away again.",
  },
  "documents-dead-banner": {
    title: "Files PM can't reach",
    body: "These came from a folder, drive or account that's gone or disconnected, or were deleted where they came from. 'Delete them…' clears them all out of PM after asking; each row also carries its own warning if you'd rather go one at a time.",
  },
  "documents-activity": {
    title: "Import activity",
    body: "A running list of the files PM is adding or re-reading, each with its result: how many pieces it made, or why it was skipped or failed. It stays open or shut the way you left it.",
  },

  // Review view
  "review-repropose": {
    title: "Re-propose",
    body: "Re-runs the AI's suggestions for everything in the queue — handy after you've created new projects you'd like it to consider.",
  },
  "review-approve-all": {
    title: "Approve all",
    body: "Commits every item in the queue with its current values. Anything you changed from the AI's suggestion is logged to teach PM your preferences.",
  },
  // Added with single-row filing; its help never was.
  "review-approve-one": {
    title: "Approve this one",
    body: "Commits just this document with the values shown, and leaves the rest of the queue alone. Handy when one item is ready but you'd rather come back to the others. Like Approve all, anything you changed from the AI's suggestion teaches PM your preferences.",
  },
  "review-autofiled": {
    title: "Auto-filed",
    body: "Low-importance items are collapsed here so they don't pile up as a chore. They're still committed when you approve, and stay fully searchable.",
  },
  "review-row": {
    title: "Reviewing a document",
    body: "Set the project (start typing to reuse an existing one), pick an importance, and add short tags. The grey line is the AI's reasoning for its suggestion. Hover the Project, Importance, and Tags fields for what each one does. Right-click a row (Shift+F10) to open it, approve it, or apply its filing to the rest of its folder.",
  },
  "review-project": {
    title: "Project",
    body: "Which body of work this document belongs to — the bucket it's filed and found under. Start typing to reuse an existing project; a new name creates one. The first project is the PRIMARY one: it owns the document's filing activity and where it sits on the Document Map. Add more to link the same document into other projects, so each of their chats can draw on it. Projects are what the Focus view and the Document Map group by, so consistent names matter more than perfect ones.",
  },
  "review-importance": {
    title: "Importance",
    body: "How much this document matters to you — NOT how new it is or how often you open it. High: a core reference you'd be set back without; it can surface in Focus and nudge a project toward 'due soon'. Medium: useful, you'll want it sometimes. Low: keep-but-peripheral — it's auto-filed out of the review queue so it never becomes a chore, and stays fully searchable. Archive: deliberately shelve it — hidden from the Document Map and sorted to the bottom of lists, but still findable by search (especially exact keywords); pick it for things you want out of the way without deleting. Rules of thumb for the tricky cases: an active project but an outdated/unused file → Low (the project being live doesn't make the file significant); something you open often but that isn't significant → Medium is fine; something you rarely touch but would be stuck without → High. When unsure, Medium is the safe middle — you can change it anytime.",
  },
  "review-apply-folder": {
    title: "Apply to the rest of the folder",
    body: "Offers to file the other documents that came from the same folder under this document's project in one go. You tick which ones first, so nothing is filed until you confirm.",
  },
  "review-folder-panel": {
    title: "File a folder's documents together",
    body: "Tick the documents from this folder that should go into the same project, then file them. Each one keeps its own tags and importance, and no AI is called. Cancel leaves everything as it was.",
  },
  "review-tags": {
    title: "Tags",
    body: "Short, free-form labels for finding and grouping documents later — topics, people, or types like 'invoice', 'tax', 'spec', 'meeting'. They don't change a document's project or importance, but they are more than filing: type @tag in a chat and that message leans on everything carrying the label, and search finds a file by its tags as well as its name. Reuse a label you already have wherever it fits — a tag that only ever lands on one document isn't grouping anything. Keep them lowercase and short; press Enter or comma to add, × to remove. A document can have many; none is fine too.",
  },

  // Chat
  "chat-composer": {
    title: "Message box",
    body: "Type a question and press Enter. PM retrieves the most relevant chunks of your documents and answers from them. Type @ to point at a project, a label or a milestone: a project brings its files and its milestones, and a milestone brings its date and how far along it is. If messages are waiting because one didn't send, Enter puts yours behind them and tries the waiting ones first.",
  },
  "chat-answer-actions": {
    title: "Copy and save an answer",
    body: "Copy puts the answer on your clipboard; Save as note files it as a note. Right-click the answer (Shift+F10 on one of these buttons) for the same in a menu, with the rating when PM looked through your documents for it.",
  },
  "chat-sources": {
    title: "Sources",
    body: "What this answer cites, each with the number it has in the text. Open one to check it. A web page shows the site it is from and the day PM found it, and opens in your browser: its title is the site's own words, not PM's. PM doesn't store the title or link, because Brave doesn't allow it: once PM closes or locks, an answer says only that it used a web page, and when. If the answer cites nothing, PM says how many files it looked through instead. Unless you switch the confidence gate off in Developer mode, some short messages, such as “hi”, “thank you” or “what model are you”, are sent without your files. Copy, Save as note and the thumbs sit under an answer; right-click it (Shift+F10 on one of them) for the same in a menu.",
  },
  // The thumbs named this id since #566; the entry never existed, so hovering them showed nothing.
  "chat-answer-rating": {
    title: "Rate this answer",
    body: "Tell PM whether the answer was any good: the thumbs-up if it helped, the thumbs-down if it missed. It only shows on answers that found something in your documents. The rating is kept on this computer, and clicking it again clears it.",
  },
  "chat-provenance": {
    title: "Which model answered",
    body: "A small note under an answer naming the model that wrote it and, when PM knows, where it ran: on this computer, in the cloud or in Ollama's cloud. 'cloud, on battery' means PM moved the answer to your cloud model because you were on battery.",
  },
  "chat-prompt-inspect": {
    title: "Prompt sent to the API",
    body: "Developer mode only. Open it to see exactly what PM sent the model for this answer, word for word: its instructions and the context it gathered from your documents.",
  },
  "context-meter": {
    title: "Context usage",
    body: "How full the context window of the model that answered your last reply is for this conversation (before a reply, the first model that can answer) — the button sits on the message row so it's out of the way until you need it. It stays quiet on the calm preset and turns red near the limit; open it to Compress (fold older turns into a running summary, with an Undo), switch to a larger-context model, or continue anyway. Your full conversation is always kept word-for-word in your vault.",
  },
  "chat-retrieval-explain": {
    title: "Explain retrieval",
    body: "Opens from the button on the message row. Shows exactly which chunks of your documents a query pulls in and how each one scored, and lets you tune the one lever that matters — the retrieval depth (the size of the candidate pool the reranker weighs, not how many results are shown). Dragging the depth slider previews live; a separate button commits it. Describe what it's missing and PM suggests what to change — it never changes anything on its own.",
  },
  "chat-idle-prompt": {
    title: "Idle conversation",
    body: "This chat has been quiet for a while. Starting a new one keeps each topic separate and gives the assistant a clean slate, rather than carrying a stale thread forward. Dismiss to keep writing in this one — nothing is deleted either way.",
  },
  "chat-not-working": {
    title: "A reply that didn't work",
    body: "When a model can't answer, PM says why in plain words, with the provider's own message under it when that adds something, and offers up to three other models you can use for this one reply: another model on the same key, each other company you have a key for, OpenRouter, or your Local AI model. PM never sends the reply anywhere else by itself: nothing is sent until you press one, and the line under the reason says so only when it is true. A button sends this reply once; 'Use … from now on' also makes it the model for Chat. A reply a provider's safety system stopped isn't re-sent either: rephrase it, or ask another model. A company you have turned off, haven't a key for, have paused with your daily limit, or can't use where you are (a free Google Gemini key in the UK, the EU or Switzerland) is never offered. 'Edit my list' opens AI & Models.",
  },
  "chat-resumed": {
    title: "Where you left off",
    body: "Marks where an earlier conversation picks back up, with when it was last active — so a long-running chat you return to reads in order instead of looking brand-new.",
  },
  "chat-thinking-toggle": {
    title: "Thinking",
    body: "Shows what your own model thinks before it answers, in a fold above the reply. On Ollama (0.12.5 or newer) PM normally asks the model to skip thinking, so replies come back in about a second. With this on, the model thinks first and replies take longer: close to a minute with gemma 4. On LM Studio and llama-server your server decides whether the model thinks, so this only shows or hides it. It only changes chat on this device: filing, titles, summaries and other background work skip thinking wherever PM can switch it off, and on LM Studio and llama-server they do what your server is set up to do. The thinking isn't saved: it's gone when you restart PM, and it never reaches your vault, summaries or search. The button only appears while chat is going to your own model.",
  },
  "chat-thinking": {
    title: "The model's thinking",
    body: "What the model worked through before it answered, and how long it took. It's the model's own working, not checked facts, and it can be wrong even when the answer is right. PM stops a model that thinks for more than five minutes without answering, or whose thinking gets stuck repeating itself. On Ollama, if a conversation is too long to leave room to think, PM answers without thinking and says so. None of it is kept: it's gone when you restart PM.",
  },

  "chat-web-toggle": {
    title: "Web",
    body: "Searches the web for the message you are writing, and answers from what it finds along with your own files. What you type in that message goes to Brave with your key, and nothing else does: not your files, not the earlier messages and not your profile. If you let PM decide when to search, words from what you typed in the chat can go instead. It goes there even when your chat runs on a model on this computer. The model that answers gets the results the way it gets your files. Brave gets the first 400 characters or 50 words of a long message, and PM says so when it was cut. The button turns itself off once the message is sent, or put in the queue. If you let PM decide in Settings, the button rests at Web: auto, and each press moves it: on for this message, off for this message, auto again. PM doesn't otherwise notice by itself when a question needs the web. If the search fails, you still get an answer from your files, and a line under it says why. Mods and PM's own background work can't search the web. The button is here only while there is a Brave key in Settings, under Search.",
  },
  "chat-web-searched": {
    title: "PM's own search",
    body: "You let PM decide when to search, and for this message your chat model said the web would help. The line shows the words that went to Brave, or that may have gone where PM can't tell. They came from what you typed in this chat, never from your files. It is gone once PM closes or locks.",
  },
  "chat-web-note": {
    title: "About the web search",
    body: "You pressed Web, or let PM decide to search, and this answer had to do without the search or searched for only the start of your message. The line says why. The answer is from your files and what the model knows, unless it cites web pages. The line isn't kept: it's gone when you open the chat again.",
  },

  // Calendar (unified view, card 8; editing #884). Each part of the calendar explains itself on its
  // own element (#884, C20b): the grid, the header, an event's details, the editor, a new event, the
  // which-occurrences question and a delete. The panel can't scroll, so each body stays at most
  // 1,000 characters (help.test.ts).
  "calendar-view": {
    title: "Your calendar",
    body: "Your connected calendars, merged and coloured by source; one with its own Google colour has its calendar's down the edge. Google changes show within half a minute. Click an event for details, or right-click (Shift+F10) for a menu. With editing on for a Google account (Settings → Connectors), drag an event to move it, or an edge to change its start or end (in the all-day row, its days). Between the all-day row and the hours it becomes all-day or timed; in Month it keeps its time. Drag a milestone to change its date, account or not. Esc while dragging puts it back, as does letting go beside or above the calendar. A move asks first which occurrences and whether to email guests, and doesn't happen if Google changed its time meanwhile. For a few seconds after, Undo (Ctrl+Z, ⌘Z on a Mac) puts it back. Click or drag on empty time to make an event, across days too; click the all-day row or a day in Month for an all-day one, or drag for several. Events and milestones PM can't move say why.",
  },
  "calendar-day-list": {
    title: "Everything on a day",
    body: "In Month, a day with more on it than it has room for says how many more: click that for everything on the day, over several days first, then all-day, then by time. Click an event to open it, or right-click (Shift+F10) for its menu. The date at the top opens the day in Day. Esc, × or a click outside closes the list.",
  },
  "calendar-header": {
    title: "Move around & choose a view",
    body: '‹ Today › steps through time. Keys: ← or k/p back, → or j/n forward, t today (↑ and ↓ too in Month and Year); k, p, j, n, t and c are single-key shortcuts you can turn off in Settings → Accessibility → Keyboard. The label shows the range; click it to pick a date. The rest of the bar is the same in every view: the Day, Week, Month, Year and Agenda switch, then Options (what this view shows: its hours, its days, which events, the Agenda\'s layout), then the add button, + New event (+ New task in Agenda, and while no Google account is connected), with the other things it can make behind its arrow. The circular arrows at top right are Refresh, which re-reads your calendars; hover or Tab to it for the last sync. Agenda has two layouts, the Runway board of your tasks and milestones and a dated event list; the Runway always starts from today, so "From today" takes the place of the stepping buttons.',
  },
  "calendar-zones": {
    title: "Time zones",
    body: "The codes over the hours are your time zones: this computer's, nearest the grid, and up to two more. Click them to add or remove one (New time zone… in the arrow beside the add button opens the same list). When this computer's time zone changes, Day and Week offer to keep your home time zone (your Google calendar's time zone, or the zone this computer was on when you left) as a column; with both extra columns in use, you choose which one to replace. The travel line's Show time too adds the zone your calendar's flight landed in the same way. A zone added either way takes itself away once the computer is on that zone's time. Zones you add yourself stay until you remove them.",
  },
  "zone-travel": {
    title: "Travel check",
    body: "This line says you seem to be where this computer's clock is wrong, so its times are off: a flight in your calendar landed there, or, with the location switch on, this computer's location says so. Flights count if Gmail added them (zone-crossing trains too) or a \"flight\" event has different start and end zones. It waits two hours after landing, is quiet between legs 12 hours or less apart, and stops after 48 hours. Fix it in your computer's settings. Show time too adds a column in Day and Week, unless one shows that clock. Not now hides it for 12 hours; Not on this flight (or trip), for good.",
  },
  "calendar-popout": {
    title: "Pop out the calendar",
    body: "Opens the whole Calendar in a window of its own, to keep beside PM or on another screen: every view, the Runway, your tasks, and editing your events (turning editing on or off is done in PM's main window, under Settings → Connectors). Press it again to bring that window forward. Both windows stay in step: a change in one, such as an event moved or a calendar hidden, shows in the other. A project or the pinboard opened from the pop-out opens in PM's main window, and so does Open PM in the pop-out's top bar, which just brings the main window forward (it's there on every screen of the pop-out, the locked one too). The pop-out has its own Calendars button, beside Refresh, for which calendars show. The pop-out shows nothing while PM is locked, and closes when PM quits.",
  },
  // In the calendar view only: Focus › Upcoming's details pop-up keeps `focus-agenda`'s help.
  "calendar-event": {
    title: "Event details",
    body: "An event's details, with its description's formatting from Google (an email link opens your mail app). Project links it to a project, kept only in PM. Edit opens what you can change; Duplicate opens a copy to change first, on any calendar you can create events on; Delete waits a few seconds for Undo (Ctrl+Z, ⌘Z on a Mac). Right-click an event, or press Shift+F10 on it, for these same actions in a menu. On an invitation, choose Yes, No or Maybe (for a repeating one, this occurrence or all of them) and Google tells the organiser; events you've declined are struck through. Remove takes an invitation off your calendar (a repeating one, all of it), and Google tells the organiser you declined. A line at the bottom says what can't be changed and why: on a birthday or an event Gmail added, only what Google allows changes. On a calendar shared with you to view only, it offers to ask the owner for edit access when PM knows who owns it: PM opens an email in your mail app for you to send.",
  },
  // The description's buttons have their own entry (`calendar-description-format`).
  "calendar-editor": {
    title: "Edit an event",
    body: "A greyed field says why. Save sends only what you changed, never overwriting a field changed in Google meanwhile: PM says which. Repeat takes Google's choices or Custom…; on a repeating event, from this occurrence on or for all of them. Add or take off guests, mark them optional, choose what they may do; PM asks before Google emails them. Set notifications (Google sends them) and a colour, add or remove a Google Meet call, and format the description with its buttons (hover them). Calendar moves it to another you own on this account; Duplicate makes a copy to change. All-day to timed or back resets its own notifications to its calendar's, as Google does. After a save of one event or one occurrence, Undo (Ctrl+Z, ⌘Z on a Mac) puts it back for a few seconds, unless it changed the guests, what they may do, or how it repeats. On an invitation, add a note to your reply and set your own notifications, colour and busy or free; the rest is the organiser's unless they let guests change it.",
  },
  // The full editor's create mode and the quick box both.
  "calendar-new-event": {
    title: "New event",
    body: "Create an event on a calendar you choose, straight in Google, with the calendar's usual notifications and colour unless you set your own, and nobody is emailed unless you add guests and send. It starts on the calendar you last created one in. New event (the add button; in Agenda, its arrow) or c opens the full editor; Quick event or task, Shift+C or a click on empty time opens the quick box: type a title and press Enter, or More options. The keys can be turned off in Settings → Accessibility → Keyboard. It shows on the calendar as you type, except in Year and the Terminal look. Clicking elsewhere closes the quick box only while it has no title; a titled one survives a tab switch. If the days you pick in Repeat don't include the start date, PM starts it on the first day that fits and says so. Either can add a Google Meet call where the calendar offers one; if your Google Calendar adds Meet to new events, PM adds it with the first guest. Birthdays come from Google Calendar or Contacts.",
  },
  // New task on the add button, and the Event | Task switch in the quick box. Its own entry: the
  // event's has no room left.
  "calendar-new-task": {
    title: "New task",
    body: "Adds a task to PM: it stays in PM and never goes to Google. New task is the add button itself in Agenda, or in every view while no Google account is connected, and in its arrow elsewhere. It opens the task editor, where you can give it a project or a deadline. It starts today, or on the day you're looking at when today isn't on screen. The quick box makes one too: switch it to Task. A task takes a day, not a time: the title carries over, the day you clicked is the day you plan to do it, a time clicked in Week is dropped, and days dragged across in Month keep the whole stretch. It shows on that day, or on today once that day has passed, until it's done; if Tasks is hidden in your calendar list it won't show on the calendar. More options opens the task editor on what you've typed. The box always opens on Event, and switching back keeps your title.",
  },
  // A change to a repeating event and its delete both ask here.
  "calendar-choices": {
    title: "Which occurrences",
    body: "A change to a repeating event can be for this event only, for this and the following events, or for all of them, as Google Calendar asks; a delete offers the same choices. For a change, this and the following events makes the rest a repeating event of its own in Google, and PM then asks whether to move a milestone already linked to it, dated from that day on, to the new part; for a delete, it ends the repeating event there. PM says what each choice would change before you pick, and a choice it can't make says why: a birthday or an event Gmail added changes this event or all of them, and another calendar takes the whole repeating event. If the change would email guests, PM asks whether to send the email, and nothing is sent until you choose. A delete waits a few seconds for Undo (Ctrl+Z, ⌘Z on a Mac), and doesn't happen if the title, time or place changed in Google.",
  },
  // The delete of an event that doesn't repeat (a repeating one asks `calendar-choices`), and Remove
  // on an invitation, repeating or not.
  "calendar-delete": {
    title: "Delete an event",
    body: "Deletes the event from its calendar in Google. If it has guests, PM asks first whether to email them. You can undo it for a few seconds (Ctrl+Z, ⌘Z on a Mac); if you quit PM in that time, nothing is deleted, and it doesn't happen if the title, time or place changed in Google. Deleting a birthday or other special date here doesn't change Google Contacts or your Google Account. On an invitation it says Remove: that takes it off your calendar (a repeating one, all of it), Google tells the organiser you declined, and the same Undo applies.",
  },
  "calendar-filter": {
    title: "Which calendars show",
    body: "Tick the connected calendars you want laid over each other; untick one to hide it here without disconnecting it. Each keeps its own colour so you can tell sources apart. This only changes what's shown — it doesn't stop PM syncing that calendar. The list is in the sidebar; in the pop-out window it's the Calendars button beside Refresh, and a tick in one window shows in the other. Under Personal Manager, Milestones, Tasks and Pinboard put your project deadlines, your planned tasks (on the day you start one, moving on to today until it's done, or on its deadline) and pinboard timeline entries on the calendar too; click a task to edit it. The Pinboard's row is there while you have the Pinboard. Any other mod that puts dates on your calendar has a row under Mods, in a colour PM picks. Its dates end with its name and come after your own; click one to open the mod's tab, if it has one. A day shows at most five, and a line for the rest. A paused mod's are away until you turn it back on.",
  },
  "calendar-runway": {
    title: "The Runway",
    body: "Your tasks and milestones in columns of days: Before today (folded), Today, Tomorrow, the rest of this week, next week and later, each with a Foreground and a Background lane under that day's events and pinboard entries. In the top bar, Options can hide the events, + New task adds one for today, and New window in its arrow adds a column for a trip or a busy week. A folded column stays folded after a restart. A card sits on the day you plan to do it, its deadline shown apart, red when due or late and amber when close. Something you didn't finish rolls into Today. A task with no date waits in Parked, with those you set aside. Move… sends a card to another column, lane or Parked, or up or down; outside the Terminal look you can also drag it. Tick the box to go from to do, to doing, to done. A stack folds into one card with how many are left; click it to open them. Milestones open their project, events their details. Right-click a card (Shift+F10) for these in a menu.",
  },
  "calendar-filters": {
    title: "What this view shows",
    body: "Options holds the ways to thin a busy calendar. In Agenda, untick Show done to clear what's finished from the Runway and the List: tasks you've ticked, milestones that are met and events that have ended. Late and open work always stays, and so does Before today. A task you tick meanwhile stays struck through until you leave the Agenda or tick Show done again. Show events is the Runway's: it clears the events from the top of its columns. Event kinds: All-day, in Month, Year and Agenda, keeps only all-day events, your tasks, milestones and pinboard entries, and an event a milestone is linked to; a timed event is hidden however many days it runs. The Options button says when something is left out: a number for hidden done items, and a dot when anything else is left out. Week and Day always show every event, and the Calendars list still picks which calendars show. All of it is remembered on this device, and Reset on the General tab of Settings shows everything again.",
  },
  "calendar-description-format": {
    title: "Format the description",
    body: "When you create an event or change one, the description has formatting buttons: bold, italic, underline, bulleted and numbered lists, a link, and remove formatting. Each has its shortcut (hover to see it): Ctrl+B, Ctrl+I, Ctrl+U, Ctrl+Shift+8, Ctrl+Shift+7, Ctrl+K and Ctrl+\\ (⌘ instead of Ctrl on a Mac). Select words first to format them or link them; with the cursor in a link, Link changes its words or address, or removes it. Pasting, or dropping text from elsewhere, brings in the words only; format them with the buttons. Ctrl+click (⌘-click on a Mac) opens a link. A description with formatting PM can't edit, such as a table or coloured text, shows what PM can of it, with a button to replace it with plain text: its words, lines and lists stay, and each link's address follows its words. Nothing changes in Google Calendar until you save.",
  },

  // Settings
  "settings-api-key": {
    title: "OpenRouter API key",
    body: "Powers chat. Stored only in your operating system's keychain — never on disk or in the code. Get one at openrouter.ai/keys. Your own provider keys are under Your own keys.",
  },
  "settings-web-search": {
    title: "Web search",
    body: "Save a key for Brave's Search API here and a Web button appears beside the message box in chat. You press it for each message that should be searched for. What you type in that message then goes to Brave with your key, and nothing else does, or, if you let PM decide when to search, words from what you typed in the chat. They go there also when your chat runs on a model on this computer. Brave says it keeps a record of searches for at most 90 days, for billing and troubleshooting, unless the law asks for something else. It charges per search, and PM doesn't count these in its spending. The key is kept in your operating system's keychain, and PM never shows it again. The switch hides the button without removing the key.",
  },
  "settings-web-search-auto": {
    title: "Let PM decide when to search",
    body: "Off until you turn it on, on each computer. Before each answer PM asks your chat model whether the web would help, showing it only your message and up to three you typed before it. If it says yes, its search words go to Brave without you pressing Web, also when your chat runs on a model on this computer. It never searches by itself for words that hold a first name from your contacts. It is one small extra question for every message, which a local model takes a moment over.",
  },
  "settings-direct-keys": {
    title: "Your own keys",
    body: "Use your own key from OpenAI, Google Gemini or Anthropic instead of going through OpenRouter. It's off until you turn it on. Requests to your own key are not zero data retention. OpenAI keeps them in abuse logs for up to 30 days and doesn't train on them unless your project shares data. Anthropic can keep them for up to 30 days, or up to 2 years if it flags a request for breaking its usage policy (Claude Fable always keeps them 30 days), and doesn't train on them without your permission. A free Google Gemini key lets Google train on them and people at Google read them; a paid one doesn't, but Google still logs them for a limited time. Keys are stored in your keychain and never leave PM's engine. A mod can use your key only after PM has asked you about that mod and that company.",
  },
  "settings-anthropic-key": {
    title: "Anthropic API key",
    body: "An API key from a workspace in the Anthropic Console (platform.claude.com/settings/keys). When you press Save and check, PM asks Anthropic which models the key can use, then sends one tiny test message to prove a chat works. A key Anthropic refuses isn't saved. If your account has no credit yet, or is at a spend limit, the key is kept: add some, then press Check again. Claude Fable needs a workspace with 30-day data retention switched on.",
  },
  "settings-gemini-key": {
    title: "Google Gemini API key",
    body: "A key from aistudio.google.com/api-keys. PM checks it when you press Save and check. It asks Google which models the key can see, then tries up to four models that only paid keys can use and stops at the first clear answer, which is how it tells a free key from a paid one. On a paid key that test message costs a tiny fraction of a cent and isn't listed in Usage. A free key is refused in the UK, the EU, Iceland, Liechtenstein, Norway and Switzerland, where Google only allows paid keys. PM works out where you are from your computer's time zone, and it won't use a free key where it can't tell where you are, for example when the time zone is UTC. A key that Google rejects isn't saved.",
  },
  "settings-gemini-tier": {
    title: "Free or paid key",
    body: "Google treats a key as paid when its project has billing linked and prepay credit. On a free key, Google uses what you send to improve its products and people at Google may read it. On a paid key it doesn't, but it still logs requests for a limited time to look for abuse. If PM can't tell, it treats the key as free. If Google tells PM later that your project is free, PM updates this. On Linux PM reads the link /etc/localtime for your time zone; if it isn't set, PM can't place you and treats a free key as not allowed.",
  },
  "settings-openai-key": {
    title: "OpenAI API key",
    body: "A normal project key from platform.openai.com/api-keys. PM checks it when you press Save and check: it asks OpenAI which models the key can use, then sends one tiny test message (\"Reply with OK.\") to prove it can chat. That costs a tiny fraction of a cent and isn't listed in Usage. A key with no credit (or at a spend limit), or one that can't chat, is saved with a note, and Check again tries it once you've fixed that. A key that OpenAI refuses isn't saved.",
  },
  "settings-role-provider": {
    title: "Who gets the reply",
    body: 'Each row says who it sends to. OpenRouter asks for zero data retention. A row marked "your key" goes straight to that company with your own key, and doesn\'t give you zero data retention unless you arrange it with them. A Gemini key that reads as free where PM only uses paid ones shows as paused. Turn a provider off in Your own keys and its rows leave your lists.',
  },
  "settings-role-effort": {
    title: "Effort",
    body: "How hard a model thinks before it answers, in that model's own levels, set on its own row for a model you use with your own key. More effort is slower and costs more. Chat sends no effort until you pick a level, so the model uses its own default: Model default names it in brackets when PM's list of models knows it. Background always sends a level, Low (or the model's lowest, if it has no Low) unless you choose another, because it runs often and nobody is waiting on it. So Background has no Model default; picking the model's own level by name there gives the same as Chat's default. The line under each row says which applies.",
  },
  "settings-role-route": {
    title: "The order of the list",
    body: "PM tries a role's models top to bottom, and a model that isn't in the list is never used. It goes on to the next row only when it knows the one above didn't charge for this request: a key that is turned away, a service that is busy, a model that has gone. If a reply had already started, or PM can't tell, it stops and asks you. A daily limit stops a request and doesn't move it to another company's paid model on its own; your Local AI row is the one row it moves on to. Rows from OpenRouter that sit together go out as one request. A mod only uses the OpenRouter rows, and only when your first cloud row is OpenRouter. Every move has a button and is announced; there is no dragging.",
  },
  "settings-background-key": {
    title: "Background API key",
    body: "An optional second key used for behind-the-scenes work (sorting suggestions and learning), so you can track that spend separately. While Background is on OpenRouter, it falls back to your main key if left blank.",
  },
  // "search every model on OpenRouter" stopped being true in v3.18.0-alpha (#369), which filters the
  // picker to models with a zero-data-retention endpoint: PM asks for ZDR on every OpenRouter
  // request, so a non-compliant model is not merely leaky, it is uncallable there. That is true of
  // OpenRouter's list only. A provider the person adds with their own key has PM's own short list of
  // that provider's models, with the provider's own terms, and says so (settings-direct-keys).
  "settings-chat-models": {
    title: "Chat model",
    body: "The models that answer your chats, in the order PM tries them. Add one from the picker: for OpenRouter, search the models PM can actually use, compare the input → output price per million tokens, sort by price, and use the tags (Free, Reasoning, Vision, Coding…). That list is OpenRouter's, filtered to models offering zero data retention, which PM asks for on every request. For a provider you added with your own key, the picker is PM's own list of that provider's models, with prices. Your Local AI row can be in the list too. Several models make a way out: when one isn't working, PM tries the next. PM is never locked to one model.",
  },
  "settings-background-models": {
    title: "Background model",
    body: "Which model does PM's behind-the-scenes work: the Focus briefing, the sorting proposals in Review, the Learning You profile, chat titles and summaries, and the AI a mod asks for. It can differ from your chat model; free models work well here. Chain several OpenRouter models so background work keeps going when a free model's daily cap is reached, or put another provider or your Local AI row behind it. The list works the same way as Chat's.",
  },
  "settings-indexing-speed": {
    title: "Indexing speed",
    body: "How hard PM works your machine when it indexes documents — a Drive sync, or files you add (email later). Fast indexes at full speed, using as much CPU and memory as it needs. Gentle paces the work — it pauses briefly between files and embeds in smaller batches — so it uses less CPU and less memory and your computer stays usable while a big index runs in the background. Calendars aren't affected: they're tiny and only fetch events (no indexing), so they always sync at full speed. The setting only changes how fast indexing goes, never what gets indexed, and a change applies right away — even partway through a sync.",
  },
  "settings-appearance": {
    title: "Appearance",
    body: "Switch the visual System (Editorial / Slate / Terminal), the light/dark Mode (including System, which follows your device, and Auto, which follows sunrise and sunset), Depth (how much detail is shown — it reveals and hides, never rearranges), the accent colour, and the text size. Changes apply instantly and are remembered on this device.",
  },
  // The Local AI switch (D7): at the top of its tab while on, and in AI & Models while off, where
  // the "pick a model" prompt also lives.
  "settings-localai-switch": {
    title: "Local AI",
    body: "Turns PM's use of a model on your own computer on or off. Off, this tab goes away, PM stops using your local models and hands back your graphics card, and anything set to use a local model waits until you pick a model in AI & Models. Nothing moves to the cloud on its own. Models you downloaded into Ollama stay there, and PM keeps your server's address and token, so turning it back on is one click.",
  },
  "settings-localai-switch-row": {
    title: "Local AI",
    body: "Local AI is off. Turn it on to run AI on your own computer with Ollama, LM Studio or llama-server, and the Local AI tab comes back. If PM still has your server's address and token, it reconnects at once; you choose your models again. Forget server and token removes both, so you would connect afresh.",
  },
  "settings-localai-pick": {
    title: "Pick a model",
    body: "These jobs were set to use a model on your own computer, and Local AI is off, so nothing does them right now. PM never moves them to the cloud on its own. Use the cloud model to hand them to the model listed below, or turn Local AI back on to keep using your own.",
  },
  // The Local AI tab's sections, in the tab's order, each titled with its rail label (sections.ts).
  "settings-localai-start": {
    title: "Your local model",
    body: "Where your local AI stands, and what to do next. PM picks one model for this computer from its list: the largest that fits entirely on your graphics card with the room PM keeps free, at the context PM sizes it for (32k, or less for a model made for less), and that PM expects to be quick enough for chat — or, without a separate graphics card, the largest that fits your free memory in a build PM's cautious estimate says is quick enough for background work — or one you already have, when nothing in the list that fits is at least 15% larger. Under it are four steps, in order: get a model server, get the model, put it to work, and check it works. Nothing here downloads or changes anything until you press a button, and every button does something you can also do in the sections that follow. Speeds are PM's estimates unless you've measured on this computer: on a graphics card, from its memory speed scaled by PM's own tests on one laptop graphics card, and anywhere else a rough guide in either direction. A speed you measure here can correct them, and on a graphics card it can change PM's pick, which PM only suggests.",
  },
  "settings-localai-endpoint": {
    title: "Model server",
    body: "The program that runs models on your computer — Ollama, LM Studio or llama-server, or any server that speaks the OpenAI API. PM connects to one you run; it never installs or starts one. A server on this machine keeps everything on your device, unless the model you choose runs in Ollama's cloud. PM asks once when you choose one for a Local only job. What you type in a message you switch Web on for also goes to Brave, or, if you let PM decide when to search, words from what you typed in the chat. A remote or LAN server receives the chats you route to it, and PM refuses to send a token and chats in the clear to a public address. Disconnecting forgets the address, the token and both models your jobs use, and PM asks first. “Settings PM's numbers assume” has the context and cache settings PM sized its picks for.",
  },
  "settings-localai-roles": {
    title: "Assign roles",
    body: "Choose which local model each job uses. Where your Local AI row sits in each job's list is set in AI & Models: as the first row it is tried first, and the next row answers when your server can't (it isn't reachable, a reply fails or times out before anything is shown, or a request is too long for the window the server gives the model). A background job your chat has interrupted waits for your server instead, unless you let it use the cloud in AI & Models. Each line says what will really happen with your keys and server as they are. The On battery section is separate: it can move a job whose first row is your Local AI row onto the cloud row after it while the battery is low, and asks before it first does.",
  },
  "settings-localai-power": {
    title: "On battery",
    body: "When your laptop is on battery and the charge falls to the level you choose, PM can send new requests from your local model to your cloud model instead. That reduces power use by not running inference on your GPU. You choose what moves — chat, background work, or both — and only a role whose list starts with your Local AI row, with a cloud model after it, ever moves. PM waits a minute before acting on any change, comes back to your local model about a minute after you plug in, and asks you before it first moves anything — once for what it asks about, and once more only if something else could move later. A reply that has started always finishes where it began. \"Keep using local until I quit PM\" (\"Don't move anything until I quit PM\" when a model runs in Ollama's cloud) keeps your own model for the rest of the session and is never saved. On battery PM can also hand your graphics card's memory back after a quiet spell — set in this section — which saves power even when nothing moves to the cloud. A model in Ollama's cloud uses no power here, so moving it saves none.",
  },
  "settings-localai-lifecycle": {
    title: "Model memory",
    body: "A local model stays in memory — your graphics card's, if it has one — for as long as your server keeps it there, which on some setups is forever. This decides when PM hands that memory back: never (your server's business), when you quit PM, or after a quiet period. PM only ever unloads a model it loaded itself — one you started in a terminal is left alone — and it never changes how long your server keeps models by itself, because asking for that once would reprogram the server for every program that talks to it. PM can only ask Ollama to unload a model — in LM Studio you eject it yourself, and llama-server holds its model until it stops. The on-battery version of this is under On battery.",
  },
  "settings-localai-models": {
    title: "All models",
    body: "Every model in PM's list, each sized against your machine: whether it fits, the context it would get, how much memory it needs, and a speed estimate. Speeds are PM's estimates unless you've measured on this computer: on a graphics card from its memory speed scaled by PM's own tests, and anywhere else a rough guide in either direction. Measure speed, under Your machine, can correct them. PM can download straight into Ollama on its usual port; for LM Studio and llama-server, each model says how to get it. Local models have no per-use cost, so they don't appear in AI & Models → Usage & cost.",
  },
  "settings-localai-downloaded": {
    title: "Already on this device",
    body: "What is on this machine. PM looks in the folders Ollama, LM Studio and Hugging Face keep models in, in a folder you point it at, and it asks your connected server what it holds — which on Linux is the only way to see a store the server owns as its own user. A folder PM finds but is not allowed to read is said so plainly, rather than reported as one that is not there. The list itself shows only models nothing is serving yet, since those are the ones PM cannot use: each one says how to get it served, and it then becomes assignable under Assign roles.",
  },
  "settings-localai-machine": {
    title: "Your machine",
    body: "PM reads your memory, processor, and graphics card entirely on this device to work out which local models would run well, and how fast. PM sends nothing about your hardware to anyone by itself. A speed measurement, with the hardware it was taken on, is kept with your PM data, so your backups and a shared vault include it. PM's pick and every fit are worked out from this, using the memory that was free when the list was last sized. Measure speed times a model your server already has: three chat-sized answers, each after a short rest, on this computer. What it finds corrects PM's speed figures here, when PM can tell which model it was and how it ran, and each result says whether it does. Copy results puts a plain-text summary on your clipboard; PM sends it nowhere.",
  },
  "settings-storage": {
    title: "Storage",
    body: "What PM keeps on this device, in sections you can fold: Built in, which is what PM downloaded, and Mods, which is what each installed mod keeps. If PM has put an old vault or a copy of one aside, there is a third for those. PM remembers which you folded.",
  },
  "settings-storage-old-vaults": {
    title: "Old vaults and copies",
    body: "Vaults that PM couldn't open or put right, which made room for another one when you started fresh or left them, and copies from before a change to a vault that was interrupted. Each is in a folder of its own, with the day it was put there and the room it takes. PM never deletes one by itself, and backups and exports don't include them. 'Show in folder' shows where it is. 'Delete…' asks once, then deletes the folder with every note in it, and that can't be undone. PM won't delete one that you are using as your vault, or that it may still need to put a vault right.",
  },
  "settings-storage-builtin": {
    title: "Built in",
    body: "Everything PM has downloaded to this device, with sizes. The document engine and the active search model are always needed. Photo text recognition can be removed to free space. It downloads again when you need it, and it installs from here too. Some rows are shared libraries a feature above them depends on: OpenCV, shapely and pyclipper under photo text recognition. Those read 'Installed — in use' with a greyed Remove button and a pill pointing at what to remove first — they're already on your device, just still needed by something. numpy is never offered because the search model shares it. Models you run yourself with Local AI aren't counted here; the Local AI tab lists what is on this computer.",
  },
  "settings-storage-map": {
    title: "Map in Storage",
    body: "The parts of the map PM fetched while you looked at it, and still keeps, the areas you downloaded, and the lists of postcodes and towns that place people on it. The parts are encrypted and go by themselves 30 days after PM fetched them; the areas and the lists stay until you delete them. 'Map data…' opens the window where you can do that, and turn streaming the map on or off.",
  },
  "map-data": {
    title: "Map data",
    body: "What PM may fetch of the map, and what it keeps. 'Stream the map' is off until you turn it on. While it is on, PM asks OpenFreeMap for each part of the map you look at. OpenFreeMap, and Cloudflare, which carries its traffic, can see your internet address and which parts you ask for. OpenFreeMap says its access logs keep neither, but its error log may. It's for this computer only: a backup or a shared vault never turns it on. PM keeps what it fetched for 30 days, encrypted, and 'Clear' deletes it. Map areas are the map itself, of one place: go close to it on the map and press Download there. An area works with streaming off and without the internet, as close as you chose; with streaming on, PM still asks for what the area doesn't have. A mod that shows the map sees which areas you have and what they are called. PM asks the same two for every square of it, and stops at OpenFreeMap's limit for one download; the rest is another press. Areas come one at a time, so one you press for meanwhile waits its turn. An area isn't encrypted, so in a folder you choose anyone who can open that folder can read it. 'Show people at town level only while streaming' is on until you turn it off: while a map shows your people, PM fetches nothing closer than a town for it, also when you open it again, so that OpenFreeMap can't tell where they live. An area you download is fetched as closely as you choose, so take a whole town rather than the streets round somebody's home. Postcode lists are no map. PM needs them to know where an address is, also while you stream the map. It works that out on this computer and sends the address to nobody, and once a list is here that needs no internet. Tick the ones you want and press Download selected; another country can be added to the choice. They come from GeoNames one after another, and GeoNames can see your internet address and which countries' lists you ask for. One that fails doesn't stop the rest, and you can take back one that waits. A list places someone by postcode or town, not at the door. Closing PM drops whatever was still waiting. A mod can open this window and fill in an area or a country, but only you can turn streaming on or start a download.",
  },
  "settings-storage-mods": {
    title: "Mods in Storage",
    body: "Each installed mod with the room it takes: its own files, which PM measures, and what it saved in PM's database, which is an estimate. 'Uninstall' runs the same uninstall as the Mods tab: it shows what goes and what stays first, and what the mod made in your tasks, milestones and notes is only deleted if you choose that. A mod from the catalogue can be installed again; a mod from a file or a folder needs its file or folder. What a mod saved can't be brought back.",
  },
  "settings-storage-mods-remove-all": {
    title: "Remove all mods",
    body: "Uninstalls every mod in the list, one after another, the way 'Uninstall' does for one. Everything they saved goes and can't be brought back. The tasks, milestones and notes they made stay in PM; to delete those too, uninstall the mod on its own and choose 'Also delete what it made'. If one mod can't be removed, it says why and the rest still go. If one of them draws the map, streaming it stops too, and the parts PM kept and the areas and lists you downloaded go, for every vault on this computer.",
  },
  "settings-timezone": {
    title: "Time zone",
    body: "The zone PM counts days in: 'today' on Focus, 'due soon', deadlines, the briefing, chat's answers about your schedule, and when a daily spending limit starts again. The Calendar always shows this computer's time. Auto follows this computer, also when you travel; Manual keeps one zone, and the Calendar and Focus tabs say so while its clock differs. When the computer's zone changes, the Calendar offers to keep your home zone as a column. The location switch, off until you turn it on, lets PM check now and then where this computer is, to spot a wrong time zone. Check again retries a failed check.",
  },
  "settings-usage-cost": {
    title: "Usage & cost",
    body: "What you've spent on model calls, priced from OpenRouter's public rates (refreshed about once a day once an OpenRouter key is saved; without one, only when you press 'Refresh prices'). Shows last-30-days and all-time totals; expand 'How this is calculated' for the method and a per-model spend ranking. 'Refresh prices' re-pulls the latest rates. Costs are computed from token counts at read time, so a price change re-prices your history. Calls to your own provider key are priced from the tokens it reports times PM's built-in list of that provider's prices. A free Google Gemini key shows $0.00 on free-tier models. A figure that says 'at least' leaves out calls PM couldn't price (ones that came back with no token count, ones PM can only price in part, or ones that used a kind of token PM doesn't know how to price); the line under the total counts the last 30 days' calls and names the token type. For each provider with a daily limit on, a 'Today' line shows what PM has logged since 00:00 in your day against that limit, using the same prices as the totals. Your provider's own usage page has the exact figure.",
  },
  "settings-daily-limit": {
    title: "Daily limit",
    body: "A brake you set for one provider: once PM has logged that much spent on it today, PM stops sending new requests to it until 00:00 in your day, or until you raise or clear the limit. Off by default; turning it on starts from $5. It applies to OpenRouter too, so a paused OpenRouter also stops a mod's AI calls. PM stops new requests once it has logged the amount, so the reply that crosses the line, and any already on their way, can go over a little. PM counts only what it logged: a reply that fails halfway can still cost something, anything done with the key outside PM isn't counted, and another computer on the same key isn't either. For a hard stop, also set a spending limit in your provider's own account. A paused provider never sends the reply to another company on its own: PM tells you, and you choose. A limit stays when you reset this tab, and a key that PM has found to be free can't have one.",
  },
  "settings-usage-via": {
    title: "Which road a call took",
    body: "'Via' says where each call went: OpenRouter, one of your own keys (OpenAI, Gemini or Anthropic), or a model on this computer or Ollama's cloud. The same model name reached by two roads is two lines, because they are priced differently. Calls from before PM recorded this say 'Before PM recorded this'; PM doesn't guess from the model name. Under a model, 'Cached' is input the provider read from its cache at a lower price, 'thinking' is output spent thinking (billed as output, already in the cost), and 'refused' counts replies the provider's safety system stopped (PM can see this only for Anthropic). Models on this computer cost nothing.",
  },
  "settings-usage-by-mod": {
    title: "Spend by mod",
    body: "What each mod's AI requests have used, all time, from the same log as the table above (a mod's requests are in that table too). A mod you have uninstalled keeps its history under 'removed mod'. A dash means nothing it used could be priced yet, and 'No cost' means it only used models through Local AI, which PM counts no cost for; any figure that leaves something out says 'at least', and so does the total. A mod's monthly limit, in the Mods tab, is counted from its own ledger and can differ a little from this log.",
  },
  "settings-mods-notice": {
    title: "Mods notice",
    body: "You ticked 'Don't show this again' on a mod's first screen, so the Mods notice is folded to one line there, on this computer and in this vault. 'Show it again' brings the whole notice back, and the box is offered again the next time. This row is only here while the notice is folded. Nothing else changes: what a mod asks to do is always listed.",
  },
  "settings-help-mode": {
    title: "Help mode",
    body: "The switch you're using right now. While it's on, hovering any highlighted section shows an explanation like this one.",
  },
  "settings-app-lock": {
    title: "App lock",
    body: "Optionally require an OS check before PM opens — Windows Hello (face, fingerprint, or PIN) on Windows; not available on macOS or Linux yet. It's a convenience lock for the window only: your store is always encrypted at rest, so this isn't a second password on your data. It's off until you turn it on, only available where your device can actually verify, and takes effect the next time you open PM. If your device can't verify, you can still get in — you're never locked out of your own app.",
  },
  "settings-connected-apps": {
    title: "Connected apps",
    body: "Lets an AI app on this computer read part of your PM data, such as your tasks or calendar events, through a private connection that only your account can reach. It is off until you turn it on, it applies to this computer only (a restored backup or a shared vault never turns it on somewhere else), and in this version apps can only read, so they cannot change anything. Each app gets its own key, shown once when you connect it and never again, and you choose what it may read: documents search starts off because it sends text from your documents. Be aware that the AI provider behind a connected app is outside PM's zero-data-retention promise, and that any program running as you can read the app's saved configuration and use its key. Revoke an app to cut it off at once.",
  },
  "settings-connectors": {
    title: "Connectors",
    body: "Connect external accounts so PM can find and use what's in them, grouped by provider — Google, Microsoft, Apple. A provider's sign-in is set up once at the top of its group and shared across all of that provider's services (Google: Calendar, Contacts and Drive; Microsoft: OneDrive + Outlook Calendar). Apple is linked with an app-specific password, for Calendar (read-only) and Contacts. Calendar subscriptions (iCal) need no sign-in and sit in their own section. Every connection is made and removed on its own: connecting one service never connects another. When you connect a calendar account, all its calendars start ticked, and you untick any you don't want. Credentials and tokens live only in your keychain.",
  },
  "connectors-google-multiaccount": {
    title: "More than one Google account",
    body: "How to connect a second (or third) Google account. You don't need a new Google Cloud project or new credentials — every account reuses the one client you saved. If your OAuth app is still in 'Testing' mode, add each account's email under Audience → Test users in the Google Cloud Console first; a published app skips that. Then use 'Add another account' on Drive and pick the different account from Google's chooser. A separate project is only needed if you'd rather keep accounts fully isolated.",
  },
  "connectors-google-client": {
    title: "Google sign-in (one-time setup)",
    body: "One Google Cloud 'Desktop app' OAuth client — your own, pasted once and shared by every Google service (Calendar, Drive). PM ships no Google secret, so you supply your own; it stays in your keychain. Setting it up connects nothing on its own. An account with Advanced Protection can't use this shared client — connect it with 'Advanced Protection account? Use its own project' under the Calendar or Drive connect button, using a client from a Cloud project that account owns. Disconnecting one Google service never cuts off another that still uses the same account: PM only asks Google to remove its access when nothing else in PM uses that account.",
  },
  "connectors-microsoft-client": {
    title: "Microsoft sign-in (one-time setup)",
    body: "One Microsoft (Azure) app registration — your own client id, pasted once and shared by every Microsoft service (OneDrive and Outlook Calendar). PM ships no Microsoft secret and stores none: it's a public client, so you supply only the id and it lives in your keychain. Setting it up connects nothing on its own — you then add each account separately.",
  },
  "connectors-ics": {
    title: "Calendar subscription (iCal)",
    body: "Paste a calendar's private 'secret address in iCal format' — no sign-in, no Google Cloud project, and it works even with Advanced Protection. Read-only: it powers your agenda, schedule questions in chat, and the 'Due soon' status when a one-off event is linked to a project or names it. The feed URL is a secret link and lives only in your keychain.",
  },
  // Apple's iCal group scopes its id (`connectors-ics-apple`); the generic block above keeps the
  // bare key. Without this, subscribing an Apple calendar highlighted in help mode and said nothing.
  "connectors-ics-apple": {
    title: "Apple Calendar subscription",
    body: "Paste your iCloud calendar's public share link. In Calendar on a Mac or iPhone, share the calendar, turn on 'Public Calendar', and copy the link — PM reads it directly, with no password. Read-only: PM can't change a subscription's events. The link is a secret address and lives only in your keychain.",
  },
  // The calendar block went per-provider (`settings-calendar-google` / `-microsoft`) and the key
  // didn't follow it — so the id the UI actually asked for matched nothing, and the text below could
  // never be shown. Both providers now have their own entry.
  "settings-calendar-google": {
    title: "Google Calendar",
    body: "Google sign-in with your own OAuth client. Once connected, pick which calendars to mirror so PM can show your agenda, answer schedule questions in chat, and flip a project to 'Due soon' when a one-off event is linked to it or names it. PM only reads your calendars unless you turn on editing for an account. For a no-sign-in option, use a calendar subscription (iCal) instead; subscriptions are always read-only. Tokens live only in your keychain.",
  },
  "settings-calendar-editing": {
    title: "Calendar editing",
    body: "Lets PM create events on this Google account's calendars, repeating ones included; change, move and delete the events you can edit there (repeating ones and ones with guests included, and on calendars shared with you that you can edit); put events you organise on another of this account's calendars that you own; reply to invitations, change your own settings on them or remove them; and change what Google allows on birthdays and events Gmail added. Turning it on asks Google for permission: Google lists two things, seeing your calendars and changing their events, and editing needs both ticked. 'Turn off editing' stops PM using that permission straight away, without asking Google, and turning it back on is just as quick. Google keeps the permission until you disconnect the account here (or, while Drive or backups still use the account, until you remove PM at myaccount.google.com/permissions). Connecting the account again asks for reading only, so it turns editing off.",
  },
  "settings-calendar-microsoft": {
    title: "Outlook Calendar",
    body: "Read-only Microsoft sign-in with your own app registration — the same one OneDrive uses, so there's nothing extra to set up if you've connected that. Once connected, pick which calendars to mirror so PM can show your agenda, answer schedule questions in chat, and flip a project to 'Due soon' when a one-off event is linked to it or names it. Tokens live only in your keychain.",
  },
  "settings-drive": {
    title: "Google Drive",
    body: "Index your Google Drive (read-only) so PM can find and answer from your files. Everything is 'index-only': PM reads each file's full contents to build its search index, but stores only that index plus a short summary — never a copy of the file, which stays in Drive and is fetched when you open it. Connect more than one account; each syncs independently. Tokens live only in your keychain.",
  },
  "settings-drive-firstsync": {
    title: "First sync",
    body: "The first sync walks your whole Drive and indexes every file it can read, so it can take a while and use bandwidth on a large Drive. After that, syncing only fetches what changed since last time. Files deleted in Drive are kept findable but marked 'source missing' — never silently dropped.",
  },
  "settings-drive-shared": {
    title: "Shared drives & scope",
    body: "Choose what each account indexes. Your personal My Drive is indexed whole by default. Shared drives (Team Drives) are opt-in and folder-scoped by default — pick the folders you want (everything inside is indexed) or switch to the entire drive. Saving re-syncs: newly-in-scope files get indexed, and files that fall out of scope are kept findable but marked 'source missing'. Still index-only — the files stay in Drive. PM re-checks Drive when you open it and every 15 minutes after that, so files added to an indexed folder appear on their own; Sync now is there for when you don't want to wait. 'Shared with me' is the one exception — Google offers no change feed for it, so it has to be re-listed in full and that runs about once an hour instead. Under 'Shared with me', the contents of anything you've chosen are re-checked on each sync, but an item somebody shares with you later is only picked up automatically if you've chosen 'Everything' — otherwise open this list again and tick it. If someone stops sharing something, its files are kept findable and marked 'source missing' on the next sync. A shared drive this account can't open any more keeps its row, so you can untick it; until then its files stay findable and read as unreachable, and everything else in the account syncs as usual.",
  },
  "settings-drive-report": {
    title: "Sync results",
    body: "A summary of the last sync: how many files were indexed, updated, or removed, plus any that couldn't be indexed and why (an unsupported file type, or a fetch error). Files that couldn't be read are simply skipped — nothing is lost, and they don't block the rest. Indexed files become searchable and show up in Documents. If you stopped the sync early, everything indexed so far is kept; sync again to finish the rest.",
  },
  "settings-onedrive": {
    title: "OneDrive",
    body: "Index your OneDrive (read-only) so PM can find and answer from those files. It's index-only: PM reads each file's full contents to build its search index, but stores only that index plus a short summary — never a copy of the file, which stays in OneDrive and is fetched when you open it. Connect more than one account; each syncs on its own. Tokens live only in your keychain.",
  },
  "settings-onedrive-firstsync": {
    title: "First sync",
    body: "The first sync walks your whole OneDrive and indexes every file it can read, so on a large drive it takes a while and uses some bandwidth. After that it only fetches what changed. Files deleted in OneDrive are kept findable but marked 'source missing' — never silently dropped.",
  },
  "settings-onedrive-scope": {
    title: "What OneDrive indexes",
    body: "Choose which folders an account indexes. By default the whole drive is in scope; narrow it to specific folders (everything inside a chosen folder is indexed). Saving re-syncs — newly in-scope files get indexed, and files that fall out of scope are kept findable but marked 'source missing'. Still index-only: the files stay in OneDrive.",
  },
  "settings-onedrive-report": {
    title: "Sync results",
    body: "A summary of the last OneDrive sync — indexed, updated and removed counts, plus anything that couldn't be indexed and why. Unreadable files are skipped, not lost, and don't hold up the rest. Stop early and everything indexed so far is kept; sync again to finish.",
  },
  "settings-local-folders": {
    title: "Folders on this device",
    body: "Point PM at folders on your own computer and it indexes the documents inside them, so their contents turn up in search alongside your cloud sources. Nothing is copied — PM only reads each file to index it, and watches the folder to stay current as files change. Each folder shows what it's indexed and when; removing a folder just stops the watching, and what's already indexed stays findable. PM won't add a folder that is inside one it already watches, or that contains one, because the files in both would come in twice. The exception is a folder PM always skips, such as a hidden one: you can add that on its own. A subfolder you have unticked doesn't count, because you can tick it again.",
  },
  "settings-local-report": {
    title: "Folder sync results",
    body: "A summary of the last folder scan — how many files were indexed, updated, or dropped, and any that couldn't be read (an unsupported type, or a permission error). Skipped files don't block the rest; sync again to retry. Files removed on disk are kept findable but marked 'source missing'.",
  },
  "chat-queue": {
    title: "Messages waiting to send",
    body: "You can carry on typing while PM is still answering — press Enter and your message waits its turn instead of interrupting. PM sends them one at a time and only starts the next once the previous answer is finished, because a conversation has to alternate: your message, PM's reply, your message. Up to three can wait at once. Click one to edit it before it goes — while you're editing, PM holds off sending so it can never fire the half-fixed version — or take it back with the × if the answer you were waiting for made it unnecessary. If a message fails to send, PM stops there rather than sending the rest on top of a broken turn — nothing is lost or reordered, and you can try again. Queued messages aren't kept if you close PM or switch to a different chat: they were written for the conversation you were in.",
  },
  "documents-duplicates": {
    title: "Checking for duplicates",
    body: "Looks for documents that appear twice — the same file imported more than once, or one you hold locally that also lives in a connected account. PM compares what is inside a document, never what it is called, so a renamed copy still matches and two files sharing a name but not their contents do not. It checks in the background after any sync or import that actually brought something new in, so the number on the button is usually already the answer; 'Check the whole library' compares everything against everything, which takes longer on a big library. Each pair says why PM flagged it: 'start identically' is a fact about the text, 'read very alike' is a judgement with a threshold behind it. Open either document to check before you act. 'Remove this one' names the document it removes and leaves the other alone; for something in a connected account, PM drops only its own pointer and never touches the file at the provider. One kind of duplicate never reaches this list: when the same file in a connected account can be reached two ways — you own it and someone also shared it with you, say — PM knows they are one file and keeps it as one document that lives in two places, which you can see under the document itself.",
  },
  "settings-data": {
    title: "Your data",
    body: "Everything you keep in PM lives in one folder, named above the buttons so you can see exactly where 'Open data folder' will take you. It holds your documents and chats as Markdown files, plus PM's encrypted database (settings, pinboard, projects, chats, and the search index). On a vault that is private to this device the Markdown files are not encrypted unless you turn on 'Encrypt your files too', so any tool can read them; your computer's disk encryption (BitLocker on Windows, FileVault on macOS, LUKS on Linux) protects them when it is off. A shared vault with a passphrase always encrypts them. If you have moved or joined a vault, PM also names its own settings folder on this account separately — they are genuinely two places, and backing up the wrong one is the mistake worth avoiding. 'Wipe deleted data', on unless you turn it off, writes over what you delete from PM's database. 'Export' lets you choose how much to take (everything, or just your documents) and in what form: plain means readable Markdown, with PM's store still encrypted inside the archive; encrypted writes the same .pmbackup file a backup does, which needs a passphrase to open and restores anywhere.",
  },
  // Help mode highlighted the most destructive surface in Settings and then showed nothing on hover
  // — the one place where "what does this actually do?" most deserves an answer.
  "settings-remove-data": {
    title: "Remove PM data",
    body: "Erases what PM has put on this machine, in the classes you tick. 'Downloaded components' is safe — the Python engine, the OCR add-on, and the downloaded search and OCR models all re-download on next use. Two of the others are not: your vault and database ARE your documents, chats, and projects, and removing your keychain secrets takes the key to the encrypted store along with your API key and every sign-in, so the vault becomes unopenable without them. Tick everything and PM removes itself entirely. Nothing here is recoverable afterwards — take a backup first if you're unsure. Your existing backups are never touched; remove those at their source.",
  },
  "settings-vault": {
    title: "Vault mode",
    body: "Whether this vault is private to this device or shared. A private vault is tied to this device's keychain — zero friction, nothing to remember, and what almost everyone wants. Its database is encrypted, but the Markdown files of your documents and chats are plain text that any tool can read, unless you turn on 'Encrypt your files too'. Sharing protects it with a passphrase instead and moves it where other Windows accounts on this PC can reach it, so the same documents, chats, and projects open from each account (one writes at a time; PM hands over cleanly). The passphrase is the only way in and can't be recovered, so keep it safe. A shared vault always encrypts your Markdown at rest, and you can copy it to another machine and open it there with the same passphrase. Setting one up is Windows-only: on macOS and Linux PM can open a shared vault that already exists, but it can't discover the other accounts on the machine or grant them access, so it can't create one for you.",
  },
  "settings-vault-files": {
    title: "Encrypt your files too",
    body: "PM's database is always encrypted. This does the same for the files beside it: your documents, chats and saved photos. It's off unless you turn it on. PM works at the same speed and never asks for a password, because the key sits in this computer's keychain. What you give up is that other tools, such as a text editor or a search on your computer, can no longer read the files. If the keychain is ever lost, only a PM backup brings them back. Turn it off at any time and they're plain Markdown again; 'Export' gives you plain copies either way.",
  },
  "settings-vault-share": {
    title: "Share with other accounts",
    body: "A short guided flow: pick a passphrase, PM moves the vault to a spot every account on this PC can reach, and you choose which accounts may open it. When they next launch PM on their account, it offers this vault by name — they join with just the passphrase. Their AI key and cloud sign-ins stay their own; each person reconnects those as themselves.",
  },
  "settings-vault-join": {
    title: "Open an existing shared vault",
    body: "Point PM at a shared vault folder on this PC (or a vault copied from another machine) and open it with its passphrase. PM switches to that vault; whatever you were using stays on disk, set aside, and you can go back to it any time. If PM can't reach the folder, the vault's owner needs to give your account access to it first (on Windows, under Manage sharing).",
  },
  "settings-backup": {
    title: "Encrypted backup",
    body: "Beyond a one-off backup, PM can run them on a schedule and keep the last few for you. Scheduled backups only fire when it's safe and unobtrusive — PM unlocked and idle for a few minutes, a passphrase set, and nothing else syncing. Point it at more than one place (Proton Drive, Google Drive, and a folder or a USB drive) and each backup is packed once and copied to all of them; a destination that can't be reached right then is tried again at the next run, and a line at the top of PM says which one was missed and why. A drive that wasn't connected doesn't wait that long: PM backs up to it once it's back. And if only your folder got a backup, PM keeps trying Proton Drive and Google Drive until one of them has it too. Proton Drive needs Proton's own proton-drive tool; its version shows under Proton Drive, and if it stops working while your connection is fine, get the newest one from Proton. Older backups beyond the number you keep are removed automatically: Proton Drive and Google Drive put them in their trash, and in a folder they are deleted for good.",
  },
  "settings-backup-folder": {
    title: "Backups in a folder or on a USB drive",
    body: "Choose a folder and PM saves the same encrypted backups there, on your schedule or when you press Back up now. A folder on the same disk as PM doesn't protect you if that disk fails; a USB drive you put away does. If the drive isn't connected when an automatic backup is due, PM backs up to it once it's back. PM leaves a small file of its own in the folder, .pm-backup-folder, with a random number and nothing about you: that is how it tells your drive from another one at the same place, and without it PM saves nothing there until you choose the folder again. Of your backups in there PM only ever deletes this vault's own, the oldest ones beyond the number you keep, and those are gone for good: a folder has no trash. Whoever has the drive can see a backup's name and size, but can't open it without your backup passphrase. The choice is for this computer only, so it isn't in your backups. Stop using this folder makes PM forget it, and the backups in it stay. The small file stays too, because another vault or computer may know the folder by it; once no PM backs up there any more, you can delete it yourself.",
  },
  "settings-backup-mod-data": {
    title: "Mods in your backups",
    body: "Mods are small add-ons made by other people. What a mod saves in PM (a board or notes it keeps, for example) goes into your backups unless you turn this off; then a restore brings the mod back empty. The one exception is the Pinboard: if your board moved into it from PM, a backup taken with this off still holds the board as it was when it moved, and a restore puts that board back into the Pinboard if it is installed (later edits are not in it). A mod's passwords and API keys, and any app you've connected, are never saved in a backup or an export, whatever this says: after a restore you enter them again.",
  },
  "settings-license": {
    title: "License",
    body: "PM is free and open-source software under the GNU AGPL v3 — you're free to use, study, share, and modify it, and any networked version must offer its source. The link opens the full project source on GitHub.",
  },
  "settings-developer": {
    title: "Developer mode",
    body: "A plainly-labelled switch for technical and curious users. When on, it adds a read-only Dev tab and shows PM's internals in place — raw rows, ids, and confidence values — so a problem is diagnosable where it happens; those never change your data. It also allows unsigned mods — installing a mod file nobody has signed, and loading a test mod from a folder — so it belongs to this computer only: a restored backup or a shared vault never turns it on elsewhere, and turning it off pauses every unsigned mod until it's on again. It's independent of the density preset and off by default. 'Build' shows whether this is a dev or release build; 'runtime' is your toggle. While it's on, the sections below show what mod makers need to know, straight from PM.",
  },
  "settings-developer-api": {
    title: "API version",
    body: "The version of the mod API this PM serves, and how long older mods keep working: a mod built for an older version in the window still runs, marked 'built for an older PM'. Experimental methods are outside the freeze and may change in any minor version, so don't build anything lasting on them yet.",
  },
  "settings-developer-endpoints": {
    title: "Endpoints",
    body: "Everything a mod can ask PM for, and everything PM can tell a mod, with the permission each needs and the version it arrived, was deprecated or was removed in. It is read from PM's own table, so it can't differ from what PM actually does.",
  },
  "settings-developer-limits": {
    title: "Limits",
    body: "The fixed limits PM puts on every mod: how many calls a second, how big a call or an answer may be, how much a mod may store and how fast it may grow it, and how many events can be waiting for a mod that is slow. They are set when PM is built and the same for every mod.",
  },
  "settings-developer-running": {
    title: "Running now",
    body: "Whether PM's web engine is sealed (a mod's frame can't reach the network on its own) and, if not, why; how many connections the engine has refused since PM started; and each open mod frame with how many events PM sent it, how many it acknowledged and how many were dropped because it fell behind. 'Refresh' reads it again.",
  },
  "settings-developer-testmods": {
    title: "Load a test mod",
    body: "Try a mod straight from an unpacked folder while you build it. PM reads the folder where it is and never copies or changes it, shows the screen for a mod nobody has checked, and loads it once you type its id. It reloads when you save, lasts until PM restarts or developer mode goes off, and is left out of backups. 'Reload' reads the folder again, 'Unload' ends it now. A packed .pmmod file installs from the Mods tab.",
  },
  "settings-developer-testkeys": {
    title: "Test keys",
    body: "The keys of the test mods you have loaded, typed into PM's own field so a mod you are building can try a service with a real key. It is the same field the Mods tab shows for an installed mod: the key goes to PM, which sends it only to the site and header the mod's manifest names, and the mod never sees it. A test key goes when the test mod is unloaded, when PM restarts or when developer mode goes off, and is left out of backups.",
  },

  // Developer mode (issue #78) — read-only inspection
  "dev-system": {
    title: "System & build",
    body: "The running app version, this store's schema migration level, the embedder and its vector dimension, whether reranking is on, the splitter version, and the document engine's status. A quick health read of the running vault.",
  },
  "dev-counts": {
    title: "Table counts",
    body: "Row counts across the store — documents, chunks, the vector and keyword indexes, entities, preferences, and more. The fastest way to confirm the index is populated and nothing is empty that shouldn't be.",
  },
  "dev-tables": {
    title: "Raw table browser",
    body: "Browse the store's tables, newest rows first. Only an allow-listed set of columns is shown; personal or large fields (chat bodies, document text) are truncated or shown as a length, and the settings grab-bag hides all but a few operational values — so the browser stays a safe, read-only window.",
  },
  "dev-flights": {
    title: "Travel check: flights in your calendar",
    body: 'Counts of what your mirrored Google events say about flights, for the last and next 365 days: how many Gmail added, how many carry start and end time zones, how many say "flight", and how many each flight rule accepts, with the flights found from 30 days ago to 30 days ahead (rule, cities and times). No titles, places or guests are read out. Recent counts are the ones to trust: older events get their time zones only when Google changes them.',
  },
  "dev-corrections": {
    title: "Corrections log",
    body: "Every change you've made to a proposed project, tag, or importance — the raw signal PM learns your filing habits from. Shown as before → after with the document and when.",
  },
  "dev-retrieval": {
    title: "Retrieval explain",
    body: "Type a query and PM runs it through the same hybrid retriever that grounds chat, then shows why each chunk ranked: its vector distance, keyword rank, fused score, recency decay, and reranker score. Read-only — chunk text is a short truncated preview and nothing is changed. Use it to confirm the index returns the right passages and to see what reranking does.",
  },
  "dev-sandbox": {
    title: "Sidecar sandbox",
    body: "The document engine parses your files in a background helper. On Windows (an AppContainer), macOS (sandbox-exec) and Linux (Landlock + seccomp) that helper runs inside a locked-down OS sandbox with no network access, able to read only a handful of folders (the engine's own files and one file at a time as it's processed) — so a malicious file can't reach the internet or your vault. This panel shows whether that confinement is active. If it couldn't be fully set up the engine still runs — either 'degraded' (some protection, e.g. network blocked but files not, on an older Linux kernel) or fully unconfined — and the reason is shown here with a diagnostic code like SBX-2104, SBX-3101 or SBX-4105. If you report a problem, include that code — it points us at the exact spot; the full list is in ERROR_CODES.md in the GitHub repo. In a development build, the network self-test button asks the helper to try one outbound connection and a DNS lookup, and confirms both are blocked.",
  },
  "dev-calendar": {
    title: "Calendar sync state",
    body: "Developer-mode read-out of the calendar connector's state: how many feeds/calendars are connected, whether Google OAuth is configured and connected, the sync window, and when it last synced. Tokens and feed URLs live in your keychain and are never shown here.",
  },

  // Focus view & projects (Step 5)
  "focus-header": {
    title: "Focus",
    body: "Your home screen. It gathers every active project onto one page so you can see the whole picture at a glance and pick the one thing to do next, instead of holding it all in your head.",
  },
  "focus-cards": {
    title: "Your projects",
    body: "Every active project. By default they're sorted with the most pressing first; use the Sort control to reorder by deadline, priority, size, or most-recent activity, and the ↑/↓ button to reverse it. Each row carries one status that answers 'should I look at this now?'. Hover a project, its status, or its Triage panel for more.",
  },
  "focus-sort": {
    title: "Sort your projects",
    body: "Reorder the list. Smart (the default) puts projects that are due soon first, soonest date first. Otherwise it goes by priority. Between two of the same priority, one with a linked meeting today or tomorrow comes first, then the one you worked on last. Or sort by Deadline (the nearest milestone), Priority (the level you set in Triage), Size, or Recent active (when you last touched the project — including chatting in it or editing its milestones). The ↑/↓ button flips between ascending and descending; your choice is remembered on this device.",
  },
  "focus-briefing": {
    title: "Today's briefing",
    body: "A short, AI-written summary of where to focus today — drawn from your tasks for today and the next few days, your deadlines, this week's calendar (minus the calendars you've set to quiet and the events you've declined), quick wins, and anything that's gone quiet. It rewrites itself when any of those change, and checks at least hourly; hit Refresh to rebuild it now. On a day with nothing to brief on it simply says so and suggests a break, which needs no AI at all.",
  },
  "focus-today": {
    title: "Today's tasks",
    body: "The Agenda's Today list, here on Focus: tasks planned for today or due today, work that rolled over from an earlier day, and milestones due today or late. Tick the box to move a task on (to do, doing, done), click a title to edit it, and use + New task to add one for today. It's built from the Runway's Today column and uses this computer's day, as the Runway does, so the two agree (a task planned over one of your windows that's running today also shows here).",
  },
  "focus-suggest": {
    title: "Suggest attributes",
    body: "Asks the AI to propose a size, a blocker, and (if your documents mention one) a deadline for each project. Nothing is applied until you confirm it in a project's Triage panel — AI proposes, you decide.",
  },
  "focus-box": {
    title: "Say what you mean",
    body: "One box that reads your plain words and does the right thing: tell it something's handled ('the deck is done') and it ticks that item off; say how you want to be nudged ('stop reminding me so early') and it saves that as a lasting preference; or ask a question and it opens a chat to answer. No menus, no picking the right item first. Anything that would cross something off asks you to confirm, so nothing changes by accident.",
  },
  "focus-box-input": {
    title: "Type here",
    body: "Write in plain language and press Enter. PM works out whether you're marking something done, setting a preference, or asking — you don't choose a mode. A suggestion you haven't confirmed waits for you, and survives switching tabs and back.",
  },
  "focus-agenda": {
    title: "Upcoming",
    body: "Your next events from the calendars you connected, read-only. PM also uses these to answer schedule questions in chat. A project with no milestones is 'Due soon' when a one-off event in the next week is linked to it, or names it in its title; open an event to say which project it's for. Connect or sync in Settings → Connectors.",
  },
  "focus-card": {
    title: "Project",
    body: "One project and its current status. The line beneath shows what drives that status — document count, priority, size, the nearest milestone, blocker, last activity. A 📅 line names its next linked meeting, or the event its status goes by. Click the name to open it; click Triage to set its attributes. Right-click a card (Shift+F10) for Open, Triage, Archive, Merge into… and Delete…, which still ask you to type the name.",
  },
  "focus-status-badge": {
    title: "Status",
    body: "The one thing this project is telling you. Due soon = a deadline is near. Quick win = small enough to finish fast. Take a look = it's gone quiet. Blocked = waiting on another project. On track = nothing needed now. A project due within seven days that nothing has happened on for seven or more also says how long nothing has moved.",
  },
  "focus-triage": {
    title: "Triage a project",
    body: "Set a size (a 'quick' project becomes a Quick win), a priority (High/Medium/Low — or Auto, which shows no tag), or a blocker (drives Blocked), and add milestones — the project's deadlines. Priority is yours to set: it's no longer guessed from your documents, and you can sort the focus list by it. If the AI suggested values, 'Use it' fills the form so you can confirm or tweak before saving. If a project turns out to have always belonged to another one, 'Merge into…' moves everything across and deletes the source.",
  },
  "project-milestones": {
    title: "Milestones",
    body: "A project's deadlines — a pitch, a presentation, an internal due date — each with a name and a date. Set how far along each one is with its progress menu; at Done it gets a line through it. The nearest one that isn't done drives the 'Due soon' status; finish it and the next takes over. Reorder with the arrows, remove with ×, which asks first. A milestone linked to a calendar event (📅) takes its date from that event; Unlink, which asks too, makes the date yours to edit. Right-click a milestone (Shift+F10 on its buttons) for the same.",
  },
  "project-meetings": {
    title: "Meetings",
    body: "Upcoming events linked to this project, soonest first; a repeating one shows its next date. Open one for its details, where you can change its project or take it off. Under Might belong here are events in the next three weeks whose title names this project: Link keeps one, and Not this project stops PM suggesting a project for it. PM alone keeps these links, so nothing changes in your calendar.",
  },
  "project-resize": {
    title: "Resize the panel",
    body: "Drag this edge to make the side panel wider or narrower. The width is a share of the window, so it stays in proportion as you resize the app, and it's remembered on this device.",
  },
  "project-sidebar": {
    title: "Project panel",
    body: "Everything about the open project, on the right: its milestones, tasks and meetings on top and its filed documents below, over a chat that draws on just this project. Drag the left edge to widen it, and the divider between the top and the files to change their split.",
  },
  "project-milestones-panel": {
    title: "This project's milestones",
    body: "The project's deadlines and tasks, editable in place. Add a milestone, date it, set its progress, reorder, or unlink one that takes its date from a calendar event; the nearest one that isn't done drives the project's 'Due soon' status. Under it, this project's tasks. Drag the divider below to give this panel more or less room against the files list.",
  },
  "project-split": {
    title: "Resize milestones and tasks vs files",
    body: "Drag to change how the panel is split between the milestones and tasks (top) and the files (bottom). The ratio is remembered on this device, so the panel opens the way you left it.",
  },
  "project-tasks": {
    title: "This project's tasks",
    body: "The to-dos linked to this project, the same tasks you see on the pinboard and the Calendar's Runway. Type one and press Enter to add it, with a deadline if you like; More… opens everything. Tick the box to go from to do, to doing, to done. Click a title to read why it matters, and ✎ to change anything: when you plan to do it, a deadline that's firm or one to aim for (or one that follows a milestone or a calendar event), the lane, a stack that groups it with the other steps of one job, or park it for later. Done and parked tasks fold away at the bottom. Deleting the project keeps its tasks, without a project. Right-click a task (Shift+F10 on its buttons) for the same choices, and Delete task…, which asks first.",
  },
  "project-chat": {
    title: "Project chat",
    body: "A chat that only draws on this project's documents, so the rest of your knowledge falls away while you focus. Ask anything about just this project.",
  },
  "project-files": {
    title: "Project files",
    body: "Every document in this project — the ones filed here plus any linked in from elsewhere, marked Linked with their own primary project. This is the grounding the scoped chat answers from. Right-click a file (Shift+F10 on its row) to open it, copy its title or delete it.",
  },
};

/** Provided by App; toggled from Settings. */
export interface HelpState {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}

export const HelpContext = createContext<HelpState>({
  enabled: false,
  setEnabled: () => {},
});

export const useHelp = () => useContext(HelpContext);
