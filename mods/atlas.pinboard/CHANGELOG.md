# Changelog

The Pinboard's own history. Its version is the one in `manifest.json`, separate from PM's (spec D12): a
change that touches only this folder bumps this version and adds an entry here.

## 1.7.2

- When you speak a note and PM only takes your voice (Settings, Voice, "Only my voice"), what somebody else said stays
  off the board. It's shown beside the card, with "That was me" for when PM was wrong.

## 1.7.1

- With a phone linked to PM, a card changed on the phone shows on the open board at once.

## 1.7.0

- The board fills the whole tab, with the same narrow margin on every side. The gap at the right and the bottom is
  gone, in an opened folder too.
- Standard colours are lighter in dark mode, and a card's colour shows more. They were nearly black.
- In Skylight, Daybook and Plain the board's dots are where cards snap to. They were half a square off.

## 1.6.3

- In German, Hindi and Simplified Chinese too, in the language PM is set to (Settings, General). An older PM shows
  it in English, as before.

## 1.6.2

- The names of months and weekdays in the date picker follow PM's Region format (Settings, General). An older
  PM leaves it to the computer, as before.

## 1.6.1

- A saved note that nobody has filed yet "waits to be reviewed": PM's Review tab is part of Documents now.

## 1.6.0

- One add button, as on the Calendar: "+ Note" adds a note, and the arrow beside it adds a timeline, a folder
  or a task list. They were four buttons in a row.

## 1.5.2

- When PM has tidied up what you said, the sign beside the note says so, with "Back to what I said".

## 1.5.1

- Words that come after you have gone on somewhere else in PM are saved too: a milestone's name lost its last
  ones.
- "Listening" stays on screen when the note you speak into is scrolled off the board.

## 1.5.0

- Speak instead of typing. With the Voice mod on, the microphone is on every text box of the board (notes,
  titles, lists and timelines), and its shortcut works here too. PM listens; the Pinboard gets the words.
- Needs a PM with mod API 1.9.

## 1.4.0

- The cards wear the same colours in every look again, light and dark: the ones they had before the looks
  came. "Standard colours", at the top of the Pinboard, turns that off for a look's own colours.
- In Skylight's own colours, the notes no longer all come out the same grey in the dark, and are clearer
  in the light.

## 1.3.0

- Alt with an arrow key moves the card you are on, and Shift with an arrow key resizes it, on the board
  and on a folder's own board. A run of steps is one undo. The card's menu shows the keys.

## 1.2.0

- In Skylight, the cards are clear glass, as in PM.
- PM's high contrast setting draws the edges here too.
- A soft light follows the pointer and a click leaves a mark, when Motion is Full.

## 1.1.0

- The Pinboard wears PM's seven looks, light and dark, with their own faces: tape, cuttings, flight
  strips, panes, plain lines, colour blocks or sticky notes.
- How the board works is behind a question mark beside its name.

## 1.0.7

- Renaming a milestone on a linked timeline no longer puts its old date back when the date was moved
  elsewhere in PM, and changing the date no longer puts an old name back.
- A linked timeline now reads its milestones again as soon as one changes elsewhere in PM.

## 1.0.6

- On Linux, Shift+Tab now works in the Markdown note editor: it outdents a list line and goes back a
  cell in a table. In either editor, Esc then Shift+Tab leaves the note.
- The arrow keys now reach the greyed-out rows of a right-click menu, so a screen reader can say they
  are there. Pressing one still does nothing.

## 1.0.5

- The keyboard reaches the cards. Tab stops at one card, then what is inside it, and the arrow keys,
  Home and End go from card to card, top to bottom and left to right. Enter opens a folder or starts
  typing in a card.
- Shift+F10 or the Menu key opens a card's menu on the card itself, and Esc puts you back on it, after
  a right-click too. Deleting a card moves you to the next one.
- A card's menu can now move it into a folder. Opened from the keyboard or a screen reader, it can
  also move the card left, right, up or down one square and make it wider, narrower, taller or
  shorter. A card inside an open folder has a menu for the keyboard, with Move out to the board. Undo
  takes any of these back.
- A card the keyboard is in is drawn on top of any card lying over it, also while you type in it.
- With PM's Reduced motion setting on, the Pinboard's animations now rest, as they already did with
  your system's setting.

## 1.0.4

- Backspace now leaves a list the way it does in Google Docs. The first press at the start of an item
  takes off its box or bullet (a nested item moves out a level first), and the next removes the line
  and puts the cursor at the end of the item above. Before, the bullet came straight back. Delete at
  the end of an item now pulls the next line up into it.
