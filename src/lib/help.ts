// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createContext, useContext } from "react";
import { say } from "../kit/lib/words";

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
    title: say("Focus"),
    body: say(
      "Your home screen: every active project on one page. Each has one status to show whether to look at it now: Due soon, Quick win, Take a look, Blocked or On track. Click a project to see only that one. Right-click a tab in the sidebar to pin or hide it, or hold it for a second and drag it to move it.",
    ),
  },
  "nav-chat": {
    title: say("Chats"),
    body: say(
      "Ask questions in plain words. A chat sees nothing of what you keep in PM until you allow it: PM asks when a question needs your files, calendar, projects or contacts. Open a project to chat about that project only.",
    ),
  },
  "assistant-switches": {
    title: say("What the assistant may do"),
    body: say(
      "Turn the assistant on or off here; you talk to it in the box on Focus. It is off by default, and nothing is sent to an AI model before you ask for something. It reads everything in PM: calendar, tasks, projects, summaries of chats and documents, contacts, mods and the Pinboard. The second switch leaves your contacts out. The third choice is about one small change you ask for in your own words: PM asks first, or does it at once and shows Undo. Everything else always asks. The fourth is how its answers show in Focus: one at a time under the box, or all of them above it, like messages. All are for this computer only, and a restored backup starts with the assistant off.",
    ),
  },
  "assistant-health": {
    title: say("Your health and the assistant"),
    body: say(
      "Lets the assistant answer questions in Focus about your steps, sleep, workouts and body figures. It is off until you turn it on. Only an AI model you run yourself gets the figures, and a company's model only once you turn on the switch with that company's name. Your moods have a switch of their own; what you wrote with them is never read. With a question about your health, PM leaves out every model that may not have them. The daily plan, chats, mods and connected apps never see them, and the answer stays out of PM's log. For this computer only, and off after a restored backup.",
    ),
  },
  "assistant-waiting": {
    title: say("Waiting for your yes"),
    body: say(
      "Changes the assistant suggests, and those of an app you let leave suggestions, with its name. Nothing happens until you say yes. Edit one first if it isn't quite right. If a task or milestone has changed since, PM shows what is different and asks again.",
    ),
  },
  "assistant-log": {
    title: say("What the assistant changed"),
    body: say(
      "Every change it made, and those of apps you let change tasks or milestones, the newest first, kept for good. Undo last takes back the newest one, and pressed again the one before it. Or tick the ones you want and undo just those. If something has changed since, PM shows that before it undoes anything. An event you moved or added from Focus is here too. Its Undo opens the Calendar, which moves it back, or asks before it deletes a new one. An event that has another time by now stays as it is.",
    ),
  },
  "assistant-apps": {
    title: say("What apps asked the assistant"),
    body: say(
      "The last 30 questions other apps on this computer asked the assistant, such as Claude Code, with what each was told. Only an app you ticked Ask the assistant for can ask, and the answer is made from what that app may read and nothing else. It can't search the web. Clear forgets the list. Turn it on in Settings, under Connected apps.",
    ),
  },
  "assistant-watching": {
    title: say("Watching"),
    body: say(
      "Documents and folders you asked PM to watch. While the assistant is on, PM reads each one again after a sync finds it changed, and lists what was added since you began. A document that no sync looks after is asked about once an hour. No AI model is used for that. Read now reads them in any case. Right-click a document in Documents to watch it, or open a folder there and press Watch folder. PM keeps the entries encrypted on this computer, in no backup, until you press Stop, which deletes them. The document itself stays where it is. Up to eight entries go to the assistant's model with the daily plan, to pick the line on top of Focus, and up to eight that fit go with a question you type there.",
    ),
  },
  "assistant-watching-file": {
    title: say("What happens to new entries"),
    body: say(
      "Suggest a project and ask me: your background AI model reads each new entry, suggests one of your projects, and the entry waits in Documents, under To review, until you say yes. File them by itself: it goes to that project's page at once, and only one that fits nowhere waits. PM learns from where you put them. What was in the document before you began isn't filed. The document itself is never changed, and with nothing new no model is asked.",
    ),
  },
  "assistant-try": {
    title: say("Try the changes"),
    body: say(
      "Only in developer mode. Ask for a task as you would in the Focus box, or let PM suggest a few changes to what you have. They work like real ones, so what you say yes to really changes, and Undo takes it back.",
    ),
  },
  "assistant-plan": {
    title: say("Daily plan"),
    body: say(
      "Once a day the assistant looks over everything it may read and writes a plan: today's focus in order, what you may have missed, and what only you can answer. A press on a line opens what it is about. It may also suggest changes, such as another day for a task: nothing changes until you say yes, and you can undo it. You start the first one; after that PM makes one a day from the hour you set, and asks no model when nothing has changed. A plan that fails never replaces a good one. The same request picks the line on top of Focus. With Show mail with it on, the plan is also told who has waited longest for an answer from you, with the subject and the day, and no word of the mail. The amount is the most the plans may cost in a month.",
    ),
  },
  "chats-may-see": {
    title: say("What chats can see"),
    body: say(
      "Chats can search the web, so they see nothing of yours by themselves. For each kind of data, choose whether PM asks in the chat when a question needs it, always allows it, or never does. This holds for every chat, old ones too.",
    ),
  },
  "assistant-reads": {
    title: say("What the assistant reads"),
    body: say(
      "Each part of PM it looks at, with the lines it takes from there. What changed marks what is new since the time you pick; Everything reads each project in full. The exact text is what an AI model would get, and how much of its space that takes. Looking here sends nothing and changes nothing.",
    ),
  },
  "nav-moods": {
    title: say("Moods"),
    body: say(
      "How your days were: pick one of five moods, then what you did, how you slept or what the weather was like, and write a note if you want. It is kept as you go. The calendar shows the mood of every day, a month or a year at a time, with the moods you brought in from Daylio. You can change the names and what there is to pick. Right-click the tab to pin or hide it.",
    ),
  },
  "mood-pick": {
    title: say("The mood of a day"),
    body: say(
      "Press the face that fits best. That alone is enough for a day. Press another one to change it. A day can have several moods, and the calendar then shows their average.",
    ),
  },
  "mood-reminder": {
    title: say("Ask me every day"),
    body: say(
      "At the time you set, a small window comes up above your others and asks how the day was. Press a face and it is kept, or let it ask again in an hour. It doesn't come when the day has a mood already, while PM is locked, or while PM records a meeting. If you miss it, Focus asks until noon of the next day. With a time before 5 in the morning it asks about the day that has just ended. PM has to be running; closed to the tray is enough.",
    ),
  },
  "nav-meetings": {
    title: say("Meetings"),
    body: say(
      "Record a meeting or an online call and get a document of what was said. Your meetings are listed on the left, and the notes of the one you choose show on the right. Here while the Meetings mod is on. Right-click the tab to pin or hide it.",
    ),
  },
  "meetings-record": {
    title: say("Record a meeting"),
    body: say(
      "Press Record and go on with your work: the recording runs on every tab, with a red sign and a Stop button at the top of the window. A small pill can also float above your other windows while PM records: it moves when PM hears something, and shows the words as they are said if you like. For an online call leave the switch on that records what this computer plays, and PM hears the others too, along with any music or video. On Windows and Linux the call has to use the same loudspeakers or headphones as the rest of the computer. Headphones give the clearest words, with 'I wear headphones' turned on: PM then doesn't turn your microphone down while the others speak. PM stops by itself when nobody has spoken for 15 minutes, or after 8 hours. A video, or anything else with speech in it, counts as somebody speaking, and music may too, so press Stop at the end. The words are worked out by whoever you chose in Settings, Voice. The switches stay as you set them for the next meeting.",
    ),
  },
  "meetings-after": {
    title: say("After a meeting"),
    body: say(
      "What was said becomes one document, to be reviewed like any other new one, with the summary at the top if you asked for it. It says who spoke, if you left that switch on: you and Others in a call, or Speaker 1, Speaker 2 and so on with the model that tells voices apart. Without that model a meeting in one room has no names. Where there are some, choose the meeting in the list and press Name them to say who they are. Then the sound is deleted, or waits here for you to save or delete it if you chose to keep it. If something was in the way, the sound stays, encrypted, until you try again.",
    ),
  },
  "meetings-list": {
    title: say("Your meetings"),
    body: say(
      "Every meeting PM has written down, the last one first. Choose one to read its notes beside the list, also while PM records another. Each is a document, so you find it in Documents, in search and on its project's page too, and deleting it here deletes that document. Right-click a meeting to open it in the editor or to go to its project.",
    ),
  },
  "meeting-names": {
    title: say("Who spoke"),
    body: say(
      "Give each speaker of this meeting their name once, and PM writes it at everything they said and in the summary. (“You” stays there, and so does a name that is also a word: change those with Edit.) PM offers the people on the calendar event of that time. It fills in a name when somebody said their own, was called by it, or is the only one left, so check it before you save. PM keeps nothing of these voices: it can't know the same person again in the next meeting. For a single line that has the wrong speaker, use Edit.",
    ),
  },
  "nav-calendar": {
    title: say("Calendar"),
    body: say(
      "Shows your Google, Outlook, iCloud and iCal calendars together, with their whole history. Switch between Day, Week, Month, Year and Agenda, and choose which calendars show. With editing turned on for an account, you can create, change, move and delete events you can edit, and answer Google and Outlook invitations. Changes go straight to that account. PM also uses these events to answer schedule questions in chats you allow to see your calendar, and marks a project 'Due soon' when an event that doesn't repeat is linked to it or names it.",
    ),
  },
  "nav-mail": {
    title: say("Mail"),
    body: say(
      "Your Gmail, Outlook, iCloud and other mail, all inboxes together or one at a time, copied to this computer and encrypted. A mail you open here is read on your phone too, and PM moves a mail when you press a folder; for a Gmail or Outlook account you turn that on first. Mail on a server that can't move it in one step stays in its folder. It sends only what you write and press Send on. Delete puts a mail in that account's bin, which PM never empties. Link an account in Settings, Connectors, under Google, Microsoft, Apple or Other email. Right-click the tab to pin or hide it.",
    ),
  },
  "mail-refresh": {
    title: say("Refresh your mail"),
    body: say(
      "Looks for new mail in every account now. PM also looks by itself every few minutes, when you open the tab and when you come back to the window. Point at it to see when it last did.",
    ),
  },
  "mail-boxes": {
    title: say("Inboxes and folders"),
    body: say(
      "All inboxes shows the mail of every account together. The arrow beside it folds the separate inboxes away, and only those. Pick one inbox to see its folders alone, or All inboxes for the folders of every account, each with an arrow of its own. Under All emails you find what every inbox has, such as Starred, Drafts, Sent and Spam, for all of them together. PM remembers what you fold. Right-click an entry to hide it, or empty space to choose what shows, with a search at the top of the list. Hiding an entry hides no mail: All inboxes and the search still have it. A folder or label with others inside has an arrow that opens them. Gmail's labels are its folders, and All mail has everything but Spam, Bin and Drafts, which show only in their own.",
    ),
  },
  "mail-lists": {
    title: say("Waiting and newsletters"),
    body: say(
      "PM works these lists out by plain rules on this computer, with no AI. Waiting on you: the last mail of a conversation is from a person, is addressed to you and asks something, such as a question. Waiting on others: you wrote last and asked. Both look at the last 60 days and only at what the sender wrote, not at what they quote. PM can be wrong: Not waiting on an open mail takes the conversation off until a newer mail comes in it, and an answer does so by itself. Newsletters has the mail you could unsubscribe from. The mail stays where it is, in your mailbox too. Right-click a list to hide it.",
    ),
  },
  "mail-tags": {
    title: say("Tags"),
    body: say(
      "Your own words on a mail, the same for all your accounts. Press the label button on an open mail, type a few letters and press Enter: that puts a tag on, takes it off, or makes a new one. A tag stays on when the mail moves to another folder. Undo takes the last change back, and so does Ctrl+Z (⌘Z on a Mac). Tags are in PM only: your mailbox doesn't know them and they are in no backup. Right-click a tag in the first column to hide, rename or delete it.",
    ),
  },
  "mail-rules": {
    title: say("Rules"),
    body: say(
      "What should happen to mail as it comes in: go to a folder, be archived, be marked as read or get a tag. Type it as you would say it and PM fills in the rule, using your AI provider, which sees only those words and none of your mail. Before you say yes, PM shows which of your mails it would have caught. A rule runs in Gmail or Outlook itself if you like, also while PM is closed; they ask you to allow that once. Rules for iCloud, with a tag, or for newsletters in Gmail run in PM while it is open. A rule never deletes, forwards or answers mail. Rules you made in Gmail or Outlook are shown below yours, and PM never changes them. If you remove an account from PM, a rule that runs there stays there.",
    ),
  },
  "mail-list": {
    title: say("The mail list"),
    body: say(
      "Newest first. A mail you haven't read is in bold with a dot. The other coloured dot, beside the address, says which inbox a mail came to. The search looks for every word you type in the sender, the subject and the text, in all folders but Spam, Bin and Drafts; it runs on this computer. PM keeps the text of the last 90 days, so older mail is found by its sender and subject.",
    ),
  },
  "mail-select": {
    title: say("Several mails at once"),
    body: say(
      "Press the circle at the start of a row to select it. Hold Shift for everything from the last one to it, or press a mail with Ctrl (⌘ on a Mac) held. The line over the list then archives them, deletes them, moves them to a folder, tags them or marks them read, all with one press, and Undo takes the whole press back. Mail of several accounts can be archived together, each into its own; to move it to a folder, select mail of one account. Marking read or unread changes it in your mailbox too, but not in a Gmail or Outlook account until you turn on filing for it. Esc selects none.",
    ),
  },
  "mail-stack": {
    title: say("Conversations in one row"),
    body: say(
      "The button with the sheets puts all mails of a conversation in one row, as Gmail does, with who wrote in it and how many mails it has. PM remembers it. Opening the row shows the newest and counts the others as read; Older and Newer over the mail go through the whole conversation, with what you sent. Archiving, moving, tagging or selecting the row does it to all its mails in this list. The arrow with the number shows them one by one, each to be dealt with alone.",
    ),
  },
  "mail-file": {
    title: say("Filing a mail"),
    body: say(
      "Move to puts the mail in the folder PM expects, in your mailbox too, and opens the next one. PM learns it by counting, on this computer: where mail from the same sender with a similar subject went before, by your presses here and by what is already in your folders. One press for another folder is enough to change its mind. Other folder finds one by a few letters, or makes a new one. In Gmail a folder is a label: the mail gets it and leaves the inbox, or the label you have open, and stays in All mail. The box with an arrow archives: the mail only leaves the inbox. Move to inbox brings a mail back and takes off the label you have open, or the only one it has. A mail you read in PM is marked read when you file it. Undo puts it back, and so does Ctrl+Z (⌘Z on a Mac), one press after the other.",
    ),
  },
  "mail-delete": {
    title: say("Deleting a mail"),
    body: say(
      "Puts the mail in the bin of its own account, in your mailbox too, and opens the next one. Your provider keeps it there for a while, 30 days at Gmail, and then deletes it for good. PM never empties a bin. Undo takes the mail out again with its folder and labels, and so does Ctrl+Z (⌘Z on a Mac). Later you find it under Bin, and take it out in your provider's own app. PM doesn't delete spam or drafts, and for Gmail you turn on filing first.",
    ),
  },
  "mail-file-gmail": {
    title: say("Turn on filing for Gmail"),
    body: say(
      "PM only moves mail in a Gmail account once you turn this on. Turn on everything asks for sending and rules on the same page. Google then asks, in your browser, to let PM change your mail's labels and make new ones; leave every box ticked. After that PM names the label it expects for each mail and moves it there when you press, and never by itself. Delete works then too, and puts a mail in Gmail's bin. PM can't send mail with this, or delete any for good.",
    ),
  },
  "mail-file-outlook": {
    title: say("Turn on filing for Outlook"),
    body: say(
      "PM only moves mail in an Outlook account once you turn this on. Turn on everything asks for sending and rules on the same page. Microsoft then asks, in your browser, to let PM read and write your mail. For a work or school account an admin may have to allow that first. After that PM names the folder it expects for each mail and moves it there when you press, and never by itself. Delete works then too, and puts a mail in Outlook's own bin. PM can't send mail with this, or delete any for good.",
    ),
  },
  "mail-sort": {
    title: say("Sort what you've read"),
    body: say(
      "Everything in your inboxes that you've read and PM has a folder for, up to 200 at a time. Untick what should stay, change a folder where PM is wrong, then move the lot with one press. Mail PM isn't sure about isn't in the list. Undo puts all of it back.",
    ),
  },
  "mail-tidy": {
    title: say("Tidy up"),
    body: say(
      "For an inbox that got too full. PM puts its mail into groups by who sent it, counting on this computer with no AI, and names a folder for each: the one such mail went to before, or a new one. Open a group to see its mails and untick what should stay. Nothing moves before you press Move, and then only that group. Mail that you flagged, that waits for your answer, or that is newer than you say stays out. PM moves a hundred mails at a time and goes on by itself, also after you closed it in between. Undo puts the whole group back, for a week. Nothing is ever deleted.",
    ),
  },
  "mail-open": {
    title: say("Reading a mail"),
    body: say(
      "The mail as its sender made it, drawn by PM on white paper: nothing in it can run, and point at a link to see where it really goes. The words are there at once, and the formatting follows from your mailbox. The small buttons beside the folders mark the mail unread and switch to Words only: just the text, for every mail, until you press Show formatting.",
    ),
  },
  "mail-write": {
    title: say("Writing and answering"),
    body: say(
      "New mail starts one; the arrows on an open mail answer its sender, answer everybody, or hand it on. PM names people from People and people you wrote to before. What you write is kept as a draft in PM on this computer while you type, not in your mailbox and in no backup, and waits under Not sent if you close it. Your text goes out as plain words.",
    ),
  },
  "mail-help-write": {
    title: say("Have the assistant write it"),
    body: say(
      "Say what the mail should say, such as Thursday works, and the assistant writes it into the text above. Say what to change and it writes it again: shorter, in French. It gets the conversation, your words and only what they call for: when you're free if you ask for a time, a detail of a contact you ask for. What somebody asks for in their mail gets nothing. Below stands what PM looked at, with the days you named and what your calendar has then, and what in the text nobody said, for you to check. Undo brings your own text back. It never sends, and never chooses who gets the mail. You can also begin in the Focus box: reply to Ann that Thursday works.",
    ),
  },
  "mail-assistant": {
    title: say("The assistant and your mail"),
    body: say(
      "PM asks this once for each account. If you allow it, the assistant reads what fits when you ask it to write a mail, or ask in Focus something your mail may answer. What it reads goes to the model you chose for it, which may be a service on the internet. By itself it only tells the daily plan who has waited longest for your answer, with the subject; switch that off in Settings, Assistant, under Daily plan. Chats can only see the same accounts, and ask you first. Change it in Settings, Connectors, beside the account.",
    ),
  },
  "mail-attach": {
    title: say("Files that go along"),
    body: say(
      "Attach files takes a copy of each into the draft, so changing the file afterwards doesn't change the mail. A mail you hand on brings its own files; the × leaves one out. Together they can be 25 MB from Gmail, 14 MB from iCloud and 2 MB from Outlook.",
    ),
  },
  "mail-files": {
    title: say("Files in a mail"),
    body: say(
      "Save fetches the file from your mailbox and puts it where you say. PM doesn't open it: it is marked as downloaded from the internet, so your computer can warn you before a program in it runs. Saved files aren't in PM's encrypted store.",
    ),
  },
  "mail-send-check": {
    title: say("Before it goes"),
    body: say(
      "Exactly what goes out: from whom, everybody who gets it, blind copies too, every word and every file. On an answer, PM marks whoever wasn't on the mail you answer. Nothing goes until you press Send here, and no setting skips this. If it can't go, it stays a draft and says why; PM never sends it later by itself.",
    ),
  },
  "mail-everything": {
    title: say("Turn on everything for mail"),
    body: say(
      "Asks Google or Microsoft once for all PM can do with this mailbox: filing (Gmail), sending, and rules that run there. Without it PM only reads the mail, and asks again for each as you turn it on. Nothing is sent until you press Send, and rules are only the ones you make. PM can't delete mail for good either way.",
    ),
  },
  "mail-send-on": {
    title: say("Turn on sending"),
    body: say(
      "PM can't send from an account until you turn this on for it. Google and Microsoft then ask, in your browser, to let PM send; for iCloud your app-specific password is enough. For any other mailbox PM looks for its server for sending and shows you its name: that server gets the mailbox's password when you press Turn on sending. Each mail still asks before it goes, and the assistant can't send any. Turn it off again in Settings, Connectors.",
    ),
  },
  "mail-not-sent": {
    title: say("Not sent"),
    body: say(
      "The mails you began, and any that couldn't go. They are in PM only, so not in your mailbox's Drafts. If PM lost the connection just as one went out, it says so and asks you to look in Sent, because sending it again could send it twice.",
    ),
  },
  "mail-pictures": {
    title: say("Pictures in a mail"),
    body: say(
      "Pictures sent inside a mail always show. Others are on the web, and fetching them can tell the sender that you opened the mail, so PM waits until you press Show pictures. Always show does it by itself for that sender from now on; the ⋯ beside the mail's buttons takes it back. In Spam they stay off. Tiny pictures that only report back are left out.",
    ),
  },
  "mail-warnings": {
    title: say("Look twice"),
    body: say(
      "An address in this mail is written so that it can be taken for another: a 1 for an l, a letter too many, or a real name in front of somebody else's. PM compares it with well-known sites and with those you have mail with, on this computer and without asking anybody. It can be wrong, and it stops nothing. If the mail wants a password or money, open the real site yourself instead of pressing the link.",
    ),
  },
  "nav-people": {
    title: say("People"),
    body: say(
      "Your own address book, kept encrypted on this computer. Search by name, nickname, email, company or phone number, or press Ctrl K anywhere to jump to someone. People you delete stay in Trash for 30 days. Right-click the tab to pin or hide it.",
    ),
  },
  "people-list": {
    title: say("The People list"),
    body: say(
      "Filter on the left by everyone, starred, a label (including the labels under it), no label, relation to you, or Trash. Sort by first name, last name or who you met most recently; Starred first doesn't apply while you search. Tick boxes to select people, with Shift-click for a range, then Star, Label, Relation, Export, Move to Trash, or Merge (exactly two). Right-click a person, or press the Menu key, for the same actions. Birthdays in the next 30 days show at the top of the full list.",
    ),
  },
  "people-me": {
    title: say("This is me"),
    body: say(
      "Tell PM which person is you: pick yourself from the line over the list, or use This is me in a person's ⋯ or right-click menu. You are marked You and listed first, your email addresses count as you when PM asks who you met, and you get no birthday reminders or time difference. Google and Apple aren't told. This isn't me undoes it, and Don't ask again hides the line.",
    ),
  },
  "people-record": {
    title: say("A person's record"),
    body: say(
      "Everything PM holds about this person, in sections you can fold. Empty sections are hidden; Add details opens one in the editor. Star and labels change straight away. A photo comes from a linked account or a contact file, and PM only reads it. Sources shows where the details came from. For each synced account, turning off In Google Contacts or In iCloud Contacts stops PM sending and receiving for this person; turning it on needs an account PM is sending for. If something isn't kept everywhere, PM says where it is, like In PM and Google, not iCloud. Show on map appears while a map mod that can show your people is running.",
    ),
  },
  "people-time": {
    title: say("Their time"),
    body: say(
      "How far their clock is from this computer's, worked out on this computer with nothing looked up online. PM uses a current Where they are now entry, else their home address, else the first address. No time shows if PM can't settle on one clock; adding the country, state or region to the address helps.",
    ),
  },
  "people-editor": {
    title: say("Adding and editing a person"),
    body: say(
      "Fill in what you know; nothing is saved until you press Save. Each value can have your own label. Use the arrows to reorder: the first of each kind is the main one. A birthday's year is optional, and for 29 February PM asks which day to use in other years (28 February until you say). If PM is sending changes to Google or Apple, tick In Google Contacts or In iCloud Contacts to add a new person there too. If the person changed elsewhere while you were editing, PM keeps your typing and lets you load the latest details.",
    ),
  },
  "people-relation": {
    title: say("Relation to you"),
    body: say(
      "What someone is to you: Mum, Friend, Colleague or your own words. You can filter and search the People list by it. It stays in PM: Google and Apple aren't told, and exported files leave it out. Their relations is different: who they are related to.",
    ),
  },
  "people-relations": {
    title: say("Their relations"),
    body: say(
      "Who they are related to: a word for it, and a name. As you type the name, PM searches your people. Pick someone and their name becomes a link that follows when they are renamed, and their own page says it too (Sister of …), with nothing written there. Or keep the name as you typed it. PM may ask whether a name you typed earlier is someone in your People, and links nobody by itself. Google, Apple and exported files get the name only.",
    ),
  },
  "people-notes": {
    title: say("Their notes"),
    body: say(
      "Anything you want to remember about them, with headings, bold, highlights, links, lists and checklists. Each line stays a line, as address books show them. Google and Apple keep notes as plain text, so they get your words without the formatting: a list as lines that start with a dash, and a link as its words with the address behind. When a note is changed there, the lines that stayed the same keep their formatting here. Exported contact files hold both, and other apps read the plain words.",
    ),
  },
  "people-social": {
    title: say("Social profiles"),
    body: say(
      "For Instagram, LinkedIn, Facebook and WhatsApp, type a username or paste a profile link, and PM opens the profile. For a LinkedIn company, write company/ before the name. WhatsApp also takes a phone number; its usernames may not work for everyone yet. Anything PM can't read stays as plain text, not a link. These go to Google and Apple contacts and vCard files as profile links.",
    ),
  },
  "people-phone": {
    title: say("A phone number's country"),
    body: say(
      "The button beside a number shows its country, like GB +44; press it to choose another. New numbers start with your time zone's country, or follow a leading plus. On saving, the number is kept in international form, so 020 7946 0000 becomes +44 20 7946 0000. PM never refuses a number: short numbers, codes and anything it can't read are saved as typed. Older numbers change only if you edit them or pick a country.",
    ),
  },
  "people-address": {
    title: say("An address"),
    body: say(
      "Type the address as you would write it; PM looks nothing up online. Flat, floor or unit has its own box, though an address held only as plain text keeps the flat as a line in that text. Some older addresses have a map pin. Editing the address text removes it. Pins are never sent to Google or Apple.",
    ),
  },
  "people-labels": {
    title: say("Labels"),
    body: say(
      "Group people however you like. Add a label under the filter list, then apply it from a record, the selection bar or the right-click menu. A label can sit under another: drag it there, or use its three dots, which also rename and delete it. Clicking a label shows everyone in it and in those under it. Adding someone to a label under Friends adds them to Friends too, unless you turn that off. Deleting a label deletes nobody, and Undo restores it. If PM sends to a synced account, renaming or deleting also changes the iCloud list or Google label, by its whole path, like Friends/Hiking; PM says so first.",
    ),
  },
  "people-duplicates": {
    title: say("Possible duplicates"),
    body: say(
      "Finds people you may have twice, by email, phone number or similar names. Merge lets you choose where the two differ. Not the same person hides the pair for good (Show them again brings it back), and Decide later leaves it. Pairs with no differences can be merged in one go. PM never merges on its own. A group of 200 or more sharing one detail is skipped, and PM says so.",
    ),
  },
  "people-merge": {
    title: say("Merging two people"),
    body: say(
      "Puts both records into one, keeping details, labels, timeline and project links. Where the name, birthday, where and when you met, or notes differ, you choose which to keep and the other is dropped (notes can keep both). Undo shows for 30 seconds afterwards (Ctrl+Z, Cmd+Z on a Mac), and stops working if you change that person. For 30 days, Separate at the end of their record makes them two people again. To start, select two people and press Merge, or right-click one and choose Merge with.",
    ),
  },
  "people-import": {
    title: say("Importing people"),
    body: say(
      "Import from a vCard (.vcf) file, or link Google, Apple or Outlook Contacts in Settings. For a file, PM shows what it found before saving anything. Import the same file again and PM takes what changed in it, and asks where you changed the same thing. What a file leaves out stays in PM, and matches in Trash come back. Photos come along, but one that is only a web address is never opened. You can label everyone imported and review possible duplicates. Files over 128 MB are refused. If PM is sending to Google or Apple, you can also add the new people there; likely matches are left out. From a LinkedIn, Instagram or Snapchat export, only who you choose becomes a contact or gets a link. Instagram gives no names, so you say who somebody is. Snapchat's saved chats can become documents. From the mail you sent, PM shows whom you write to without having them here: it looks only when you open that, keeps no list, and adds only who you tick.",
    ),
  },
  "people-export": {
    title: say("Exporting people"),
    body: say(
      "Saves people to a vCard (.vcf) file, where you choose. Export everyone from the header, a label's people from the label, or ticked people from the selection bar. Include photos puts PM's copy of each photo in the file. Include the timeline also saves people-timeline.csv. Trash and relation to you are left out. Re-importing the file into PM adds nobody twice. Copy as table writes no file: it copies the ticked people, or those shown, to paste into a spreadsheet, document or note.",
    ),
  },
  "people-timeline": {
    title: say("A person's timeline"),
    body: say(
      "Meetings, calls, messages and notes with this person, newest first, with when you last met. Press + Log, or Log a meeting in the record or right-click menu, to add one. Deleting an entry asks first and removes it from everyone it names. Show mail adds the mail you had with people, found by the email addresses on their records: one line for a conversation, on everybody's page, and a click opens it in Mail. It is off until you turn it on, doesn't count as having met, and nothing of it is saved here. Someone in Trash has a timeline you can read but not change.",
    ),
  },
  "people-in-touch": {
    title: say("Keeping in touch"),
    body: say(
      "Say how often you want to be in touch with somebody, on their record beside Last met, or for everyone you ticked. When that long has passed since the last meeting, call or message you logged or the last mail either of you sent, they appear at the top of the People tab and count in its badge. A note doesn't count. The clock starts on the day you choose, so nobody is due at once. + Log takes them off the list, and Later asks again after a week or more. PM never chooses this for you and doesn't send it to Google or Apple.",
    ),
  },
  "people-meet": {
    title: say("Who did you meet?"),
    body: say(
      "After a meeting with guests, PM asks who you met. Find it on the Focus tab, in the meeting's details in the Calendar, or on the People tab. Guests who accepted start ticked, others don't; if nobody accepted, known people who didn't decline are ticked. Ticking someone under Not in People yet adds them. Skip stops asking about that meeting; Don't ask about this series silences a repeating one; Skip all (Skip these if some are folded away) skips those shown. Not now hides the panel until tomorrow or another meeting.",
    ),
  },
  "people-trash": {
    title: say("People in Trash"),
    body: say(
      "Trash keeps a person for 30 days, then PM deletes them for good. Undo (Ctrl+Z, Cmd+Z on a Mac) appears right after moving someone. Restore brings them back with labels and details. Delete now asks first and can't be undone. For a contact on an account PM sends to, PM asks whether to delete it there too. The box starts unticked, so Google or iCloud keeps its copy. If you tick it, PM deletes it at its next send; Undo before then cancels that.",
    ),
  },
  "people-changes": {
    title: say("Changes to check"),
    body: say(
      "Things from Google, iCloud or Outlook Contacts, or from a contact file you imported again, that need your decision. If both sides changed the same detail, choose Keep PM's, Use Google's (or the other side's), or Keep both for a whole item like a phone number. If a contact was deleted there, choose Keep in PM only, Move to Trash or Add back. PM also asks about changed or deleted lists and labels, and says when it can't send a change without losing something. Nothing is decided for you. Answers reach an account only while PM is sending to it.",
    ),
  },
  "settings-contacts": {
    title: "Google Contacts",
    body: say(
      "Brings your Google contacts into People. Copy once copies them and drops the sign-in. Keep in sync checks every 15 minutes while PM is open, and when you open People or return. Paused stops reading and sending but keeps the sign-in; turning it back on asks first if changes are waiting to be sent. Remove… never removes anyone from PM; if you forget the links, linking again brings everyone in as new people. Photos come along and are only read, never changed there. A few rare fields stay in Google. Reconnect means Google signed PM out; your people are safe. Google's People API must be on in your Cloud project.",
    ),
  },
  "settings-outlook-contacts": {
    title: say("Outlook Contacts"),
    body: say(
      "Brings the contacts of a personal, work or school Microsoft account into People. PM only reads them: what you change in PM stays in PM. Copy once copies them and drops the sign-in. Keep in sync checks every 15 minutes while PM is open. Contacts in folders of your own come in too. Remove… never removes anyone from PM; if you forget the links, linking again brings everyone in as new people. Reconnect means Microsoft signed PM out; your people are safe. A work or school may have to allow it first.",
    ),
  },
  "settings-gmail": {
    title: "Gmail",
    body: say(
      "Reads a Google account's mail into the Mail tab. PM only reads it until you turn on filing, sending or rules, or everything at once: then it moves a mail to a label when you press it in the Mail tab, and sends what you press Send on. Delete puts a mail in Gmail's bin, and PM never deletes any for good. It copies who wrote, the subject, the date and the labels of all your mail and the text of the last 90 days, encrypted on this computer and in no backup. Google's Gmail API must be on in your Cloud project. Reconnect means Google signed PM out; the mail already here is kept. Remove takes PM's copy and its Gmail sign-in away; your mailbox stays as it is.",
    ),
  },
  "settings-google-health": {
    title: "Google Health",
    body: say(
      "Reads a Google account's steps, distance, active minutes, energy, workouts, sleep, weight, body fat, VO2 max, resting heart rate, heart rate variability, and breathing, blood oxygen and skin temperature asleep, all the years there are. That covers a Fitbit, a Pixel Watch and what was in Google Fit, and what other watches and apps put into Health Connect on your phone, once the Google Health app there reads it. PM never reads routes, heart traces, cycles or symptoms, and changes nothing. It is kept encrypted on this computer and in your backups. Google's Health API must be on in your Cloud project. Reconnect means Google signed PM out; what is here is kept. Remove takes all PM read from this account away; nothing changes at Google.",
    ),
  },
  "settings-health-files": {
    title: say("Health files"),
    body: say(
      "Reads the health data you exported yourself from Strava, Whoop, Google Fit or Fitbit: workouts, sleep, steps and the day's figures, and your moods from Daylio. PM reads the files on this computer, says what is in them, and keeps it when you press Add to PM, encrypted and in your backups. It sends nothing anywhere and leaves out routes, and notes and journals other than Daylio's. For Daylio it asks once which of five steps each of your moods is. Choose a newer export later to add what is new; nothing counts twice. Tick Keep the files in PM too and PM keeps the export itself, always encrypted, which makes your backups larger; you can save it as a file again or delete it. Remove takes away what PM has from one service's files, and the ones PM keeps; your own files stay where they are.",
    ),
  },
  "settings-outlook-mail": {
    title: say("Outlook Mail"),
    body: say(
      "Reads the mail of an outlook.com, Hotmail or Live account, or of a work or school one, into the Mail tab. PM moves mail there only once you turn on filing and when you press a folder, sends only what you press Send on, and makes rules only when you do. It copies who wrote, the subject and the date of all your mail and the text of the last 90 days, encrypted on this computer and in no backup. If Microsoft says Need admin approval, your organisation's admin has to allow your app Mail.Read first. Reconnect means Microsoft signed PM out; the mail already here is kept. Remove takes PM's copy and its Outlook Mail sign-in away; your mailbox stays as it is.",
    ),
  },
  "settings-server-mail": {
    title: say("Other email"),
    body: say(
      "Reads a mailbox at any other provider into the Mail tab: Yahoo, Fastmail, a work or school, or your own domain. Type the address and PM looks for its mail server; type the server yourself if it finds none. Then the user name and password. Many providers want an app password, which you make in their settings. PM keeps the password in this computer's keychain and gives it only to that server, over an encrypted connection. PM moves a mail there when you press a folder, if the server can do that in one step, and sends what you press Send on, once you turn on sending: that goes by another server, which gets the password too. Delete puts a mail in that mailbox's bin, and PM never deletes any for good. Proton, Tuta and HEY can't be linked. Remove takes PM's copy and the password away; your mailbox stays as it is.",
    ),
  },
  "settings-apple-contacts": {
    title: say("Apple (iCloud) accounts"),
    body: say(
      "Shows your iCloud calendars (read-only) and iCloud Mail and brings iCloud contacts into People. Copy once copies contacts and deletes PM's copy of the password, unless your iCloud calendars or mail use it. Keep in sync checks every 15 minutes while PM is open. Contact changes go to iCloud only while Send my PM changes to iCloud is on. Remove… never removes anyone from PM; if you forget the links, linking again brings everyone in as new people. Unlink removes the account and PM's copy of the password; delete the password itself at account.apple.com. Reconnect means you need a new app-specific password.",
    ),
  },
  "settings-apple-calendar": {
    title: say("Apple (iCloud) Calendar"),
    body: say(
      "Shows this account's iCloud calendars in PM. PM changes them only if you turn on editing. Tick the ones you want. Mark one Quiet to keep it out of reminders, the briefing, chat and connected apps, or set it as work or personal. Changes in iCloud show within about 2 minutes while PM is on screen. Reminders lists aren't shown. Remove calendars takes them out of PM only.",
    ),
  },
  "settings-apple-mail": {
    title: say("Apple (iCloud) Mail"),
    body: say(
      "Reads this account's iCloud Mail into the Mail tab. PM moves a mail to a folder, or makes one, only when you press it in the Mail tab, and sends only what you press Send on. Delete puts a mail in your iCloud bin, and PM never deletes any for good. It copies who wrote, the subject and the date of all your mail and the text of the last 90 days, encrypted on this computer and in no backup. Remove mail takes PM's copy away; your mailbox stays as it is.",
    ),
  },
  "settings-apple-link": {
    title: say("Linking an Apple account"),
    body: say(
      "Apple makes you create an app-specific password for PM: at account.apple.com, under Sign-In and Security, App-Specific Passwords. You can delete it there at any time. PM keeps it only in this computer's keychain and sends it only to Apple's iCloud servers. Apple can't limit what it allows: it could read and change your iCloud mail, calendars and contacts. PM changes your calendars only if you turn on editing, moves mail only when you press a folder, and changes contacts only if you turn on sending.",
    ),
  },
  "settings-apple-writing": {
    title: say("Send my PM changes to iCloud"),
    body: say(
      "Off until you turn it on, for Keep in sync accounts only. PM first says what will be sent. It sends your changes to names, numbers, emails, birthdays, notes and the like, but never relation to you, where you met, where they are now, how often to be in touch, map pins, your timeline or projects. Stars and custom fields stay in PM. It deletes an iCloud contact only if you tick the box, and a list only when you delete that label or merge it with another. Labels go only with Keep lists in sync. Turning this off pauses sending; reading carries on.",
    ),
  },
  "settings-contacts-writing": {
    title: say("Send my PM changes to Google"),
    body: say(
      "Off until you turn it on, for Keep in sync accounts only. Google asks you to let PM see, edit, download and permanently delete your contacts, and PM says what will be sent. PM sends your changes, but never relation to you, where you met, where they are now, how often to be in touch, map pins, your timeline or projects. It deletes a contact only when you tick the box, and a label only when you delete that label or merge it with another. Paused stops sending while reading carries on. Labels go only with Keep lists in sync. Needs Google's permission again means PM can no longer change contacts.",
    ),
  },
  "nav-documents": {
    title: say("Documents"),
    body: say(
      "All the files you've added. Drag in files or a folder and PM makes them searchable. The number is how many wait under To review for you to confirm their project; hiding Teach hides it.",
    ),
  },
  "nav-teach": {
    title: say("Teach"),
    body: say(
      "Teach PM your project names: rename a project everywhere, merge duplicates, or add another name for one. Shows at the Day and Everything levels. Right-click the tab to hide it or pin it. Hiding it also hides the number on Documents, and Edit, Change and Approve on its rows; To review stays.",
    ),
  },
  "nav-dev": {
    title: say("Dev"),
    body: say(
      "A read-only look inside PM, for debugging: raw tables, row counts, the corrections log and system details. Nothing here changes your data. Turn it on or off under Settings → Developer.",
    ),
  },
  "nav-mods": {
    title: say("Mods"),
    body: say(
      "Mods are small add-ons made by other people. See what's installed, turn mods off and on, remove them or add more. A mod with its own screen gets its own tab. The Mods tab can't be hidden.",
    ),
  },
  "nav-mod-tab": {
    title: say("A mod's tab"),
    body: say(
      "A tab added by an installed mod, marked 'mod' because the mod chose its name. It runs sealed off and can only use what you allowed. If you haven't read the Mods notice on this computer, it shows first. The About this mod button shows its maker's help, if any. Right-click the tab to pin or hide it; a hidden one can still be found with Ctrl K or the Mods tab.",
    ),
  },
  "mod-about": {
    title: say("About this mod"),
    body: say(
      "The maker's own explanation, shown as plain text with no links. PM can't vouch for it. Close takes you back to the mod as you left it.",
    ),
  },
  "mods-view": {
    title: say("Mods"),
    body: say(
      "Mods are add-ons made by people, not part of PM. PM checks that a mod is the one its maker published and seals it off, but can't check that it's any good. Here you see what's installed, what's available and how to install a file.",
    ),
  },
  "mod-tab-status": {
    title: say("A mod that isn't running"),
    body: say(
      "This mod can't run right now. PM says why and, where it can, offers a fix here. What the mod saved is kept while it's off. You can also remove it from the Mods tab.",
    ),
  },
  "mod-first-open": {
    title: say("Turning on a mod for the first time"),
    body: say(
      "PM installed this mod for you, so it asks before running it. Say yes or no to each thing the mod wants to do. Nothing runs until you press Turn on, which also counts as accepting the Mods notice on this computer.",
    ),
  },
  "mod-dev-mode-off": {
    title: say("Developer mode is off"),
    body: say(
      "This is a mod you loaded yourself (a test mod or an unsigned file), and those only run in developer mode. What it saved is kept. Turn developer mode on under Settings → Developer to use it again.",
    ),
  },
  "mod-first-open-notice": {
    title: say("The Mods notice"),
    body: say(
      "What mods are, and what PM can and can't check. It shows in full each time you turn on a mod. From the second time, you can tick 'Don't show this again' to fold it.",
    ),
  },
  "mod-first-open-hide": {
    title: say("Don't show this again"),
    body: say(
      "Tick it and press Turn on, and the notice is folded to one line next time, on this computer and vault. What a mod asks to do is still listed, and nothing runs until you press Turn on.",
    ),
  },
  "mod-first-open-about": {
    title: say("The Mods notice, folded"),
    body: say(
      "You chose to fold this notice. Press the line to read it all. What this mod asks to do, and Turn on, are never folded.",
    ),
  },
  "mods-disclaimer": {
    title: say("Before you use mods"),
    body: say(
      "Mods are made by people. PM checks the signature and the safety list and seals each one off, but can't tell whether a mod is any good. No mod runs on this computer until you press 'I understand'. A new computer, or a vault you join, asks again.",
    ),
  },
  "mods-safety": {
    title: say("The safety list"),
    body: say(
      "PM keeps a list of known problems and can pause or remove a mod on it. A paused mod keeps its data and restarts when fixed. A removed mod's files go, but what it saved and made stays until you uninstall it. Notices here also warn if the list hasn't been checked for over 30 days or is damaged; 'Reset the safety list' downloads it again.",
    ),
  },
  "mods-reset-safety": {
    title: say("Reset the safety list"),
    body: say(
      "Clears this computer's record of the safety list, including maker keys it switched off, and downloads it again. Until that finishes PM can't tell an old list from a new one, so it asks first. Your mods and their data aren't touched.",
    ),
  },
  "mods-installed": {
    title: say("Installed mods"),
    body: say(
      "Every mod on this computer, whether it's on, paused or waiting for you, and who made it. Open Details to see and change what it may do, or to uninstall it.",
    ),
  },
  "mods-installed-row": {
    title: say("An installed mod"),
    body: say(
      "The badge says who vouches for it: first party (the Atlas team), reviewed by Atlas, or third party (nobody has checked it). 'Test' marks a developer's folder mod, which goes when PM restarts. If it isn't running, the row says why and offers the fix. Pause stops it and keeps what it saved. Its name and descriptions are its maker's words.",
    ),
  },
  "mods-permissions": {
    title: say("What a mod can do"),
    body: say(
      "Each line is something the mod asked for, with the maker's reason. Allow or Turn off takes effect at once, for this mod only. An unchecked mod can read your data or use the internet, never both. For sensitive things PM asks on first use; Allow now answers in advance.",
    ),
  },
  "mods-ai-limit": {
    title: say("A mod's monthly AI limit"),
    body: say(
      "The most a mod may spend on paid AI models in a calendar month. It counts finished and running requests, so it can differ a little from Usage and cost in Settings. Lowering it below what's used stops paid requests until next month. Empty removes the limit, and PM asks for one before the next paid use. Models on your computer are free and don't count. If you let the mod use your own AI key, Stop or Ask me again appears here (this computer only).",
    ),
  },
  "mods-secret-fields": {
    title: say("A mod's keys"),
    body: say(
      "A key (password or token) for a service the mod uses. PM sends it only to the site named here and adds it itself: the mod never sees it, and PM never shows it again. Replace key or Remove key changes it. If an update changes where the key is sent, the old one is deleted and you type it again. Keys are kept encrypted on this computer and left out of backups.",
    ),
  },
  "mods-key-ask": {
    title: say("A mod asks for a key"),
    body: say(
      "A mod needs a key for a service. This window is PM's own, so the mod can't press anything in it or see what you type. The key goes only to the site named. Press Save, or close the window without typing. The mod never gets the key.",
    ),
  },
  "mods-notice": {
    title: say("A notice from a mod"),
    body: say(
      "A short message a mod left for you, in its own words as plain text, with no links or buttons. The strip names the mod and who vouches for it. Dismiss removes it. Notices are limited (five a day per mod) and aren't kept after PM restarts or locks.",
    ),
  },
  "mods-permission-prompt": {
    title: say("A mod asks to do something"),
    body: say(
      "This window is PM's own, so the mod can't press anything in it. Allow and No switch on after half a second, to stop accidental clicks. Both are remembered and can be changed in the Mods tab. Not now leaves it unanswered until the mod is next opened. For AI use, the window names the models the mod may use and asks for a monthly limit if they can cost money. If your own key would be used, it names the company and what it keeps; No there, for a mod already allowed AI, only keeps it off that key.",
    ),
  },
  "mods-consent": {
    title: say("Approve an install or an update"),
    body: say(
      "Lists everything the mod asks for, with the maker's reasons. Untick anything you don't want. Nothing is installed until you press the button. In an update, new items are marked and the old version keeps running. 'Reviewed by Atlas' applies to the version shown. This screen lasts ten minutes.",
    ),
  },
  "mods-consent-unsigned": {
    title: say("A mod nobody has checked"),
    body: say(
      "Nobody has signed or reviewed this mod, so its name and maker are only its own claims. Everything it asks for starts at no. It may read your data or use the internet, never both, counting your other unchecked mods. To install it, you type its id exactly.",
    ),
  },
  "mods-consent-expired": {
    title: say("A screen that ran out of time"),
    body: say(
      "An install screen works once, for ten minutes. Locking PM, switching vaults or a failed try ends it sooner. Nothing was installed. 'Start again' gets the mod again and shows a fresh screen.",
    ),
  },
  "mods-available": {
    title: say("Available mods"),
    body: say(
      "Mods published through Atlas, each showing who made it and what it asks to do. 'Install' downloads and checks it, then you say yes or no to each request. If the safety list is out of date, nothing installs until it's refreshed.",
    ),
  },
  "mods-from-file": {
    title: say("Install from a file"),
    body: say(
      "Install a mod from a .pmmod file. Files signed by Atlas are checked like catalogue mods. Unsigned files can't be checked by anyone: they need developer mode (Settings → Developer) and you type the mod's id to confirm.",
    ),
  },
  "mods-uninstall": {
    title: say("Uninstall a mod"),
    body: say(
      "Removes the mod, its files, its tab and what it saved, which can't be brought back. Tasks, milestones and notes it made stay unless you turn on 'Also delete what it made', which can't be undone. If it was your only map mod, its downloaded map data also goes, for every vault on this computer, unless you untick that.",
    ),
  },
  "conversations-list": {
    title: say("Projects & Global chats"),
    body: say(
      "Projects lists your projects with their chat counts; open one to chat about its files only. Global chats search everything, and + New starts one. The folder button moves a chat into a project. Right-click a chat or project (Shift+F10) for more actions.",
    ),
  },
  "sidebar-models": {
    title: say("Models in use"),
    body: say(
      "Which models are answering your Chat and doing PM's Background work. Click to change them in Settings. 'pick a model' means a local model is needed and none is set, so nothing answers. '+N' means N backups. 'on battery' means PM switched to your cloud model; 'kept local' and 'not moved' mean it stayed as you asked. 'Ollama's cloud' runs on Ollama's servers, not this computer. 'Local' or 'Ollama' shows your model server's connection. To hide them, right-click them, or switch off 'Models in the sidebar' in Settings → Look.",
    ),
  },
  "sidebar-search": {
    title: say("Search"),
    body: say(
      "Jump to any project, file, conversation or event, or do things like 'add task buy milk'. Shortcut: Ctrl+K (⌘K on a Mac).",
    ),
  },
  "sidebar-new-chat": {
    title: say("New chat"),
    body: say(
      "Starts a chat that searches everything you've added. For one project only, open it and use + New over its conversations.",
    ),
  },
  "sidebar-new-project-chat": {
    title: say("New chat in this project"),
    body: say(
      "Starts a chat that searches only this project's files. For a global one, use + New beside Chats.",
    ),
  },
  "sidebar-chat-move": {
    title: say("Move to a project"),
    body: say(
      "The chat will search only that project's files. Choose 'No project (global)' to move it back. Past messages don't change.",
    ),
  },
  "sidebar-chat-delete": {
    title: say("Delete chat"),
    body: say(
      "Permanently deletes the chat, its messages and anything it added to search. PM asks first. It can't be undone.",
    ),
  },
  "chat-delete-memories": {
    title: say("What PM remembers from this chat"),
    body: say(
      "What PM keeps about you outlives the chat it was said in, unless you tick this. You find it in Teach, where each can be deleted on its own.",
    ),
  },
  "sidebar-whats-new": {
    title: say("What's New"),
    body: say(
      "What changed in each version of PM, newest first. It also opens once after an update.",
    ),
  },
  "sidebar-settings": {
    title: say("Settings"),
    body: say(
      "Accounts, AI models, looks, backups, security and more. A dot means something needs a look, such as a better local model or an account to reconnect.",
    ),
  },
  "sidebar-resize": {
    title: say("Resize the sidebar"),
    body: say(
      "Drag this edge to change the width. Drag to the window's edge to hide the sidebar; a slim arrow tab brings it back.",
    ),
  },
  "panel-reopen": {
    title: say("Show the panel"),
    body: say("This panel is hidden. Click to bring it back, then drag its edge to widen it."),
  },

  // Teach (entity resolution)
  "teach-intro": {
    title: say("Teach"),
    body: say(
      "Keep one name for each project. Rename, merge or add other names, so the same project doesn't show up twice.",
    ),
  },
  "teach-tags": {
    title: say("Tags"),
    body: say(
      "Rename a tag to change it on every document, or remove it from all of them, including in your vault. PM points out near-identical tags so you can merge them. 'Suggest tags' reads your whole library and proposes a set of tags for you to edit. It costs model calls (about one per twelve documents), leaves projects and importance alone, and changes nothing until you accept the before-and-after.",
    ),
  },
  "teach-entity": {
    title: say("A project"),
    body: say(
      "Its document count and other names. You can rename it on every document, merge it into another project, or add another name for it.",
    ),
  },
  "teach-suggestions": {
    title: say("Look-alikes"),
    body: say(
      "Project names that differ only in spacing, punctuation or capitals. Merge them so only one is left.",
    ),
  },
  "teach-preferences": {
    title: say("What PM remembers"),
    body: say(
      "Preferences, facts, decisions and plans of yours, in short notes. PM uses the ones that fit in chat, sorting and your briefing.",
    ),
  },
  "teach-pref": {
    title: say("One thing PM remembers"),
    body: say(
      "It says who said it, whom it is about and how long it holds. “Show it in the chat” opens the message it was said in. You can edit or delete it; deleting is for good.",
    ),
  },
  "teach-memory-search": {
    title: say("Search what PM remembers"),
    body: say("Type words of it, a project, a name or a kind, such as “decision”."),
  },
  "teach-memory-kind": {
    title: say("Kind"),
    body: say(
      "A preference is how you like things. A fact is what is so, a decision what you settled on, a plan what you mean to do.",
    ),
  },
  "teach-memory-person": {
    title: say("About somebody"),
    body: say(
      "The contact it is about. PM keeps the link to the contact and not only the name, so it can't mix up two people with the same one.",
    ),
  },
  "teach-memory-starts": {
    title: say("Starts on"),
    body: say("The first day PM should use it. Leave empty for from now on."),
  },
  "teach-pref-asked": {
    title: say("What PM picked up"),
    body: say(
      "What PM picked up in your chats and the Focus box, or from a profile or another AI's memory you gave it. “Saved in PM” is kept already: Undo takes it back, Close only puts the note away. The rest isn't used before your yes; after a No, PM doesn't ask about it again.",
    ),
  },
  "teach-pref-nl": {
    title: say("In your own words"),
    body: say(
      "Type it as a sentence and PM fills in the fields. Check them; nothing is stored until you save.",
    ),
  },
  "teach-pref-ends": {
    title: say("Ends on"),
    body: say("The last day PM should use it. Leave empty for no end."),
  },
  "teach-pref-ended": {
    title: say("What has ended"),
    body: say(
      "Past their last day, or replaced by something newer, so PM no longer uses them. Nothing is deleted: change or clear the date to bring one back.",
    ),
  },
  "teach-places": {
    title: say("Your places"),
    body: say(
      "Home, work and other places you gave a name. Add one by its address, its town or a position from a map. PM looks it up on this computer.",
    ),
  },
  "settings-sidebar-placement": {
    title: say("Sidebar tabs"),
    body: say(
      "Right-click a tab (or Shift+F10, or the Menu key) to pin or hide it, or to move it up or down. You can also hold a tab for a second and drag it; Escape cancels. Hidden tabs can still be found with Ctrl K (⌘K on a Mac), and the right-click menu lists every tab with a tick: tick one to bring it back. Hiding Teach also hides the filing controls in Documents and project files, and the number on Documents. It starts hidden at Glance. Focus always stays. 'Reset sidebar placement' restores the original order. Remembered on this device.",
    ),
  },
  "focus-panels": {
    title: say("Panels"),
    body: say(
      "Choose what the Focus tab shows: what needs you first, today's briefing, the Focus box in its window, today's tasks, Who did you meet?, Upcoming and projects. The count is how many are on. One must stay on. Drag a panel by its heading to move it, up beside the top one too, or press Alt (Option on a Mac) with an arrow key here; Everything keeps a layout of its own. Remembered on this device; 'Reset Focus' in Settings → General puts it all back.",
    ),
  },
  "settings-briefing-sidebar": {
    title: say("Today's briefing in the sidebar"),
    body: say(
      "Keeps today's briefing at the bottom of the sidebar on every tab. It's the same briefing as on Focus. Off by default. To see it only here, turn the briefing off under Panels on the Focus tab.",
    ),
  },
  "settings-briefing-window": {
    title: say("Floating briefing"),
    body: say(
      "'Inside PM' is a small panel you can drag and resize within PM's window. 'Always on top' is a separate window that floats over other apps, with the focus box under the briefing; it uses more memory. 'Off', the default, shows the briefing on the Focus tab only.",
    ),
  },
  "settings-tray-icon": {
    title: say("Tray / menu bar icon"),
    body: say(
      "Adds a PM icon to your system tray, menu bar or panel, with Today's briefing. While it's on, closing the window leaves PM running, and it goes on checking your accounts and folders; quit from the icon's menu with 'Quit PM'. On Linux, use right-click (a left click does nothing). GNOME needs the AppIndicator extension to show the icon.",
    ),
  },
  "settings-open-anywhere": {
    title: say("Open PM from anywhere"),
    body: say(
      "A keyboard shortcut that brings up PM from any program, to a place you choose. The small window stays on top and shows what you tick: today's briefing, today's tasks, Upcoming, the assistant, or any of them together. It can come up where it is, on the desktop you are on, or at the mouse pointer, as far as your system lets PM choose. The shortcut works while PM is running. A locked PM stays locked; your choice opens if you unlock within five minutes. With a dialog open, a tab or new document won't replace it. On Linux, KDE Plasma (and GNOME from version 48) can set the shortcut if PM is installed as a package; otherwise, or to start PM, put the command shown into your system's shortcut settings. On KDE, one more switch may be there for the Copilot key: it counts after you log in again, and turning it off takes it away. Kept on this computer and not backed up.",
    ),
  },
  "settings-focus": {
    title: say("Focus"),
    body: say(
      "Choose where the briefing shows outside the Focus tab: the sidebar, a floating panel or window, and the tray icon. Layout, Upcoming and panels are set on the Focus tab itself. 'Reset Focus' resets all of these.",
    ),
  },
  "settings-calendar-open-on": {
    title: say("Calendar opens where you left it"),
    body: say(
      "Normally the Calendar opens on today. Turn this on to reopen where you left it. Today always takes you back, and in Week view returns to a Monday-to-Sunday week.",
    ),
  },
  "settings-calendar-swipe-days": {
    title: say("← → and side scroll move the calendar"),
    body: say(
      "How far ←, → or one trackpad swipe or wheel tilt moves Week and Day views (and a swipe on Focus's Upcoming): 1 to 7 days, or all the days on screen. Also in the Calendar's Options. The ‹ › buttons always move all the days on screen.",
    ),
  },
  "settings-models-footer": {
    title: say("Models in the sidebar"),
    body: say(
      "Switch this off to stop showing which AI models you are using, at the bottom of the sidebar. Until you choose, they show at Day and Everything, not at Glance. Hiding them doesn't change which models run. A right-click on the sidebar shows or hides them too.",
    ),
  },

  // Accessibility tab (each mirrors that section's own folded note, so help mode answers the same
  // question without the reader having to unfold it).
  "settings-a11y-text": {
    title: say("Text size"),
    body: say(
      "Makes all text and spacing bigger or smaller, like browser zoom. It's the same setting as in Settings → Look. At very large sizes a few places may not fit neatly.",
    ),
  },
  "settings-a11y-contrast": {
    title: say("Text & edge contrast"),
    body: say(
      "How strongly text and edges stand out. 'AA' meets the recommended 4.5:1 for text. 'High' (7:1) also strengthens faint text and borders, for bright rooms or dim screens. Your look and layout stay the same.",
    ),
  },
  "settings-a11y-density": {
    title: say("Density"),
    body: say(
      "The size of buttons and other targets. 'Standard' meets the recommended 24px minimum. 'Comfortable' makes them 44px, for touchscreens or if precise clicking is hard. Text size is set separately.",
    ),
  },
  "settings-a11y-motion": {
    title: say("Animations"),
    body: say(
      "'Full' includes each look's small flourishes. 'Calm' keeps only movement that shows something happened. 'Off' stops it all. If your computer asks for less motion, PM follows that.",
    ),
  },
  "settings-a11y-font": {
    title: say("Legible font"),
    body: say(
      "Uses Atkinson Hyperlegible for text and headings, so letters such as l and I, or O and 0, are easier to tell apart. Code keeps its fixed-width font.",
    ),
  },
  "settings-a11y-color": {
    title: say("Colour-blind-safe palette"),
    body: say(
      "Changes the colours that tell things apart (status badges, Map nodes and calendar colours) to a set that stays distinct with common colour vision differences. Your look, colour scheme and light or dark don't change. Words and icons stay, so nothing relies on colour alone.",
    ),
  },
  "settings-a11y-keys": {
    title: say("Single-key shortcuts"),
    body: say(
      "The Calendar's t (today), c (new event) and Shift+C (quick create). Turn them off if you press keys by accident, or control your computer by talking: such a program can type a spoken word as letters, and PM would take a t or a c as a shortcut. PM's own voice input never sets them off. Set per device, including the pop-out Calendar.",
    ),
  },

  // Command palette (Step 5b)
  "command-palette": {
    title: say("Command palette"),
    body: say(
      "Type to jump to a project, file, conversation, event or section. You can also type 'add task', 'add event' or 'add person' with a name to open a filled-in form (dates aren't read). 'New document', 'New chat', 'What's new' and 'Back up…' work too. ↑↓ to move, Enter to open, Esc to close.",
    ),
  },

  // Documents view
  "documents-dropzone": {
    title: say("Add documents"),
    body: say(
      "Drop files or a folder here. PM converts each to Markdown and saves it in your vault on this computer, so you can then delete the original.",
    ),
  },
  "documents-link": {
    title: say("Save a link"),
    body: say(
      "Paste a link to a video, a post or an article. PM asks the site what it is and saves it as a document under To review, so you can file it and find it again. From YouTube PM gets the title and the channel, from most other pages the text too. Instagram, TikTok, Facebook and X tell PM nothing, so you type the title. Save the same link again and you can add a note to it.",
    ),
  },
  "documents-whatsapp": {
    title: say("WhatsApp chats"),
    body: say(
      "WhatsApp can export a chat as a file, on your phone. PM shows what is in it, and a chat you tick becomes a document under To review, with a heading for each day. Export the same chat again later and only the new messages are added, at the end. Pictures stay out, and nobody is added to People.",
    ),
  },
  "documents-notion": {
    title: say("Notion pages"),
    body: say(
      "Notion can export your pages as a file. Choose the format HTML there. PM shows what is in it, and a page you tick becomes a document under To review, with everything in it. Formatting, tables, pictures and links between pages come along; other files go into a folder you choose. A database becomes a table, and its rows with a text of their own get a document each. Choose the same file again and only what isn't in PM comes, so a page you deleted comes back if you tick it. PM has no connection to Notion and changes nothing there.",
    ),
  },
  "documents-rebuild": {
    title: say("Rebuild"),
    body: say(
      "Rebuilds search by re-reading your vault and connected files. Your documents, projects, tags and importance don't change. Search keeps working, and it resumes if PM is closed. Large sources take longer; anything offline catches up at the next sync.",
    ),
  },
  "documents-view": {
    title: say("All files, Folders, Projects or To review"),
    body: say(
      "All files is one list. Folders groups by where each file came from. Projects gives each project a folder; a document in several appears in each. To review has the new files that wait for your yes, with what PM suggests. Click a folder to open it, and use the path to go back. Right-click a file (Shift+F10) to open or delete it and more. PM remembers your choice.",
    ),
  },
  "documents-new": {
    title: say("New document"),
    body: say(
      "Opens a blank page. Nothing is kept until you save, when you give it a title and project. It's then searchable like any document. Ctrl K (⌘K on a Mac) has New document too.",
    ),
  },
  "document-edit": {
    title: say("Edit"),
    body: say(
      "Edit changes PM's copy of a file you added; the file on your computer isn't changed. Edit a copy appears for PDFs, chats and notes, and saves your changes as a new document. A Word file, Google Doc or text file in Google Drive, OneDrive or a watched folder is changed in that place itself, when you press Save. The first time, Google or Microsoft asks if PM may change your files.",
    ),
  },
  "document-turn": {
    title: say("Turn into a PM document"),
    body: say(
      "Makes a document of PM's own out of a Google Doc or a Word file in Google Drive or OneDrive: in your vault, open at once, with all of the editor's tools. The file stays where it is, and the two stay in step: an edit of one goes into the other. PM looks through the file first and says what its documents can't hold, such as comments, joined table cells, footnotes or headers. Those stay in the file. In Settings, Connectors, you can have PM do this with every document you edit.",
    ),
  },
  "document-linked": {
    title: say("In step with the original"),
    body: say(
      "This document is PM's own and has an original in Google Drive or OneDrive. What you save here goes into the original, and PM looks there every ten minutes, and when you open it, for what others changed. If the same was changed on both sides, PM does what you chose in Settings, Connectors. Pictures you add here stay in PM, and with a Google Doc dividing lines too. Ending the link leaves both as they are, and PM never deletes the original. When you disconnect the account, PM asks whether to keep this document.",
    ),
  },
  "document-parted": {
    title: say("PM documents of this account"),
    body: say(
      "These documents are PM's own, and each stays in step with a file in the account you are disconnecting. Keep them, and they stay in PM without following the files. Connect the account again later, and a document's page offers to bring the two in step again. Delete them, and they go from PM with everything only they have. Your files in the cloud stay either way.",
    ),
  },
  "document-view": {
    title: say("How the document is shown"),
    body: say(
      "Formatted shows Word, PDF, PowerPoint and spreadsheet files, photos and Google files much as their own app does. Text is what PM searches and chats with. Zoom with − and +, or with Ctrl (⌘) and the wheel, + or -; the percentage goes back to 100%. A file you added is shown from where it was on your computer; if it has moved or changed, you see its text.",
    ),
  },
  "document-edits": {
    title: say("Edits and earlier versions"),
    body: say(
      "An edit of a Google Drive document is saved on this computer first and sent to Google Drive as soon as PM can reach it. Until then this strip says so. If the same was changed in Drive, PM does what you chose in Settings, Connectors, and keeps the version that didn't stay. Under Earlier versions you can look at it, make a document of it or delete it.",
    ),
  },
  "document-info": {
    title: say("Information about this document"),
    body: say(
      "Shows who wrote it, its dates, where the file is and why PM can or can't edit it. Press again to hide it. The button beside it opens the document in a large window; press it again, or Escape, to put it back at the side.",
    ),
  },
  "document-editor": {
    title: say("The document"),
    body: say(
      "Write as in any document. Shortcuts: # space for a heading, - for a list, [ ] for a checkbox, > for a quote. Tab indents a list item or moves to the next table cell. Ctrl+Enter (⌘Enter) ticks a box. F10 goes to the buttons under the text, Escape comes back. Ctrl-click (⌘-click) opens a link. Right-click a table for rows and columns. Text pasted from Google Docs, Word or a web page keeps its formatting, without pictures; Ctrl+Shift+V (⌘⇧V) pastes the words alone. You can paste a picture on its own, or drop picture files on the page. What you don't touch is saved exactly as it was.",
    ),
  },
  "document-editor-title": {
    title: say("Title, project and dates"),
    body: say(
      "Click the title to change it. Pick a project, or type a new one; empty means Unsorted. Both are saved with the text. A new document without a title takes its first line. Author and dates are what PM or the file's own source knows; what you write in PM is by You.",
    ),
  },
  "document-editor-format": {
    title: say("Formatting"),
    body: say(
      "Each button formats your selection or what you type next; point at one for its name and shortcut. Colours are drawn so you can read them in every look PM has. Table opens a grid to choose its size, or lists row and column actions inside one. Picture puts pictures from your computer where the cursor is. In the Markdown view the same buttons write the Markdown marks for you. Arrow keys move along the buttons; Escape returns to the text.",
    ),
  },
  "document-editor-picture": {
    title: say("The picture you selected"),
    body: say(
      "Say in a few words what it shows: PM finds the document by them, and a screen reader reads them out. Choose a size, or drag the picture's corner. Delete takes it out of the text, and Undo brings it back. PM keeps the picture itself in your vault, with your documents, and removes it 30 days after no document has it any more.",
    ),
  },
  "document-editor-find": {
    title: say("Find and replace"),
    body: say(
      "Shows every place the words are in this document. Enter goes to the next, Shift+Enter to the one before. Replace changes the one you are on, Replace all every one; Undo takes it back. Ctrl+F (⌘F) opens this, Escape closes it.",
    ),
  },
  "document-editor-zoom": {
    title: say("Zoom"),
    body: say(
      "Shows the text larger or smaller: − and +, Ctrl (⌘) with + or −, Ctrl (⌘) and scroll, or a pinch on a trackpad. Press the number, or Ctrl+0 (⌘0), for 100%. It changes only how you see the document, not the document.",
    ),
  },
  "document-editor-markdown": {
    title: say("Markdown"),
    body: say(
      "Shows the document as plain text with Markdown marks, such as # for a heading. You can edit here with the same buttons and shortcuts, and switch back. Very long documents, or ones PM can't format without changing them, only show this way.",
    ),
  },
  "document-editor-save": {
    title: say("Save and Save as"),
    body: say(
      "Save (Ctrl+S, ⌘S) writes the text, the title and the project at once. Save as (Ctrl+Shift+S, ⌘⇧S) makes a new document. One with no project waits under To review as Unsorted. PM doesn't save by itself, but it keeps what you typed: close the document or PM and it is under Not saved yet in Documents, and there again when you open the document. Discard throws it away. If the document changed since you opened it, PM won't overwrite it: Save as keeps yours, Reload drops yours and shows the newer one.",
    ),
  },
  "document-editor-place": {
    title: say("Window or full page"),
    body: say(
      "Shows the document as a full page in the Documents tab, so you can go to another tab and come back to it, or in a window over what you were doing. PM remembers which you like.",
    ),
  },
  "documents-unsaved": {
    title: say("Not saved yet"),
    body: say(
      "What you typed in the document editor and didn't save. Open goes on with it, Discard throws it away. Search and the assistant know only what was saved.",
    ),
  },
  "documents-add": {
    title: say("Add files or a folder"),
    body: say(
      "Choose files or a whole folder to add. PM converts them to Markdown, makes them searchable and saves them in your vault, so you can then delete the originals.",
    ),
  },
  "documents-reset": {
    title: say("Reset connected files"),
    body: say(
      "Removes PM's record of every file from connected accounts and watched folders, including how you filed them, then fetches them again as unsorted. The files themselves, and ones you added to your vault, aren't touched. PM asks first.",
    ),
  },
  "documents-columns": {
    title: say("Choose columns"),
    body: say(
      "Tick the columns to show; Title always shows. Until you choose, the columns follow how much shows (Settings → Look). 'Reset columns' goes back to that.",
    ),
  },
  "documents-col-title": {
    title: say("Title"),
    body: say(
      "The document's name, with its folder or original path under it. Click a row to read it.",
    ),
  },
  "documents-col-project": {
    title: say("Project"),
    body: say(
      "The project it's filed under. '+2 more projects' means it's linked to others too. A dot means it waits for your yes, and a question mark that PM or you suggested the project: approve it, or change it first.",
    ),
  },
  "documents-col-importance": {
    title: say("Importance"),
    body: say(
      "How much it matters to you: high, medium, low, archive or a dash (not set). Change it with Edit.",
    ),
  },
  "documents-col-source": {
    title: say("Source"),
    body: say(
      "Where the file lives: your vault, a watched folder ('This device'), Google Drive or OneDrive. A warning mark means the original is gone or can't be reached. Sort to group these.",
    ),
  },
  "documents-col-chunks": {
    title: say("Chunks"),
    body: say("How many searchable pieces PM split the document into."),
  },
  "documents-col-author": {
    title: say("Author"),
    body: say("Who wrote it, according to the source. Unknown if it didn't say."),
  },
  "documents-col-modified-by": {
    title: say("Modified by"),
    body: say("Who last changed it, according to the source. Unknown if it didn't say."),
  },
  "documents-col-created": {
    title: say("Created"),
    body: say(
      "When it was created, or Unknown. For a file on this computer with no date inside, this is when the copy reached the disk. The current year isn't shown.",
    ),
  },
  "documents-col-updated": {
    title: say("Updated"),
    body: say("When the file itself last changed, or Unknown."),
  },
  "documents-col-size": {
    title: say("Size"),
    body: say("The original file's size. Unknown if the source didn't say, as with Google Docs."),
  },
  "documents-col-ingested": {
    title: say("Ingested"),
    body: say("When PM first added the document."),
  },
  "documents-col-synced": {
    title: say("Last synced"),
    body: say(
      "When PM last recorded something new about it, not when it last checked. A dash means no date.",
    ),
  },
  "documents-source-badge": {
    title: say("Indexed-only, or a source problem"),
    body: say(
      "A connected file: PM keeps a summary, a search index and as much of its text as you chose in Settings, under Search, and reads the full text from its source when you open it or ask about it. 'Source missing' means it was deleted there. 'Source unreachable' means PM can't get to it right now. It stays searchable.",
    ),
  },
  "document-old-version": {
    title: say("Old versions"),
    body: say(
      "Open a document to say which newer one replaced it. The old one stays searchable, but ranks lower, and answers say when they come from a replaced version. You can take the mark off again. If the newer document is deleted, the old one counts as current.",
    ),
  },
  "documents-row-delete": {
    title: say("Delete"),
    body: say(
      "Removes the document from PM, after asking. Originals are never touched: not in connected accounts, nor the file you imported. A saved chat is deleted with its messages.",
    ),
  },
  "documents-row-edit": {
    title: say("Edit or Change"),
    body: say(
      "Changes the document's project and importance here. On a file that waits for your yes it reads Change, has the tags too, and what you set is what Approve files.",
    ),
  },
  "documents-archived": {
    title: say("Archived projects' files"),
    body: say("Files from archived projects are hidden. Show or Hide them here."),
  },
  "documents-dead-banner": {
    title: say("Files PM can't reach"),
    body: say(
      "Their source was deleted, removed or disconnected. 'Delete them…' removes them all from PM, after asking. You can also deal with them one by one.",
    ),
  },
  "documents-activity": {
    title: say("Import activity"),
    body: say(
      "Files PM is adding or re-reading, with each result: the number of pieces, or why it was skipped or failed.",
    ),
  },

  // To review, in Documents
  "review-repropose": {
    title: say("Suggest again"),
    body: say(
      "Asks the AI for fresh suggestions for everything waiting, for example after you've made new projects. What you changed by hand here goes too.",
    ),
  },
  "review-approve-all": {
    title: say("Approve all"),
    body: say(
      "Files every ready item as shown, the low importance ones too. Your changes to suggestions teach PM your preferences. Undo puts them all back.",
    ),
  },
  // Added with single-row filing; its help never was.
  "review-approve-one": {
    title: say("Approve this one"),
    body: say(
      "Files only this document as shown. Your changes to the suggestion teach PM your preferences.",
    ),
  },
  "review-undo": {
    title: say("Undo an approval"),
    body: say(
      "Puts the files back under To review as they were, and PM forgets what it learned from them. A file you changed since stays as it is, and a project made by the approval stays, empty. Ctrl+Z (⌘Z) does the same.",
    ),
  },
  "review-why": {
    title: say("Why PM suggests this"),
    body: say("The AI's own reason for the project, importance and tags on this line."),
  },
  "review-autofiled": {
    title: say("Low importance"),
    body: say(
      "Files PM suggests as low importance are folded away here. Approve all files them too, and they stay searchable.",
    ),
  },
  "review-watched": {
    title: say("From documents you watch"),
    body: say(
      "New entries PM found in documents you watch, with the project it suggests. Choose another one if it's wrong, then press File: the entry is on that project's page from then on, and PM learns from it. Leave out files it nowhere. A question about a name comes from the work log of your other AI apps: answer it once. What PM does with each document's new entries is chosen under Watching, where the assistant's other choices are.",
    ),
  },
  "review-track": {
    title: say("Track its rows"),
    body: say(
      "This spreadsheet has a column for a status or a deadline. PM can make each row that isn't done a milestone and keep it in step with the sheet. It shows what it takes each column for, and nothing happens before you press Track. To do it later, right-click the file in Documents.",
    ),
  },
  "track-rows": {
    title: say("Track the rows of a spreadsheet"),
    body: say(
      "Choose the project, and which column holds the name, the deadline and the status. PM guesses what each status means: a row whose status means Done is left out. To track the rows, PM keeps their names, dates and statuses on this computer, encrypted, with the milestones.",
    ),
  },
  "review-row": {
    title: say("Reviewing a document"),
    body: say(
      "Set the project, importance and tags, then approve. Why? shows the reason for a suggestion, and the title opens the file. Right-click a row (Shift+F10) to open it, approve it or approve the rest of its folder with it.",
    ),
  },
  "review-project": {
    title: say("Project"),
    body: say(
      "The piece of work this belongs to. Type to pick a project, or enter a new name to create one. The first is the main project; add more to let their chats use this document too. Keep names consistent.",
    ),
  },
  "review-importance": {
    title: say("Importance"),
    body: say(
      "How much this matters to you, not how new it is. High: you'd be set back without it; it can push a project towards 'due soon'. Medium: useful sometimes; pick this if unsure. Low: kept, but filed away without needing review. Archive: hidden from the Map and listed last, but still searchable. You can change it any time.",
    ),
  },
  "review-apply-folder": {
    title: say("Approve the rest of the folder"),
    body: say(
      "Files other documents from the same folder under this project. You tick which ones first.",
    ),
  },
  "review-folder-panel": {
    title: say("File a folder's documents together"),
    body: say(
      "Tick the documents to put in this project, then file them. Each keeps its own tags and importance. No AI is used. Cancel changes nothing.",
    ),
  },
  "review-tags": {
    title: say("Tags"),
    body: say(
      "Short labels such as 'invoice' or 'meeting' that help you find and group documents. Type @tag in chat to focus on them; search finds them too. Press Enter or comma to add, × to remove. Reuse existing tags where you can. Tags are optional.",
    ),
  },

  // Chat
  "chat-composer": {
    title: say("Message box"),
    body: say(
      "Type a question and press Enter. PM answers from the most relevant parts of your documents. Type @ to point at a project, label or milestone, or to search only one account's files. If an earlier message didn't send, Enter queues this one and retries that first.",
    ),
  },
  "chat-access": {
    title: say("PM data"),
    body: say(
      "What this chat can see of what you keep in PM. Click it to allow something or take it back, for this chat only. For every chat at once, use Settings, under Assistant.",
    ),
  },
  "chat-access-ask": {
    title: say("Let this chat see it?"),
    body: say(
      "Your question seems to need something this chat can't see yet. Nothing has been sent. If you allow it, PM looks up what fits the question and gives that to the AI model that answers. If you don't, you get an answer without it. Tick the box to have the same answer for every chat.",
    ),
  },
  "chat-picked-up": {
    title: say("What PM picked up in this chat"),
    body: say(
      "Something you said that will still matter later. “Saved in PM” is kept already: Undo takes it back, and “That isn't about me” tells PM it got it wrong. Where PM isn't sure it asks, and keeps nothing before your yes. All of it is in Teach too.",
    ),
  },
  "chat-looked-in": {
    title: say("Looked in PM"),
    body: say(
      "The parts of PM that were looked in for this answer. What fitted your question went to the AI model with it. Click a mail to open it. This line isn't kept once PM is closed.",
    ),
  },
  "chat-answer-actions": {
    title: say("Copy and save an answer"),
    body: say(
      "Copy puts the answer on your clipboard; Save as note keeps it as a note. Right-click (Shift+F10) for these and, if PM used your documents, a rating.",
    ),
  },
  "chat-sources": {
    title: say("Sources"),
    body: say(
      "What this answer cites, numbered as in the text, and which parts of PM were looked in. Click the line to unfold it, or a number in the text to go to its source; open one to check it. A web page opens in your browser under the site's own title. PM doesn't store its title or link, because Brave doesn't allow it, so once PM closes or locks the answer only says it used a web page, and when. With nothing cited, PM says how many files it looked through; unless you turn the confidence gate off in Developer mode, some short messages like “hi” are sent without your files. Copy, Save as note and the thumbs are under the answer, or right-click it (Shift+F10 on one of them).",
    ),
  },
  // The thumbs named this id since #566; the entry never existed, so hovering them showed nothing.
  "chat-answer-rating": {
    title: say("Rate this answer"),
    body: say(
      "Thumbs-up if the answer helped, thumbs-down if it missed. It only shows on answers that found something in your documents. The rating stays on this computer; click it again to clear it.",
    ),
  },
  "chat-provenance": {
    title: say("Which model answered"),
    body: say(
      "Names the model that wrote the answer and, when PM knows, where it ran: on this computer, in the cloud or in Ollama's cloud. 'cloud, on battery' means PM moved it to your cloud model because you were on battery.",
    ),
  },
  "chat-prompt-inspect": {
    title: say("Prompt sent to the API"),
    body: say(
      "Developer mode only. Shows exactly what PM sent the model for this answer: its instructions and what it gathered from your documents.",
    ),
  },
  "context-meter": {
    title: say("Context usage"),
    body: say(
      "Shows how full the model's memory for this conversation is. It turns red near the limit, and at the Glance level it only appears then. Open it to Compress (sum up older turns, with Undo), switch to a model with more room, or continue anyway. Your full conversation is always kept word for word in your vault.",
    ),
  },
  "chat-retrieval-explain": {
    title: say("Explain retrieval"),
    body: say(
      "Shows which parts of your documents a question pulls in and how each scored. The depth slider sets how many are weighed, not how many results you see; it previews as you drag, and Use this depth saves it for every chat. Describe what's missing and PM suggests a fix, but never changes anything itself.",
    ),
  },
  "chat-idle-prompt": {
    title: say("Idle conversation"),
    body: say(
      "This chat has been quiet for a while. A new one keeps topics separate and starts the assistant fresh. Dismiss to carry on here; nothing is deleted either way.",
    ),
  },
  "chat-not-working": {
    title: say("A reply that didn't work"),
    body: say(
      "When a model can't answer, PM says why and offers up to three others for this one reply. Nothing is sent until you press one. 'Use … from now on' also makes it your model for Chat, and 'Edit my list' opens AI & Models. PM never offers a company you've turned off, have no key for, have paused with a daily limit, or can't use where you are. A reply stopped by a provider's safety system isn't re-sent: rephrase it or ask another model.",
    ),
  },
  "chat-resumed": {
    title: say("Where you left off"),
    body: say("Marks where an earlier conversation picks up again, and when it was last active."),
  },
  "chat-thinking-toggle": {
    title: say("Thinking"),
    body: say(
      "Shows what your own model thinks before answering, in a fold over the reply. On Ollama (0.12.5 or newer), turning it on makes the model think first, so replies take longer: close to a minute with gemma 4. On LM Studio and llama-server your server decides whether it thinks; this only shows or hides it. A llama-server started with --reasoning-budget 0, as in PM's command, never thinks. PM skips thinking in background work where it can, though LM Studio and llama-server do as your server is set up. The thinking isn't saved: it's gone when you restart PM and never reaches your vault, summaries or search.",
    ),
  },
  "chat-thinking": {
    title: say("The model's thinking"),
    body: say(
      "What the model worked through before answering, and how long it took. It isn't checked and can be wrong even when the answer is right. PM stops a model that thinks for over five minutes without answering, or gets stuck repeating itself. If an Ollama chat is too long to leave room to think, PM answers without it and says so. It's gone when you restart PM.",
    ),
  },

  "chat-web-toggle": {
    title: say("Web"),
    body: say(
      "Searches the web for this message and answers from the results and your files. What you type in that message goes to Brave with your key, and nothing else does; if you let PM decide when to search, words from what you typed in the chat can go instead. This happens even when chat runs on a model on this computer. Brave gets at most the first 400 characters or 50 words, and PM says when it cut. The button turns off once you send; with PM deciding, it rests at Web: auto and each press moves it to on, off, then auto. It needs a Brave key in Settings, under Search. Mods and background work can't search.",
    ),
  },
  "chat-web-searched": {
    title: say("PM's own search"),
    body: say(
      "You let PM decide when to search, and your chat model said the web would help. This shows the words that went to Brave, or may have. They came from what you typed in this chat, never from your files. The line is gone once PM closes or locks.",
    ),
  },
  "chat-web-note": {
    title: say("About the web search"),
    body: say(
      "The web search for this answer didn't happen, or only used the start of your message; the line says why. Unless the answer cites web pages, it came from your files and what the model knows. The line is gone when you reopen the chat.",
    ),
  },

  // Calendar (unified view, card 8; editing #884). Each part of the calendar explains itself on its
  // own element (#884, C20b): the grid, the header, an event's details, the editor, a new event, the
  // which-occurrences question and a delete. The panel can't scroll, so each body stays at most
  // 1,000 characters (help.test.ts).
  "calendar-view": {
    title: say("Your calendar"),
    body: say(
      "Your connected calendars in one place. Click an event for details, or right-click (Shift+F10) for a menu. With editing on for an account (Settings → Connectors), drag an event to move it or an edge to change its times. Drag a milestone to change its date, account or not. Esc while dragging puts it back, as does letting go beside or above the calendar. A move asks which occurrences and whether to email guests; for a few seconds after, Undo (Ctrl+Z, ⌘Z on a Mac) puts it back. On a touchscreen, hold first, then drag. Click or drag on empty time to make an event. Events PM can't move say why.",
    ),
  },
  "calendar-day-list": {
    title: say("Everything on a day"),
    body: say(
      "In Month, a crowded day says how many more it has: click that to see the whole day. Click an event to open it, or right-click (Shift+F10) for its menu. The date at the top opens the day in Day. Esc, × or a click outside closes the list.",
    ),
  },
  "calendar-header": {
    title: say("Move around & choose a view"),
    body: say(
      "‹ Today › steps through time (← back, → forward, t today; ↑ and ↓ page Month and Year and scroll the hours in Day and Week). In Day and Week, Options sets how many days ← → move. Click the label to pick a date. The rest of the bar is the same in every view: Day, Week, Month, Year and Agenda, then Options, then + New event (+ New task in Agenda, or with no account PM can edit), with more behind its arrow. The circular arrows re-read your calendars; hover them for the last sync. In the Agenda's Runway, From today replaces the stepping buttons. Single-key shortcuts can be turned off in Settings → Accessibility → Keyboard.",
    ),
  },
  "calendar-zones": {
    title: say("Time zones"),
    body: say(
      "The codes over the hours are your time zones: this computer's, plus up to two more. Click them to add or remove one (also New time zone… by the add button's arrow). If this computer's zone changes, Day and Week offer to keep your home zone as a column, and Show time too on the travel line adds your flight's zone. Those two go once your computer is on their time; ones you add yourself stay.",
    ),
  },
  "zone-travel": {
    title: say("Travel check"),
    body: say(
      "You seem to be somewhere this computer's clock is wrong for, so its times are off: a flight in your calendar landed there, or, with the location switch on, this computer's location says so. It shows from two hours to 48 hours after landing, and not between legs 12 hours or less apart. Fix the zone in your computer's settings. Show time too adds a column in Day and Week, unless one shows that clock. Not now hides this for 12 hours; Not on this flight (or trip), for good.",
    ),
  },
  "calendar-popout": {
    title: say("Pop out the calendar"),
    body: say(
      "Opens the Calendar in its own window, to keep beside PM or on another screen. You can edit events there, but turn editing on or off in PM's main window, under Settings → Connectors. Changes in one window show in the other. Projects and Open PM go to the main window. It shows nothing while PM is locked and closes when PM quits.",
    ),
  },
  // In the calendar view only: Focus › Upcoming's details pop-up keeps `focus-agenda`'s help.
  "calendar-event": {
    title: say("Event details"),
    body: say(
      "The event's details. People puts contacts on it without inviting them, and Reminder shows it on Focus ahead of time; Project links it to a project. Only PM keeps these. A birthday says whose it is and can be changed there, on the person. Edit, Duplicate (on any calendar you can create events on) and Delete are also in the right-click menu (Shift+F10). With the Finances mod, Add to Finances turns a repeating event into a subscription there. On an invitation, answer Yes, No or Maybe and Google or Outlook tells the organiser. Remove takes an invitation off your calendar (a repeating one, all of it), and tells the organiser you declined. A line at the bottom says what can't be changed and why. On a calendar you can only view, you can ask the owner for edit access, when PM knows who owns it.",
    ),
  },
  // The description's buttons have their own entry (`calendar-description-format`).
  "calendar-editor": {
    title: say("Edit an event"),
    body: say(
      "A greyed field says why. Save sends only what you changed and never overwrites something changed elsewhere meanwhile. The guest box suggests people before you type. PM asks before guests are emailed; Outlook always emails them, and iCloud events with guests can't be changed in PM. You can format the description with its buttons (hover them). Calendar moves the event to another you own; Duplicate makes a copy to change. Switching between all-day and timed resets its own notifications. After a save of one event or one occurrence, Undo (Ctrl+Z, ⌘Z on a Mac) works for a few seconds, unless you changed guests, what they may do, or how it repeats. On an invitation you can change your reply and your own settings; the rest is the organiser's unless they let guests change it.",
    ),
  },
  // The full editor's create mode and the quick box both.
  "calendar-new-event": {
    title: say("New event"),
    body: say(
      "Creates an event straight in Google, Outlook or iCloud, on the calendar you pick. With Google Meet on, or the guest box open, PM suggests who: the people expected, from earlier meetings and the title, then those you meet most. Nobody is emailed unless you add guests and send. Type @ in the title to put a contact on it: only PM keeps the link. New event (or c) opens the full editor; Quick event or task, Shift+C or a click on empty time opens the quick box: type a title and press Enter. Shift+C uses the time under your mouse, or the hour from the next quarter. Clicking away closes it only while it has no title. Birthdays come from Google Calendar or Contacts.",
    ),
  },
  // Behind the add button's arrow, and the window it opens.
  "calendar-bring-in": {
    title: say("Bring in a calendar file"),
    body: say(
      "Reads a calendar file (.ics), as other calendars export, tickets have and invitations carry, and shows what is in it before anything is added. Then it makes those events in the calendar you pick. Nobody is invited or emailed: guests in the file aren't brought along. Repeating events keep their changed and removed dates. An event that is in that calendar already is left alone, so the same file can be brought in again, and one that was stopped goes on where it was.",
    ),
  },
  // New task on the add button, and the Event | Task switch in the quick box. Its own entry: the
  // event's has no room left.
  "calendar-new-task": {
    title: say("New task"),
    body: say(
      "Adds a task to PM; it never goes to a calendar account. New task is the add button in Agenda, or with no account PM can edit, and behind its arrow elsewhere. In the quick box, switch to Task: it takes the day you picked, not a time. It shows on that day, or on today once that's passed, until done, unless Tasks is hidden in your calendar list. More options opens the task editor, where you can add a project or deadline.",
    ),
  },
  // A change to a repeating event and its delete both ask here.
  "calendar-choices": {
    title: say("Which occurrences"),
    body: say(
      "Change a repeating event for this event only, this and the following events, or all of them; a delete offers the same choices. Changing this and the following events makes them a new repeating event in Google, and PM asks whether to move a linked milestone too. A choice that isn't possible says why. In Outlook and iCloud, this and the following events isn't possible yet. PM asks before emailing guests. A delete can be undone for a few seconds (Ctrl+Z, ⌘Z on a Mac).",
    ),
  },
  // The delete of an event that doesn't repeat (a repeating one asks `calendar-choices`), and Remove
  // on an invitation, repeating or not.
  "calendar-delete": {
    title: say("Delete an event"),
    body: say(
      "Deletes the event from its calendar in Google, Outlook or iCloud, asking first whether to email any guests. Undo works for a few seconds (Ctrl+Z, ⌘Z on a Mac); if you quit PM in that time, nothing is deleted. Deleting a birthday here doesn't change Google Contacts or your Google Account. On an invitation it says Remove: that takes it off your calendar (a repeating one, all of it), and the organiser is told you declined.",
    ),
  },
  "calendar-filter": {
    title: say("Which calendars show"),
    body: say(
      "Tick the calendars to show. Unticking only hides one; PM still syncs it. Milestones, Tasks and Pinboard under Personal Manager put your own deadlines, planned tasks and pinboard dates on the calendar. Birthdays shows or hides all of them: the ones Google keeps and those of everyone in People, each person once. Mods that add dates have rows under Mods. The list is in the sidebar, or behind Calendars in the pop-out window.",
    ),
  },
  "calendar-manage": {
    title: say("Make, name and share a calendar"),
    body: say(
      "On a Google account with editing turned on, + makes a calendar and ⋯ changes one of yours: its name, its colour, and who sees it. The first time, Google asks you for another permission for that account; if you say no, editing events goes on as before. Somebody you share with can see only when you're busy, every event, or change events too. PM says who will see what and asks before it shares, and Google emails them. Deleting a calendar and making somebody its owner stay in Google Calendar. Every calendar has the colour Google Calendar, Outlook or Apple's Calendar gives it. With editing turned on, ⋯ changes that colour there too, also for a calendar somebody shared with you; a calendar from a link gets its colour in PM only.",
    ),
  },
  "calendar-waiting": {
    title: say("Changes not sent yet"),
    body: say(
      "Without a connection you can still add, change, move or delete your own events that have no guests. PM keeps each change on this computer and sends it by itself once the calendar can be reached; until then the event has a dashed edge. Open the list to take a change back. PM asks you first when a change has waited for more than a day, comes from a backup, or the same thing was changed in both places: then you choose which version to keep. Anything that could email somebody needs a connection.",
    ),
  },
  "calendar-runway": {
    title: say("The Runway"),
    body: say(
      "Your tasks and milestones in columns by day, from Before today to later, each with a Foreground and a Background lane. A card sits on the day you plan to do it, and unfinished work rolls into Today; undated tasks wait in Parked. Drag a card or use Move…, and tick its box to go from to do, to doing, to done. Options can hide the events, + New task adds one for today, and New window behind its arrow adds a column for a trip or busy week. Right-click a card (Shift+F10) for more.",
    ),
  },
  "calendar-filters": {
    title: say("What this view shows"),
    body: say(
      "Options thins a busy calendar. In Agenda, untick Show done to hide finished tasks, met milestones and past events; late and open work stays. Show events hides the events on the Runway. All-day (Month, Year and Agenda) hides timed events unless a milestone is linked to them. Once there are moods in PM, Colour days by mood shows them in Month and Year: a stronger colour is a better day. The button shows a number or a dot when something is hidden. Week and Day always show every event. PM remembers your choices; Reset General, in Settings → General, shows everything again.",
    ),
  },
  "calendar-description-format": {
    title: say("Format the description"),
    body: say(
      "Buttons for bold, italic, underline, bulleted and numbered lists, a link, and remove formatting: Ctrl+B, Ctrl+I, Ctrl+U, Ctrl+Shift+8, Ctrl+Shift+7, Ctrl+K and Ctrl+\\ (⌘ instead of Ctrl on a Mac). Pasted or dropped text comes in as words only. Click a link to open, change or remove it beside its words; Ctrl+click (⌘-click on a Mac) opens it at once. If a description has formatting PM can't edit, such as a table, you can replace it with plain text. Nothing changes in your calendar until you save.",
    ),
  },

  // Settings
  "settings-api-key": {
    title: say("OpenRouter API key"),
    body: say(
      "Powers chat. Stored only in your operating system's keychain. Get one at openrouter.ai/keys. Keys for other providers are under Your own keys.",
    ),
  },
  "settings-file-choices": {
    title: say("Reading and keeping files"),
    body: say(
      "Which files PM reads in full, and how much of a connected file's text it keeps on this computer. The more it reads and keeps, the more often it finds the right passage; the numbers are estimates from made-up files. Files added to PM itself are always kept whole.",
    ),
  },
  "settings-web-search": {
    title: say("Web search"),
    body: say(
      "Save a Brave Search API key and a Web button appears by the chat box. What you type in that message then goes to Brave with your key, and nothing else does; if you let PM decide when to search, words from what you typed in the chat can go instead. The Focus box can search too, after you press Search the web. This happens even when chat runs on a model on this computer. Brave says it keeps searches for at most 90 days, unless the law says otherwise. Brave charges per search, and PM doesn't count this in its spending. The key stays in your keychain and is never shown again; the switch hides the button without removing it.",
    ),
  },
  "settings-web-search-auto": {
    title: say("Let PM decide when to search"),
    body: say(
      "Off until you turn it on, on each computer. Before each answer, PM asks your chat model whether the web would help, showing it your message, up to three before it and what it last searched for in the chat. If so, the model's search words go to Brave without you pressing Web, even when chat runs on this computer. It never searches by itself for words that include a first name from your contacts. With the assistant on, a line in the Focus box that is about the world is looked up without asking too. Each message takes one extra step, noticeably slower on a local model.",
    ),
  },
  "settings-direct-keys": {
    title: say("Your own keys"),
    body: say(
      "Use your own OpenAI, Google Gemini or Anthropic key instead of OpenRouter; off until you turn it on. These requests aren't zero data retention. OpenAI keeps them in abuse logs for up to 30 days and doesn't train on them unless your project shares data. Anthropic may keep them up to 30 days, or 2 years if flagged (Claude Fable and Opus 5.6 always 30 days), and doesn't train without permission. A free Gemini key lets Google train on them and its staff read them; a paid one doesn't, but Google logs them for a while. Keys stay in your keychain; a mod uses one only after PM asks you.",
    ),
  },
  "settings-anthropic-key": {
    title: say("Anthropic API key"),
    body: say(
      "A key from the Anthropic Console (platform.claude.com/settings/keys). Save and check asks which models it can use and sends one tiny test message. A refused key isn't saved. With no credit or at a spend limit, it's kept: add credit and press Check again. Claude Fable and Opus 5.6 need a workspace with 30-day data retention on.",
    ),
  },
  "settings-gemini-key": {
    title: say("Google Gemini API key"),
    body: say(
      "A key from aistudio.google.com/api-keys. Save and check tests whether it's free or paid; on a paid key this costs a tiny fraction of a cent, not listed in Usage. A rejected key isn't saved. A free key is refused in the UK, the EU, Iceland, Liechtenstein, Norway and Switzerland. PM judges where you are from your computer's time zone, and refuses a free key if it can't tell, such as on UTC.",
    ),
  },
  "settings-gemini-tier": {
    title: say("Free or paid key"),
    body: say(
      "A key is paid when its Google project has billing linked and prepay credit. On a free key, Google uses what you send to improve its products and its staff may read it. On a paid key it doesn't, but still logs requests for a while to check for abuse. If PM can't tell, it treats the key as free. On Linux, PM needs the /etc/localtime link to know where you are, or it won't allow a free key.",
    ),
  },
  "settings-openai-key": {
    title: say("OpenAI API key"),
    body: say(
      "A project key from platform.openai.com/api-keys. Save and check asks which models it can use and sends one tiny test message, costing a tiny fraction of a cent, not listed in Usage. A key with no credit is saved with a note; press Check again once fixed. A refused key isn't saved.",
    ),
  },
  "settings-role-provider": {
    title: say("Who gets the reply"),
    body: say(
      'Each row says who it sends to. OpenRouter rows ask for zero data retention. A row marked "your key" goes straight to that company, without zero data retention unless you arrange it. A free Gemini key where only paid ones are allowed shows as paused. Turn a provider off in Your own keys and its rows leave your lists.',
    ),
  },
  "settings-role-effort": {
    title: say("Effort"),
    body: say(
      "How hard a model thinks before answering, set per row for models on your own key. More effort is slower and costs more. Chat uses the model's default until you pick a level. Background uses Low (or the lowest available) unless you choose otherwise. The line under each row says which applies.",
    ),
  },
  "settings-role-route": {
    title: say("The order of the list"),
    body: say(
      "PM tries the models from top to bottom and never uses one that isn't listed. It moves on only if the one above didn't charge for the request, for example a refused key or a busy service; otherwise it stops and asks you. A daily limit never moves you to another company's paid model, only on to your Local AI row. Mods only use OpenRouter rows, and only if your first cloud row is OpenRouter. Reorder with the buttons; there's no dragging.",
    ),
  },
  "settings-background-key": {
    title: say("Background API key"),
    body: say(
      "An optional second key for background work (sorting suggestions and learning), so you can track that spend separately. While Background uses OpenRouter, leaving this blank uses your main key.",
    ),
  },
  // "search every model on OpenRouter" stopped being true in v3.18.0-alpha (#369), which filters the
  // picker to models with a zero-data-retention endpoint: PM asks for ZDR on every OpenRouter
  // request, so a non-compliant model is not merely leaky, it is uncallable there. That is true of
  // OpenRouter's list only. A provider the person adds with their own key has PM's own short list of
  // that provider's models, with the provider's own terms, and says so (settings-direct-keys).
  "settings-chat-models": {
    title: say("Chat model"),
    body: say(
      "The models that answer your chats, in the order PM tries them. Add one from the picker, which shows prices per million tokens. OpenRouter's list only includes models that offer zero data retention, which PM asks for every time. Your own provider keys and your Local AI row can be in the list too. With several, PM moves to the next when one isn't working.",
    ),
  },
  "settings-background-models": {
    title: say("Background model"),
    body: say(
      "The models that do background work: the Focus briefing, filing suggestions for new files, your Learning You profile, chat titles and summaries, and mods' AI requests. Free models work well. Add several so work carries on when one hits its daily cap. The list works like Chat's.",
    ),
  },
  "settings-assistant-models": {
    title: say("Assistant model"),
    body: say(
      "The models the assistant uses when it reads PM for Focus. It uses Background's list until you give it its own, for example a local model here and cloud models for Chat and Background. If its list only has a local model, nothing it reads goes to a cloud model: when that model can't answer, the assistant stops and says so. The On battery rules never move it.",
    ),
  },
  "settings-indexing-speed": {
    title: say("Indexing speed"),
    body: say(
      "How hard your computer works while indexing files. Fast uses whatever it needs. Gentle pauses between files and works in smaller batches, so your computer stays usable. Calendars and mail don't wait for it: a first copy of a mailbox goes as fast as Google, Microsoft or Apple allow. Changes apply at once, even mid-sync, and never change what gets indexed.",
    ),
  },
  "settings-appearance": {
    title: say("Look and colours"),
    body: say(
      "Pick a look and its Colours, and whether PM is light or dark: Computer follows your device, Sunrise follows sunrise and sunset. Changes apply at once. Text size, font, How much shows and motion are also in Settings → Look.",
    ),
  },
  // The Local AI switch (D7), in "This computer"; while it is off the lists have a "pick a model" prompt.
  "settings-localai-switch": {
    title: say("Local AI"),
    body: say(
      "Turns PM's use of models on your own computer on or off. Off, PM frees your graphics card, and anything set to a local model waits until you pick another. Nothing moves to the cloud by itself. Downloaded models and your server's address and token are kept.",
    ),
  },
  "settings-localai-switch-row": {
    title: say("Local AI"),
    body: say(
      "Turn this on to run AI on your own computer with Ollama, LM Studio or llama-server. PM reconnects at once if it still has your server's address and token, then you choose models again. Forget server and token removes both.",
    ),
  },
  "settings-localai-pick": {
    title: say("Pick a model"),
    body: say(
      "These jobs were set to a model on your computer, and Local AI is off, so nothing does them. PM never moves them to the cloud by itself. Use the cloud model to hand them to the one shown, or turn Local AI back on.",
    ),
  },
  // The parts about this computer, in the page's order, each titled with its heading (sections.ts).
  "settings-localai-start": {
    title: say("Your local model"),
    body: say(
      "Where your local AI stands and what to do next, in four steps: get a model server, get the model, put it to work, check it works. PM suggests one model it expects to fit and be quick enough, or one you already have if nothing listed is at least 15% larger. Nothing downloads or changes until you press a button. Speeds are estimates until you measure them on this computer, which can change PM's suggestion.",
    ),
  },
  "settings-localai-endpoint": {
    title: say("Model server"),
    body: say(
      "The program that runs models: Ollama, LM Studio, llama-server or any OpenAI-compatible server. You run it; PM never installs or starts one. On this computer, everything stays here unless the model runs in Ollama's cloud (PM asks for Local only jobs) or you use Web, when your words go to Brave. A server elsewhere receives the chats you send it, and PM won't send a token and chats unencrypted to a public address. Disconnecting forgets the address, token and chosen models, after asking. “Settings PM's numbers assume” lists what PM's picks expect.",
    ),
  },
  "settings-localai-roles": {
    title: say("Local model for each job"),
    body: say(
      "Choose which local model each job uses. The place of your Local AI row in that job's list decides when it is tried. If it's first, the next row answers when your server isn't reachable, a reply fails or times out before anything is shown, or a request is too long for the window the server gives the model. A background job interrupted by chat waits for your server, unless you let it use the cloud. Each line says what will happen.",
    ),
  },
  "settings-power": {
    title: say("Power"),
    body: say(
      "Power saving makes PM do less by itself: switch it on now, or let it start when you unplug the laptop. You tick what it saves on: reading files gently, checking mail, calendars and files less often, the model on this computer, backups, animations, and light effects. What you ask for still happens at once, and reminders stay on time. A leaf at the top of the window shows that it is on. The page also has what moves to the cloud on battery, and the way to other settings that use power.",
    ),
  },
  "settings-localai-power": {
    title: say("On battery"),
    body: say(
      "When you unplug, PM can send new requests to your cloud model instead, after five seconds, at once, or only at a low charge. That reduces power use by not running inference on your GPU. You pick what moves: chat, background work, the assistant. Only jobs whose list starts with your Local AI row, with a cloud model after it, can move. A short count offers Switch now and Stay here, and PM comes back soon after you plug in. You can also free graphics memory on battery. Moving a model in Ollama's cloud saves no power.",
    ),
  },
  "settings-localai-lifecycle": {
    title: say("Model memory"),
    body: say(
      "Decides when PM frees the memory a local model holds: never, when you quit PM, or after a quiet spell. PM only unloads models it loaded itself, and never changes your server's own settings. PM can only ask Ollama to unload a model; in LM Studio you eject it yourself, and llama-server keeps it until stopped. The battery version is under On battery.",
    ),
  },
  "settings-localai-models": {
    title: say("All models"),
    body: say(
      "Every model PM knows, checked against your computer: whether it fits, its context, memory needed and estimated speed. Speeds are estimates until you use Measure speed, under Your machine. PM can have Ollama, LM Studio (0.4 or newer) or a llama-server started without a model download them; for other servers each model says how. Local models cost nothing per use, so they aren't in Usage & cost.",
    ),
  },
  "settings-localai-downloaded": {
    title: say("Already on this device"),
    body: say(
      "Models on this computer that no server is running yet, each with how to get it running; after that you can pick it under Local model for each job. PM looks in the Ollama, LM Studio and Hugging Face folders, any folder you point it at, and asks your server. It says if it's not allowed to read a folder.",
    ),
  },
  "settings-localai-machine": {
    title: say("Your machine"),
    body: say(
      "PM reads your memory, processor and graphics card, on this computer only, to work out which models would run well. It sends nothing about your hardware by itself. Measure speed times three short answers from a model your server has, to correct the estimates. Results are saved with your PM data, so backups and shared vaults include them. Copy results puts a summary on your clipboard.",
    ),
  },
  "settings-voice-by": {
    title: say("Who writes down what you say"),
    body: say(
      "This computer does it unless you choose a company. Then what you say into PM's text boxes and to the assistant in a talk, and meetings you record, leave this computer and are charged to your key: OpenRouter gives the words when you stop, OpenAI and ElevenLabs while you speak. The Listening sign names the company for as long as it hears you. With the language left on automatic, it is worked out from what is said. Kept on this computer only: another computer starts with its own.",
    ),
  },
  "settings-voice-key": {
    title: say("ElevenLabs API key"),
    body: say(
      "ElevenLabs turns speech into words and reads aloud, and answers no chats, so its key is here and not under AI & Models. PM keeps it in your computer's keychain and tries it before it does, without sending any sound. ElevenLabs may train its models on what you send unless you turn that off in your account there, under Data use. Removing the key puts you back on this computer's own model.",
    ),
  },
  "settings-voice-own": {
    title: say("Only my voice"),
    body: say(
      "PM can learn your voice from six sentences you read aloud, and then leave out what somebody else says into a text box or to the assistant. What it left out is shown, with ‘That was me’ for when PM was wrong. It is no lock: a recording of you sounds like you, so your voice never opens PM and never allows anything. In a talk a spoken yes changes nothing while this is on, and you press the button. PM keeps numbers that describe your voice, encrypted on this computer only, and no sound. Where the app lock is on, PM asks whether it’s you before it learns a voice, forgets it or turns this off.",
    ),
  },
  "settings-voice-tidy": {
    title: say("Tidy up what you said"),
    body: say(
      "Off until you turn it on. After you stop speaking into a text box, your Background model takes out “um”s and repeated words and mends punctuation and broken sentences. The line under the switch names that model, says when your backup does it instead, and who reads your words when it is in the cloud. ‘Back to what I said’ beside the box undoes it, and so does Ctrl+Z (⌘Z on a Mac) right after it. Typing on before it is ready leaves your words as they are. Kept on this computer only.",
    ),
  },
  "settings-voice-model": {
    title: say("Speech model on this computer"),
    body: say(
      "The program and the model that turn speech into words on this computer. Nemotron knows 28 languages; X-ASR knows Chinese and English, is the better one for Chinese, and asks less of your computer. Nothing is downloaded until you press Download, and you can remove it all again. Kept on this computer only: another computer asks again.",
    ),
  },
  "settings-voice-aloud": {
    title: say("PM’s voice"),
    body: say(
      "Who reads the assistant's answers aloud when you talk with it. On this computer a voice you download speaks, and nothing leaves. OpenRouter and ElevenLabs sound more like a person: then each sentence PM says to you goes to them, which can hold anything PM knows, and is charged to your key. Hear it plays a few sentences in the voice you chose. Here you also set how fast it speaks, how long it waits when you pause, and whether you can interrupt it by speaking, which needs headphones. Kept on this computer only.",
    ),
  },
  "settings-voice-aloud-voices": {
    title: say("Choosing a voice"),
    body: say(
      "The voices of the company that reads the answers. You can narrow them down by the kind of voice, its age, its accent, how it sounds, what it is made for and its language. The play button lets you hear one. ElevenLabs keeps a recording of most of its voices, which costs nothing. Any other voice says a few sentences of PM's own, charged to your key like an answer. ElevenLabs' library holds voices that people share: Use adds one to your account there, where it stays when you choose another.",
    ),
  },
  "settings-voice-aloud-here": {
    title: say("Voices on this computer"),
    body: say(
      "PM speaks with the voice that knows the language it is in. Supertonic knows 31 languages, English, German and Hindi among them; Kokoro is for Chinese. Each is downloaded once, when you press Download, and you can remove it again. A voice that isn't downloaded means that you read the answers instead.",
    ),
  },
  "settings-voice-try": {
    title: say("Does this computer keep up?"),
    body: say(
      "PM gives the model a short recording of its own at the speed somebody speaks, twice, and measures how soon the words come, what it asks of your computer, and how many words are wrong. Your microphone stays off and you won't hear anything.",
    ),
  },
  "settings-storage": {
    title: say("Storage"),
    body: say(
      "What PM keeps on this computer: Built in (what PM downloaded), Mods (what each mod keeps) and, if there are any, old vaults set aside.",
    ),
  },
  "settings-storage-old-vaults": {
    title: say("Old vaults and copies"),
    body: say(
      "Vaults PM couldn't open or repair and set aside, and copies from interrupted changes. PM never deletes them itself, and backups and exports leave them out. 'Show in folder' finds one. 'Delete…' asks once, then deletes it with every note in it, which can't be undone. PM won't delete one you're using or may still need.",
    ),
  },
  "settings-storage-builtin": {
    title: say("Built in"),
    body: say(
      "Everything PM downloaded, with sizes. The document engine and active search model are always needed. You can remove photo text recognition to free space and install it again later. A row marked in use is needed by something else, which it names. Local AI models aren't counted here.",
    ),
  },
  "settings-storage-map": {
    title: say("Map in Storage"),
    body: say(
      "Map parts PM fetched as you looked, areas you downloaded, and postcode and town lists that place people on the map. The parts are encrypted and go after 30 days; areas and lists stay until you delete them. 'Map data…' lets you delete them or turn map streaming on or off.",
    ),
  },
  "map-data": {
    title: say("Map data"),
    body: say(
      "What PM may fetch and keep of the map. 'Stream the map' is off until you turn it on, on this computer only; OpenFreeMap and Cloudflare can then see your internet address and the parts you view (their error log may keep them). Fetched parts are encrypted and kept 30 days; 'Clear' deletes them. Downloaded areas work offline but aren't encrypted, so take a whole town, not the streets round a home. 'Show people and your places at town level only while streaming' is on by default, so OpenFreeMap can't tell where people, or you, live. Every area goes to one folder: PM's own, or one you choose. Postcodes and towns come from GeoNames for the whole world at once, so it learns nothing of whom you know; addresses are looked up on this computer. Closing PM drops waiting downloads. Mods can't start downloads or turn streaming on.",
    ),
  },
  "settings-storage-mods": {
    title: say("Mods in Storage"),
    body: say(
      "Each mod and the space it takes (database space is an estimate). 'Uninstall' first shows what goes and what stays; tasks, milestones and notes the mod made are deleted only if you choose. What a mod saved can't be brought back. To reinstall a mod from a file or folder, you need that file or folder.",
    ),
  },
  "settings-storage-mods-remove-all": {
    title: say("Remove all mods"),
    body: say(
      "Uninstalls every mod. Everything they saved goes and can't be brought back. Their tasks, milestones and notes stay; to delete those, uninstall that mod on its own with 'Also delete what it made'. If one draws the map, streaming stops and kept map data and lists are deleted for every vault on this computer. A mod that can't be removed says why; the rest still go.",
    ),
  },
  "settings-language": {
    title: say("Language"),
    body: say(
      "The language PM is shown in: English, German, Hindi or Simplified Chinese. PM loads its windows again when you change it, and comes back to where you were. Your own files, mail and notes stay as they are. It is kept for this computer, so two people who share a vault can each have their own.",
    ),
  },
  "settings-region": {
    title: say("Region format"),
    body: say(
      "How PM and its mods write times, numbers and money: the same as this computer, or the British, American, German, French, Swiss, Indian or Chinese way. When the computer doesn't say which it uses, PM writes the British way. Dates in numbers are always day, month, year, and the names of months and weekdays are in PM's language.",
    ),
  },
  "settings-timezone": {
    title: say("Time zone"),
    body: say(
      "The zone PM counts days in, for 'today', due dates, the briefing and daily spending limits. The Calendar always shows this computer's time. Auto follows your computer; Manual keeps one zone, and Calendar and Focus say when the clock differs. The location switch, off until you turn it on, lets PM check where this computer is now and then to spot a wrong time zone.",
    ),
  },
  "settings-usage-cost": {
    title: say("Usage & cost"),
    body: say(
      "What you've spent on models, estimated from published prices, for the last 30 days and all time. 'Refresh prices' gets the latest, which also reprices past use. 'At least' means some calls couldn't be fully priced. With a daily limit on, a 'Today' line shows spend since midnight against it. Your provider's usage page has the exact figure.",
    ),
  },
  "settings-daily-limit": {
    title: say("Daily limit"),
    body: say(
      "Stops PM sending new requests to one provider once it has logged this much today, until midnight or until you raise or clear it. Off by default; starts at $5. A paused OpenRouter also stops mods' AI calls. Spend can go slightly over, and PM can't see failed replies, use outside PM or other computers, so also set a limit with your provider. PM never switches to another company by itself. Resetting this page keeps your limit; a free key can't have one.",
    ),
  },
  "settings-usage-via": {
    title: say("Which road a call took"),
    body: say(
      "'Via' shows where each call went: OpenRouter, your own key, this computer or Ollama's cloud. Older calls say 'Before PM recorded this'. 'Cached' is cheaper input, 'thinking' is billed as output, and 'refused' counts replies stopped by a safety system (Anthropic only). Models on this computer cost nothing.",
    ),
  },
  "settings-usage-by-mod": {
    title: say("Spend by mod"),
    body: say(
      "What each mod's AI requests have cost, all time, including mods you've removed. A dash means nothing could be priced yet; 'No cost' means only Local AI was used; 'at least' means something is missing. The Mods page's monthly limit is counted separately and can differ a little.",
    ),
  },
  "settings-mods-notice": {
    title: say("Mods notice"),
    body: say(
      "You ticked 'Don't show this again', so the Mods notice is folded to one line. 'Show it again' brings it back. What a mod asks to do is always listed.",
    ),
  },
  "settings-help-mode": {
    title: say("Help mode"),
    body: say(
      "While this is on, the areas PM can explain are coloured: hover one to see an explanation like this one. The ? at the top right of the window turns it on and off too.",
    ),
  },
  "settings-safety": {
    title: say("Safety check"),
    body: say(
      "Looks at a few things that people often leave open: whether this computer's disk is encrypted, whether PM locks, how old your last backup is, and apps, linked devices and keys that haven't been used for a while. It also lists the accounts PM is signed in to. It looks when you open this page, changes nothing and sends nothing. 'That's fine for me' keeps a point quiet until something about it changes. It says what it saw, never that you are safe.",
    ),
  },
  "settings-alpha-releases": {
    title: say("Alpha and beta releases"),
    body: say(
      "From version 4.0.0 on, everybody is offered PM's beta releases. Alpha releases come out more often, with the newest things in them, and have been tried out less. Switch this on to be offered those too: PM then tells you about whichever is newest. If you switch it off while you have an alpha, you keep it until a newer beta is out, because PM never goes back to an older version. It counts for this computer only.",
    ),
  },
  "settings-app-lock": {
    title: say("App lock"),
    body: say(
      "Checks that it's you before PM opens: with Windows Hello, with Touch ID or your password on a Mac, or on Linux in your desktop's own password window, which takes your fingerprint or face too if your system does. Off until you turn it on. Then PM also locks itself when nobody has used it for a while and when your computer sleeps or locks, and “Lock PM” in the search and the tray menu locks it at once. What you were doing stays as it was. It only locks the window: your data is encrypted anyway. If your device can't verify, you can still get in.",
    ),
  },
  "settings-connected-apps": {
    title: say("Connected apps"),
    body: say(
      "Lets an AI app on this computer, such as Claude Code, read some of your PM data, such as tasks or events. Off until you turn it on, on this computer only. You choose what each app may read, and its key is shown only once. Two more ticks let it ask PM's assistant, which answers from what that app may read and nothing else, and leave suggestions that wait for your yes. Two others let it add and change tasks or milestones right away. Each change is listed in Settings, under Assistant with the app's name, and you can undo it there. No app can delete anything or change your calendar. For an app that helps to fix PM, two ticks let it read PM's own report. To change its ticks, revoke it and connect it again. Documents search starts off because it sends your documents' text. The app's AI provider isn't covered by PM's zero data retention, and any program running as you can use the key. Revoke an app to cut it off at once.",
    ),
  },
  "settings-connectors": {
    title: say("Connectors"),
    body: say(
      "Connect accounts and folders so PM can find and use what's in them: Google, Microsoft, Apple, folders on this computer and calendar subscriptions. By company or By kind sorts the same things two ways. Sync everything reads calendars, contacts, email and files side by side, and each thing has its own sync button. Each service connects and disconnects on its own. New calendars start ticked. Sign-in details stay in your keychain.",
    ),
  },
  "connectors-google-multiaccount": {
    title: say("More than one Google account"),
    body: say(
      "Your saved Google credentials work for every account, unless you made the project as Personal: that one only lets in the account that made it, so give another account its own project. If your app is still in Testing, add the new email under Audience → Test users in Google Cloud Console. Then press Add a Google account and pick the account. Testing mode signs you out after 7 days; publishing the app avoids that.",
    ),
  },
  "connectors-everything": {
    title: say("Everything at once"),
    body: say(
      "Links an account's calendar, contacts, files and mail with one sign-in at Google or Microsoft, and lets PM change them too: edit events and documents, make and share Google calendars, send contact changes to Google, file and send mail and make rules. Untick what you don't want. Leave every box Google shows ticked. PM still changes and sends only what you tell it to. An account you linked before shows Allow everything for what it doesn't let PM do yet. Turn any of it off again in its own settings.",
    ),
  },
  "connectors-google-client": {
    title: say("Google sign-in (one-time setup)"),
    body: say(
      "Your own Google Cloud 'Desktop app' OAuth client, pasted once and shared by every Google service. PM ships no Google secret; yours stays in your keychain. It connects nothing by itself. Advanced Protection accounts need 'Advanced Protection account? Use its own project'. Disconnecting one service never cuts off another.",
    ),
  },
  "connectors-google-live": {
    title: say("Search Google live"),
    body: say(
      "Lets an answer search your Google Drive, Gmail and Google Calendar at Google while you wait, beside what PM has synced: files you never chose, older mail, and the newest changes. You tick which. The naming words of your question and its days go to Google; what comes back is used for that answer and not kept. It only reads. It needs a client of its own in Google Cloud, with “Use this client for an AI-powered agent” ticked. Check tells you whether Google answers, and what is missing if not.",
    ),
  },
  "connectors-microsoft-client": {
    title: say("Microsoft sign-in (one-time setup)"),
    body: say(
      "Your own Microsoft (Azure) app's client ID, pasted once and shared by OneDrive, Outlook Calendar, Outlook Contacts and Outlook Mail. It stays in your keychain; there's no secret. It connects nothing by itself: add each account next.",
    ),
  },
  "connectors-ics": {
    title: say("Calendar subscription (iCal)"),
    body: say(
      "Paste a calendar's 'secret address in iCal format': no sign-in needed, and it works with Advanced Protection. PM can read it but not change it. It feeds your agenda, chat answers about your schedule and 'Due soon'. The address is secret and stays in your keychain.",
    ),
  },
  // Apple's iCal group scopes its id (`connectors-ics-apple`); the generic block above keeps the
  // bare key. Without this, subscribing an Apple calendar highlighted in help mode and said nothing.
  "connectors-ics-apple": {
    title: say("Apple Calendar subscription"),
    body: say(
      "Paste your iCloud calendar's public link: in Calendar on a Mac or iPhone, share it, turn on 'Public Calendar' and copy the link. No password needed. PM can read it but not change it. The link stays in your keychain.",
    ),
  },
  // The calendar block went per-provider (`settings-calendar-google` / `-microsoft`) and the key
  // didn't follow it — so the id the UI actually asked for matched nothing, and the text below could
  // never be shown. Both providers now have their own entry.
  "settings-calendar-google": {
    title: "Google Calendar",
    body: say(
      "Sign in with your own OAuth client, then pick which calendars PM shows, answers questions from and uses for 'Due soon'. PM only reads them unless you turn on editing for an account. Without signing in, use a calendar subscription (iCal), which PM can't edit. Tokens stay in your keychain.",
    ),
  },
  "settings-calendar-editing": {
    title: say("Calendar editing"),
    body: say(
      "Lets PM create, change, move and delete events on this Google account that you're allowed to edit, reply to invitations, and more. Google asks for permission: tick both boxes, seeing calendars and changing events. 'Turn off editing' stops PM using it at once. Google keeps the permission until you disconnect the account here (or, if Drive or backups still use it, remove PM at myaccount.google.com/permissions).",
    ),
  },
  "settings-calendar-editing-microsoft": {
    title: say("Calendar editing"),
    body: say(
      "Lets PM create, change and delete events in this Outlook account's own calendars, and reply to invitations. Microsoft asks for permission to change your calendars and to read your mailbox settings: PM reads only the list of your categories there. Outlook always emails an event's guests about a change, so PM says who before you save. Calendars others share with you need a permission of their own, which PM asks for separately. 'Turn off editing' stops PM using it at once.",
    ),
  },
  "settings-calendar-editing-apple": {
    title: say("Calendar editing"),
    body: say(
      "Lets PM create, change and delete events on this Apple Account's calendars. Off until you turn it on, and it needs no new password. PM checks with iCloud before each change and never overwrites something changed there meanwhile. Events with guests can't be changed in PM, because Apple may email the guests. Colours, visibility and guests stay as they are. 'Turn off editing' stops PM changing anything at once.",
    ),
  },
  "settings-calendar-microsoft": {
    title: say("Outlook Calendar"),
    body: say(
      "Sign in to Microsoft with your own app registration, the same one OneDrive uses, then pick which calendars PM shows, answers questions from and uses for 'Due soon'. PM only reads them unless you turn on editing for an account. Tokens stay in your keychain.",
    ),
  },
  "settings-drive": {
    title: "Google Drive",
    body: say(
      "Lets PM find and answer from your Google Drive files, without changing them. It reads each file to build a search index, and keeps that, a short summary, as much of the text as you choose in Settings, under Search, and encrypted copies of the files you choose. To answer a question, it reads up to four files that fit best again, and gives the matching parts to the AI you chat with. You can connect several accounts. Disconnecting one deletes what PM has from it. Tokens stay in your keychain.",
    ),
  },
  "settings-drive-firstsync": {
    title: say("First sync"),
    body: say(
      "The first sync reads every file it can, so a large Drive takes a while and uses bandwidth. Later syncs only fetch changes. Files deleted in Drive stay findable, marked 'source missing'.",
    ),
  },
  "settings-drive-shared": {
    title: say("Shared drives & scope"),
    body: say(
      "Choose what each account indexes. My Drive is all included by default; shared drives are opt-in, by folder or whole. Saving applies at the next sync, and anything dropped stays findable, marked 'source missing'. PM checks Drive when you open it and every 15 minutes; 'Shared with me' about hourly. New items shared with you are only added automatically if you chose 'Everything'. A shared drive you've lost access to keeps its row so you can untick it.",
    ),
  },
  "settings-drive-copies": {
    title: say("Copies on this computer"),
    body: say(
      "PM can keep copies of this account's files, so they open at once and without the internet. At first it keeps the files you open in PM, up to 25 MB each and 5 GB in all; you can allow files of any size. The copies are encrypted and only PM can open them, but the information about a document has a button that saves its copy as an ordinary file. They are in no backup of PM unless you turn that on under Backups. While you are online, PM shows a copy only if it is the newest version. Google Docs, Sheets and Slides are kept as Word, Excel and PDF files, and with a PowerPoint or an older Office file in OneDrive PM also keeps the PDF that shows it. If you may edit a document, you can do so offline too, and PM sends the edit later; below you choose what happens when it was changed there as well, and whether the documents you edit become documents of PM's own. Disconnecting the account deletes its copies.",
    ),
  },
  "settings-drive-report": {
    title: say("Sync results"),
    body: say(
      "What the last sync indexed, updated or removed, and what it couldn't, with why. Skipped files don't stop the rest. If you stopped early, what's done is kept; sync again to finish.",
    ),
  },
  "settings-onedrive": {
    title: "OneDrive",
    body: say(
      "Lets PM find and answer from your OneDrive files, without changing them. It reads each file to build a search index, and keeps that, a short summary, as much of the text as you choose in Settings, under Search, and encrypted copies of the files you choose. To answer a question, it reads up to four files that fit best again, and gives the matching parts to the AI you chat with. You can connect several accounts. Disconnecting one deletes the copies. Tokens stay in your keychain.",
    ),
  },
  "settings-onedrive-firstsync": {
    title: say("First sync"),
    body: say(
      "The first sync reads every file it can, so a large OneDrive takes a while and uses bandwidth. Later syncs only fetch changes. Files deleted in OneDrive stay findable, marked 'source missing'.",
    ),
  },
  "settings-onedrive-scope": {
    title: say("What OneDrive indexes"),
    body: say(
      "The whole drive is indexed by default, or choose folders. Saving re-syncs; files that drop out stay findable, marked 'source missing'. Your files stay in OneDrive.",
    ),
  },
  "settings-onedrive-report": {
    title: say("Sync results"),
    body: say(
      "What the last sync indexed, updated or removed, and what it couldn't, with why. Skipped files aren't lost. If you stopped early, what's done is kept; sync again to finish.",
    ),
  },
  "settings-local-folders": {
    title: say("Folders on this device"),
    body: say(
      "PM indexes documents in folders you choose, so they turn up in search. It only reads them, and watches for changes. To answer a question, it reads up to four files that fit best again, and gives the matching parts to the AI you chat with. Removing a folder stops the watching; what's indexed stays findable. You can't add a folder inside one already watched, or containing one, except a hidden or other always-skipped folder.",
    ),
  },
  "settings-icloud-drive": {
    title: say("iCloud Drive"),
    body: say(
      "Finds iCloud Drive's folder on this Mac or PC and adds it to the folders PM watches. Apple offers other apps no sign-in for iCloud Drive, so there is nothing to sign in to, and Linux has no such folder. Files that are only in iCloud aren't downloaded unless you choose that on the folder's row.",
    ),
  },
  "settings-local-report": {
    title: say("Folder sync results"),
    body: say(
      "How many files the last scan indexed, updated or dropped, and any it couldn't read. Sync again to retry. Files deleted from disk stay findable, marked 'source missing'.",
    ),
  },
  "chat-queue": {
    title: say("Messages waiting to send"),
    body: say(
      "Keep typing while PM answers: press Enter and your message waits its turn, up to three at once. Click one to edit it (sending pauses meanwhile), or × to remove it. If one fails to send, the rest wait. Queued messages are lost if you close PM or switch chats.",
    ),
  },
  "documents-duplicates": {
    title: say("Checking for duplicates"),
    body: say(
      "Finds documents you have twice by comparing contents, not names. It checks new arrivals by itself; 'Check the whole library' compares everything and takes longer. Each pair says why it was flagged, so open both before acting. 'Remove this one' removes only the one it names; for a file in a connected account, PM drops its own entry and never touches the file.",
    ),
  },
  "settings-data": {
    title: say("Your data"),
    body: say(
      "Your documents and chats (Markdown files) and PM's encrypted database live in the folder shown; 'Open data folder' opens it. In a private vault the files aren't encrypted unless you turn on 'Encrypt your files too', so rely on disk encryption; shared vaults always encrypt them. If you've moved or joined a vault, PM's settings folder is listed separately, so back up the right one. 'Wipe deleted data', on by default, overwrites what you delete from the database. 'Clean up now' writes the database again with only what you still have, under a new key, so old pieces of it can't be read any more. 'Export' gives readable Markdown, or an encrypted .pmbackup that needs a passphrase.",
    ),
  },
  "settings-record": {
    title: say("What PM records"),
    body: say(
      "PM notes what failed, what took over a second, when its window stood still and whether it closed properly, on this computer only. If you say yes to it, it also notes which tabs you use, what you have PM do, and when, but not your words or names. PM sends it nowhere. Only when you ask on Focus why something went wrong, the AI model behind PM's assistant is told which part of PM failed and on which day, without your names or words. 'Make a report' puts the last days together as text you can read, then save or copy. The report to send has nothing private in it, so anyone can send it to get a fault fixed. The one for yourself can also have what you did in PM and what errors said, which can name your files, projects and accounts. It is kept for 90 days, then only as daily counts, and isn't in backups.",
    ),
  },
  // Help mode highlighted the most destructive surface in Settings and then showed nothing on hover
  // — the one place where "what does this actually do?" most deserves an answer.
  "settings-remove-data": {
    title: say("Remove PM data"),
    body: say(
      "Erases what you tick from this computer, and it can't be undone. 'Downloaded components' is safe: they download again. Your vault and database are your documents, chats and projects. Removing keychain secrets removes your keys and sign-ins, so the vault can't be opened again. Back up first if unsure; existing backups aren't touched.",
    ),
  },
  "settings-vault": {
    title: say("Vault mode"),
    body: say(
      "Private (what most people want) ties the vault to this computer's keychain: nothing to remember. The database is encrypted; your Markdown files aren't unless you turn on 'Encrypt your files too'. Shared protects it with a passphrase, always encrypts the files, and lets other Windows accounts open it, one writing at a time. A lost passphrase can't be recovered. Only Windows can create a shared vault; macOS and Linux can open one.",
    ),
  },
  "settings-vault-files": {
    title: say("Encrypt your files too"),
    body: say(
      "The database is always encrypted; this also encrypts your documents, chats and saved photos. Off unless you turn it on, with no password and no slowdown. Other programs can no longer read the files, and if the keychain is lost, only a PM backup brings them back. Turn it off any time, or use 'Export' for plain copies.",
    ),
  },
  "settings-vault-share": {
    title: say("Share with other accounts"),
    body: say(
      "Pick a passphrase and which accounts on this PC may open the vault; PM moves it where they can reach it. They join with the passphrase. Each person connects their own AI key and cloud accounts.",
    ),
  },
  "settings-vault-join": {
    title: say("Open an existing shared vault"),
    body: say(
      "Open a shared vault on this PC, or one copied from another computer, with its passphrase. Your current vault is set aside and you can go back any time. If PM can't reach the folder, its owner must give your account access (on Windows, under Manage sharing).",
    ),
  },
  "settings-backup": {
    title: say("Encrypted backup"),
    body: say(
      "Scheduled, encrypted backups to Proton Drive, Google Drive, a folder or a USB drive. They run when PM is unlocked and idle, a passphrase is set and nothing is syncing. A missed destination is retried, and a line at the top of PM says why. Old backups beyond the number you keep go to the trash on Proton and Google Drive, but are deleted for good from a folder. Proton Drive needs Proton's proton-drive tool.",
    ),
  },
  "settings-backup-folder": {
    title: say("Backups in a folder or on a USB drive"),
    body: say(
      "Saves encrypted backups to a folder or USB drive. A folder on the same disk as PM won't survive that disk failing. PM adds a small .pm-backup-folder file to recognise the drive. It only deletes this vault's oldest backups beyond your number, for good. Anyone with the drive can see names and sizes but needs your passphrase to open them. Stop using this folder keeps the backups there.",
    ),
  },
  "settings-backup-mod-data": {
    title: say("Mods in your backups"),
    body: say(
      "What mods save goes into your backups unless you turn this off; then a restored mod is empty. Exception: if your board moved from PM into the Pinboard mod, the backup still holds it as it was then. Mods' passwords, API keys and connected apps are never backed up or exported, so enter them again after a restore.",
    ),
  },
  "settings-backup-copies": {
    title: say("Copies of cloud files in your backups"),
    body: say(
      "PM can keep copies of your Google Drive files (Settings, Connectors). They are in no backup unless you turn this on, because Google Drive still has the files. Every backup holds all of them, so your backups grow by their size, as often as PM keeps one. What is only on this computer is in every backup either way: documents you made in PM, an edit that isn't in Google Drive yet, and a version of yours that lost to a later change.",
    ),
  },
  "settings-license": {
    title: say("Licence"),
    body: say(
      "PM is free, open-source software under the GNU AGPL v3. You may use, study, share and change it; networked versions must offer their source. The link opens the code on GitHub.",
    ),
  },
  "settings-developer": {
    title: say("Developer mode"),
    body: say(
      "Adds a read-only Dev tab and shows technical details across PM, for finding problems. It also allows unsigned mods, so it applies to this computer only, never through a backup or shared vault. Turning it off pauses unsigned mods. Off by default.",
    ),
  },
  "settings-developer-languages": {
    title: say("More languages"),
    body: say(
      "PM is being translated into German, Hindi and Simplified Chinese. With the switch on, you can choose one of them here, under General and at the start of the setup. Some texts may still read oddly. Turning it off puts PM back into English. It is kept for this computer and needs no developer mode.",
    ),
  },
  "settings-developer-api": {
    title: say("API version"),
    body: say(
      "The mod API version PM serves. Mods built for older versions still in support run, marked 'built for an older PM'. Experimental methods may change in any version.",
    ),
  },
  "settings-developer-endpoints": {
    title: say("Endpoints"),
    body: say(
      "Everything a mod can ask PM for or be told, with the permission needed and the version it was added, deprecated or removed. It comes from PM itself, so it matches what PM does.",
    ),
  },
  "settings-developer-limits": {
    title: say("Limits"),
    body: say(
      "The fixed limits on every mod: calls per second, call size, storage and how fast it grows, and waiting events.",
    ),
  },
  "settings-developer-running": {
    title: say("Running now"),
    body: say(
      "Whether mods are sealed off from the network (and if not, why), how many connections were refused, and each open mod's events sent, acknowledged and dropped. 'Refresh' updates it.",
    ),
  },
  "settings-developer-testmods": {
    title: say("Load a test mod"),
    body: say(
      "Try a mod from an unpacked folder while you build it. PM doesn't change the folder, and you type its id to load it. It reloads when you save, lasts until PM restarts or developer mode goes off, and isn't backed up. Packed .pmmod files install from the Mods tab.",
    ),
  },
  "settings-developer-testkeys": {
    title: say("Test keys"),
    body: say(
      "Give a test mod a real key to try a service. PM sends it only to the site the mod declares; the mod never sees it. It's removed when the mod is unloaded, PM restarts or developer mode goes off, and isn't backed up.",
    ),
  },

  // Developer mode (issue #78) — read-only inspection
  "dev-system": {
    title: say("System & build"),
    body: say(
      "App and database versions, search models, splitter version and document engine status: a quick health check.",
    ),
  },
  "dev-counts": {
    title: say("Table counts"),
    body: say("How many rows each table holds, to confirm the search index is filled."),
  },
  "dev-tables": {
    title: say("Raw table browser"),
    body: say(
      "Browse the database, newest first, without changing it. Only some columns show, and personal or long content is cut short or hidden.",
    ),
  },
  "dev-phone": {
    title: say("Linked phone"),
    body: say(
      "Link PM on your phone with this computer. Link a phone shows a code: scan it in PM on the phone, and check that both show the same six digits. Then tasks, projects and the Pinboard are the same on both within seconds, wherever the two are online, and your phone’s health data comes here. Mail and calendars are not sent, and passwords never are. What changed while the two were apart is told when they next meet; if both changed the same thing, the later change stays and the other one is kept under Changed on both. Remove ends a link at once, and the phone deletes what it has from this computer. PM for Android is still being tested and can’t be downloaded yet. A link goes on while developer mode is off.",
    ),
  },
  "dev-assistant-log": {
    title: say("Assistant log"),
    body: say(
      "Off until you turn it on. It keeps each line you type in the Focus box word for word, with what the model wrote, what PM suggested or answered, and whether you said yes, no or changed it. Use it to show why the assistant read something wrongly: copy one line, or tick it in a report. It stays in PM's encrypted store on this computer for 90 days, isn't in backups, and stops while developer mode is off.",
    ),
  },
  "dev-work-log": {
    title: say("Work in other AI apps"),
    body: say(
      "A trial. Claude, ChatGPT, Gemini or another AI app writes its status into a Google document, one for each app, and the assistant reads it with the rest of PM: what waits on you, what is being worked on and what is finished. Copy the prompt into the app, then paste the link to the document it made. PM remembers the lines until you press Stop and forget. It keeps reading when developer mode is off.",
    ),
  },
  "dev-flights": {
    title: say("Travel check: flights in your calendar"),
    body: say(
      "Counts what your Google events say about flights, a year back and ahead, and lists flights found from 30 days ago to 30 days ahead. No titles, places or guests are shown. Older events only gain time zones when Google changes them, so trust recent counts.",
    ),
  },
  "dev-corrections": {
    title: say("Corrections log"),
    body: say(
      "Every change you've made to a suggested project, tag or importance, before and after. PM learns your filing habits from these.",
    ),
  },
  "dev-retrieval": {
    title: say("Retrieval explain"),
    body: say(
      "Type a question to see which document passages chat would use and how each scored. Nothing is changed.",
    ),
  },
  "dev-sandbox": {
    title: say("Sidecar sandbox"),
    body: say(
      "Shows whether the helper that reads your files is locked away from the network and most folders, so a harmful file can't reach the internet or your vault. If it can't be fully locked, it still runs, 'degraded' or unconfined, with a reason and an SBX code. Include that code in problem reports (see ERROR_CODES.md on GitHub). Development builds can test that the network is blocked.",
    ),
  },
  "dev-calendar": {
    title: say("Calendar sync state"),
    body: say(
      "Calendar connections, whether Google sign-in is set up, the sync range and last sync. Tokens and feed addresses are never shown.",
    ),
  },

  // Focus view & projects (Step 5)
  "focus-header": {
    title: say("Focus"),
    body: say(
      "Your home screen: every active project on one page, so you can pick what to do next.",
    ),
  },
  "focus-cards": {
    title: say("Your projects"),
    body: say(
      "Your active projects, most pressing first. Each has one status that says whether to look at it now. Use Sort to change the order, and hover a project or status for more.",
    ),
  },
  "focus-sort": {
    title: say("Sort your projects"),
    body: say(
      "Smart, the default, puts due-soon projects first by date, then the rest by importance; ties go to one with a meeting today or tomorrow, then the one you worked on last. Or sort by Deadline, Importance, Size or Recent active. ↑/↓ reverses the order. Your choice is remembered on this computer.",
    ),
  },
  "event-reminders": {
    title: say("Reminders of events"),
    body: say(
      "Events you asked PM to remind you of, with who is coming. Set it in an event's details in the Calendar: on the day, or up to a month before. A name opens that person. Got it puts the line away; a repeating event comes back the next time. PM doesn't send notifications outside its window, and your calendar's own notifications stay as they are.",
    ),
  },
  "adds-up": {
    title: say("What adds up"),
    body: say(
      "Facts that say little alone and something together: a mail nobody has answered and a task due soon that it is about, somebody you meet and what you owe them, something not started and a full calendar until then. PM finds them by fixed rules, without AI, in your tasks, calendar, people and mail, and nobody else gets to see them. Click a name to check it. Not today puts a line away until tomorrow; Got it until something about it changes. Switch them off under Panels.",
    ),
  },
  "focus-strip": {
    title: say("Line of the day"),
    body: say(
      "One line a day. While the assistant is on it is PM's pick: an entry of a document you watch, or a story you saved in News. On a day with much in it, PM picks a quote or a reminder, or leaves the place to your own quotes. The words are the entry's own, with what it says under Check and Source; PM hasn't checked them. Later sends it away for a week. A line that was shown isn't picked again for 30 days. Switch it off under Panels.",
    ),
  },
  "focus-briefing": {
    title: say("Today's briefing"),
    body: say(
      "A short AI summary of what to focus on today, from your tasks, deadlines, this week's calendar, quick wins and quiet projects. It updates when they change and at least hourly; Refresh rebuilds it now. Click a line to open what it is about; an event is shown in Upcoming, if it is there. Tick a task where it stands. With the assistant on, its plan for the day shows here instead, and ✕ beside a point under Worth knowing dismisses it for a month. Show more stays as you left it.",
    ),
  },
  "mail-today": {
    title: say("Mail with today's plan"),
    body: say(
      "How many conversations have new mail since yesterday, how many wait on you and on others, and up to three that have waited longest for you. A number opens that list in Mail, a line opens the mail. ✕ takes one off until a newer mail comes in it. PM works this out on this computer, with no AI, and only for accounts you let the assistant read. Switch it off in Settings, Assistant, under Daily plan.",
    ),
  },
  "focus-today": {
    title: say("Today's tasks"),
    body: say(
      "Tasks planned or due today, unfinished ones from earlier, and milestones due or late. Tick to move a task from to do, to doing, to done; click a title to edit it; + New task adds one for today. It matches the Runway's Today column, and follows its Show done: Hide completed here hides them there too.",
    ),
  },
  "focus-suggest": {
    title: say("Suggest attributes"),
    body: say(
      "AI suggests a size, a blocker and, if your documents mention one, a deadline. Nothing changes until you confirm it in Triage.",
    ),
  },
  "focus-box": {
    title: say("Say what you mean"),
    body: say(
      "Type in plain words. Say something's done and PM ticks it off, say how you want reminders and it saves that, or ask a question and it opens a chat. It asks before crossing anything off. With the assistant on, it answers questions about your own things right here, and adds, moves, renames, ticks off or deletes tasks when you ask: you see the change first, and can undo it. It moves an event or fills in a new one too, and the Calendar does the rest. Say email Ann that Thursday works and the Mail tab opens with it written, for you to read and send. Your next line can go on from the last. One for the web is looked up by a chat that sees nothing in PM, after you press Search the web; the answer comes back here. Ask about PM itself too: what it can do, how something works, where it is, why something went wrong, or what you wish it could do.",
    ),
  },
  "focus-talk": {
    title: say("Live talk"),
    body: say(
      "Speak with the assistant and hear it answer. Press this and say what you would type: PM notices when you have finished, answers aloud, and listens again. In a loud room, press Done when you have finished. Before it changes anything it says what, and you say yes or no, or press the button. Stop makes it quiet, Pause closes the microphone, and “Goodbye” or End talk finishes. The microphone is open only while this bar says so, and closes when you leave the page or hide the window. Needs the Voice mod and the assistant. Whose voice it is, and where your words go, is in Settings under Voice.",
    ),
  },
  "focus-box-input": {
    title: say("Type here"),
    body: say(
      "Type and press Enter. PM works out whether you're marking something done, asking for a change, setting a preference or asking a question. Suggestions wait for you to confirm, even if you switch tabs.",
    ),
  },
  "focus-agenda": {
    title: say("Upcoming"),
    body: say(
      "What is next: events from your calendars, open tasks, milestones, birthdays and dates your mods add, as on the Calendar. What you switch off in the Calendar's list (tasks, birthdays, a mod) is off here too. Click a task to edit it or a milestone to open its project; PM can't change events here. A project with no milestones shows 'Due soon' if a one-off event in the next week is linked to it or names it. Open an event to choose its project. Connect or sync in Settings → Connectors.",
    ),
  },
  "focus-card": {
    title: say("Project"),
    body: say(
      "A project, its status and what's behind it: documents, priority, size, next milestone, blocker and last activity. 📅 shows its next meeting or the event behind its status. Click the name to open it, or Triage to set its details. Right-click (Shift+F10) to open, archive, merge or delete; Merge into… and Delete… ask you to type the name.",
    ),
  },
  "focus-status-badge": {
    title: say("Status"),
    body: say(
      "Due soon = a deadline is near. Quick win = small enough to finish fast. Take a look = it's gone quiet. Blocked = waiting on another project. On track = nothing needed now. A project due within seven days and untouched for seven or more also says for how long.",
    ),
  },
  "focus-triage": {
    title: say("Triage a project"),
    body: say(
      "Set a size ('quick' makes it a Quick win), priority (Auto shows no tag), blocker (makes it Blocked) and milestones, its deadlines. 'Use it' fills in AI suggestions for you to check before saving. 'Merge into…' moves everything into another project and deletes this one.",
    ),
  },
  "project-milestones": {
    title: say("Milestones"),
    body: say(
      "The project's deadlines. Set progress from each one's menu; the nearest not Done drives 'Due soon'. One in progress for over two weeks says so, here and in the briefing; Not now quiets it for a week. Reorder with the arrows; × removes, after asking. One linked to a calendar event (📅) takes its date; Unlink makes the date yours to edit, but you can't link it again. Right-click (Shift+F10) for the same.",
    ),
  },
  "project-people": {
    title: say("People"),
    body: say(
      "The people linked to this project. Click one to open their record in People, where the same link shows under Projects. Add a person looks through the people you have; × takes one off the project and changes nothing else.",
    ),
  },
  "task-people": {
    title: say("People on a task"),
    body: say(
      "Who this task is for, or about. Their names show on the task in its project, and the task shows on their record in People until it is done. PM's assistant and your chats know it where they may read both your tasks and your contacts. The people aren't told, and mods and connected apps that read your tasks don't see it.",
    ),
  },
  "person-tasks": {
    title: say("Open tasks"),
    body: say(
      "The tasks you put this person on that aren't done yet, parked ones too. Click one to open it: that is also where you put people on a task or take them off.",
    ),
  },
  "project-tracked": {
    title: say("Lists you track"),
    body: say(
      "Spreadsheets whose rows are milestones in this project. PM reads one again after a sync finds it changed, or with Read now. A row that changes changes its milestone; what you changed in PM stays until then. When rows go from the list, PM asks whether to keep their milestones. Change… sets the columns and the project, Stop… ends it. PM never writes in the spreadsheet.",
    ),
  },
  "project-entries": {
    title: say("From documents you watch"),
    body: say(
      "Entries of watched documents that were filed in this project, newest first, and what the work log of your other AI apps says about it. Choose another project under an entry to move it, or No project to take it out. The document they come from isn't changed.",
    ),
  },
  "project-meetings": {
    title: say("Meetings"),
    body: say(
      "Upcoming events linked to this project; open one to change or remove the link. Under Might belong here, events named after the project wait for Link or Not this project. Links are kept only in PM; your calendar doesn't change.",
    ),
  },
  "project-resize": {
    title: say("Resize the panel"),
    body: say("Drag to make the panel wider or narrower. PM remembers the width on this computer."),
  },
  "project-sidebar": {
    title: say("Project panel"),
    body: say(
      "This project's milestones, tasks, people and meetings, with its files and a chat that uses this project only. Drag the left edge or the divider to resize.",
    ),
  },
  "project-milestones-panel": {
    title: say("This project's milestones"),
    body: say(
      "Deadlines and tasks, editable here. The nearest unfinished milestone drives 'Due soon'. Drag the divider under it to give this more or less room than the files.",
    ),
  },
  "project-split": {
    title: say("Resize milestones and tasks vs files"),
    body: say(
      "Drag to share the panel between milestones and tasks (top) and files (bottom). PM remembers it on this computer.",
    ),
  },
  "project-tasks": {
    title: say("This project's tasks"),
    body: say(
      "To-dos for this project, the same ones as on the pinboard and Runway. Type one and press Enter, with a deadline if you like; More… opens every option. Tick to go from to do, to doing, to done, and ✎ to edit. Deleting the project keeps its tasks. Right-click (Shift+F10) for more, including Delete task…, which asks first.",
    ),
  },
  "project-chat": {
    title: say("Project chat"),
    body: say("A chat that only uses this project's documents."),
  },
  "project-files": {
    title: say("Project files"),
    body: say(
      "This project's documents, including ones marked Linked from other projects; the project chat answers from these. Right-click a file (Shift+F10) to open it, copy its title or delete it.",
    ),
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