- Boxes, bullets and numbers work in table cells. The list buttons and their shortcuts act on the
  cell with the cursor, or on every cell you have selected, and typing [] at the start of a cell
  makes a box you can tick. "To tasks" takes those boxes too. A cell holds one marker, saved as
  ordinary text ("[ ] milk"), so the note still reads as a table everywhere else. A cell that already
  began with "[ ] " now shows it as a box. A number a cell starts with stays yours ("2024. Budget"
  keeps its year): the buttons treat numbers as a list only when the cells count 1, 2, 3.
- Backspace and Shift+Tab on a nested item with its own items under it and more below no longer do
  nothing.
- In a note with formatting the document view can't keep, the list buttons no longer break a table:
  they work on the cell with the cursor, or leave the table as it is.

## 1.0.3

- The Pinboard no longer draws its name a second time. PM's bar above it is its title, and its tools
  now sit in one row under that bar, so the board gets more room. The sentence about the board is
  one line that gets cut short in a narrow window (the whole of it shows when you hover it). A
  warning that your board isn't being saved still shows in full at every Depth, on a line of its
  own if the window is narrow.
- The Board size line shows at Power Depth, and at every Depth once the board is 80% full, when it
  also says "nearly full" in words. Before it showed at Standard too.
- Scrollbars no longer stay on when every card fits. The board used to fill the window's space to
  within a scrollbar's width, so on some window sizes the vertical and the horizontal bar each held
  the other up and neither went away after you moved the cards back. The board now always leaves a
  scrollbar's width on both sides (at most one column and one row less than before), so a bar can
  never be the reason for another. A card placed against the right edge also no longer adds a
  horizontal scrollbar when the board scrolls down. Where you put each card is still what is stored.
- A keyboard no longer gets stuck in a note's text. Tab and Shift+Tab move on to the next or previous
  control when they would change nothing (plain text), still move between table cells and indent
  list items, and Esc then Tab (or Shift+Tab) always leaves the note, in both note editors. The
  note says so in its description, and in its help. Clicking back into the text after Esc makes Tab
  the note's again.

## 1.0.2

- A click on a card that is drawn on top of another card or on top of a folder no longer puts
  them into a folder. When your window is narrower than your board, the Pinboard draws the cards
  that do not fit moved over, and one could land exactly on another card of the same size or on a
  folder; pressing and letting go on it, without moving it, then folded the two into a new folder or
  filed the card away. A card is now filed or folded only when you move it to a new place. While you
  drag a card that has not left its place, no folder is ringed as a drop target. Where you put each
  card is still what is stored.

## 1.0.1

- The manifest now says `"answersSuspend": true`: the Pinboard saves what you were typing when PM
  is about to close it (on a tab switch, a pause, an update, an uninstall, a vault switch, turning on
  the app lock, or a quit) and
  tells PM when that is done. PM 3.188 waits for that answer only from a mod that says it gives one,
  so without this line PM would close the board without waiting for your last edit. Nothing else
  changes. 1.0.0 was never published; 1.0.1 is the first version people install.

## 1.0.0

- The Pinboard, PM's planning board as a mod: notes, task lists, timelines and folders on one free
  board you arrange by dragging, with the folder games, notes you can save as documents, and your
  dated timeline entries on the Calendar. It wears PM's theme, text size and colour-blind palette.
- Credits the person who made it: `authors` names Bobby Yu, shown after the publisher ("Made by Atlas
  · author: Bobby Yu"). `authors` is for credit only; the publisher (Atlas) is still what pins updates.
- Your board and its three preferences are kept in the mod's own storage (and in your backups), not in
  PM's settings. "Ask before deleting" moved from Settings into the Pinboard's header.
- A link in a note opens in your browser only when it is an https address to a website. A mail
  link, an http link, an address made of numbers, `localhost` and a name with no dot are drawn as
  plain text you can still select and copy, and a click does nothing.
- Your board is looked after: opening it never rewrites it, and only what you change is saved (a
  card that did not fit this window's width is drawn moved but stays where you put it in what is
  stored). A board saved by a version of the Pinboard this one does not know is shown as unreadable
  and left exactly as it is. Cards and fields this version cannot read are kept when you save.
- A board has a size limit of 1 MB for one save, and the header shows how full it is. Past it the
  Pinboard says "This board is too big to save" and keeps your change on screen until you make room.
- The Markdown view of a note (the editor you get when the rich one cannot keep a note exactly) now
  looks right, and it keeps your cursor and selection.
- If something else changed the board while the Pinboard was open (a project was renamed, say), the
  Pinboard reads it again and adds your changes to it instead of saving over it. What is not saved
  yet is saved when PM closes the tab.
- A drag that leaves the window still ends where you let go. The dates on your Calendar are sent
  every time the Pinboard opens, and again whenever a saved change touches a dated entry.
- A project name typed into a timeline that PM does not know makes PM ask you first before it
  creates a new project, instead of making the project on its own.
- `publisher.commit` stays all zeros in the source tree (a manifest cannot hold the hash of the commit
  that contains it). `pack-mod --commit <sha>` stamps the real one into the package.
