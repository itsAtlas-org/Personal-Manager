# INVARIANTS.md — contracts more than one change has to co-sign

Most rules in this repo belong to one module and are enforced where they live. This file is for
the other kind: a contract that only holds if **two or more separate pieces of work agree to it**,
where the second one is written months after the first, by someone who never saw the reasoning.
Those are the ones that break silently — nothing fails, the feature just quietly stops being true.

Read this alongside [AGENTS.md](AGENTS.md). AGENTS.md says how PM is built and lists the
non-negotiables; this file says what must stay true *across* changes. The sibling register
[SYNC-SET.md](SYNC-SET.md) does the same job for one specific question — who owns each unit of
truth — and is machine-checked.

**Status labels.** Each entry is tagged:

- **Enforced** — a test, lint or gate fails if it is broken. Trust it.
- **Held** — true in the code today, kept by convention and review. A change can break it silently.
- **Forward** — a rule for a seam that is banked but not yet built. It binds the work that lands
  on that seam; it is not a claim about today's behaviour.

**Adding an entry.** Add one when you find yourself writing "…and whoever does X next must also
do Y." Keep it to the contract and the reason; the implementation detail belongs in the code
comment. Delete an entry when the thing it protects stops existing — a register nobody trusts is
worse than none.

---

## 1. Retrieval and filing

### I-01 · A filter confines the candidate set; a score only reorders it — **Held**

A filter decides what retrieval is *allowed* to return (project scope, a named account, chat exclusion). A score
adjustment — recency decay, importance, reranking — may only change the order of what survived
the filter. Recency decay is floored so high that it is worth less than one place in a ranked list:
age settles a tie, and a stale document that matches better always stays above a fresh one that
matches worse. An old version of a document keeps half its fused score, so it is found too.

**Why.** A boost with no floor is a filter wearing a disguise. It removes documents from the
answer without ever appearing in the filter list, so the "why wasn't this cited?" question has no
findable answer.

**Co-signers.** Any new retrieval signal picks a side explicitly. If it can drive a candidate's
score to (or near) zero, it is a filter — put it in `Filters` in `retrieval.rs` where it is
visible and explainable, not in the scoring pass.

A message that is small talk and nothing more (a whole-message match, `retrieval::is_small_talk`)
sends no files while the confidence gate is on: that is a rule about the message, not a score.

An answer leaves out the same question asked before in another chat (`Filters::echoes_of`, #392). It
is a filter, so it is in `Filters`, and the Retrieval-explain panel applies it too.

What `@` names decides the side: an account (`account_files.rs`, #1700) is a filter and takes every
other file out, a tag never does, it only adds files or puts them first. A project's and an account's
chunks are picked inside the two searches, not out of what those returned, so a small one is never
crowded out.

A document the user marked as replaced by a newer one (`versions.rs`, #1452) is a score, never a filter.
It gets the recency floor whatever its date, and loses a fixed amount after the rerank
(`OLD_VERSION_PENALTY`). It is labelled in the prompt, among the sources and in the lists, and the
confidence gate judges it by the score it had. Something that gathers documents by itself, with no
question asked, may leave old versions out: it asks `versions::replaced`.

### I-02 · One writer owns a document's filing — **Held**

`ingest::write_document_truth` is the single choke-point that files a document: it writes
project / tags / importance to the DB row **and** the vault front-matter, and emits the activity
event, as one act. Nothing else writes those fields.

**Why.** The vault is the portable truth and the DB is the queryable mirror. Two writers means
they disagree, and the disagreement only shows up on the next rebuild — long after the change
that caused it.

**Co-signers.** A new filing surface (a bulk action, an importer, an automation) calls
`write_document_truth`. It never issues `UPDATE documents SET project/tags/importance` directly,
and it never writes the vault front-matter itself.

### I-03 · A source-type block in vault metadata must round-trip — **Held**

Organisation writes **rebuild** the vault file's metadata block rather than patching it. A field
that the rebuild path cannot reproduce is therefore deleted by the next unrelated write.

**Why.** The loss is silent and total, and it happens on an action that had nothing to do with the
field — a user re-tags a document and a connector's pointer disappears.

**Co-signers.** Any PR adding a new front-matter key adds it to both the parse and the emit side,
and covers it with a round-trip test that writes → rebuilds → asserts the key survived.

A link from one document to another (`version_key:` / `replaced_by:`, #1452) names a key the other one
carries, never its path or source id, which change. When a delete changes a link, the row is right at
once and the older document's file is owed (`versions::owed`) until `carry_owed_versions` writes it.

Who made a document's text out of its file is such a key too (`read_by:`, `readers.rs`, #1703), and the
manifest has it for a connected file. Code that turns a file into text says which readers took part. An edit
blanks it, because the text is then the person's and no better reader may make it again.

### I-43 · A stored document's text is overwritten in one place, and only where the policy says so — **Held**

`ingest::edit` is the only code that writes what the document editor saves over a document's text, and
`edit_policy` there decides for which: PM's own file, that nothing else writes (a document written in
PM, a meeting PM wrote down once, an imported `.md` or `.txt`). A note's document is written from its note
(`ingest::ingest_note_document`), an extraction (PDF, Word, HTML) is not the file, and an indexed file has
no text here to write (it is changed where it lives, below); the others can only be saved as a new document. A new title goes in the same write as the
text; the project is filed after it, as Documents files one. The names a person gives the speakers of a
meeting above its text (`components/meetings/SpeakerNames.tsx`) go the same way, as a save of the whole text. The file is written first and put back if the rows can't follow, under the DB guard and the
flag a Rebuild holds.

**A connected file is changed where it lives, by the document editor and nothing else.** That is a Word
file, a Google Doc or a plain text file in a watched folder, in Google Drive or in OneDrive. Nothing but an
edit the person saved goes there: a copy PM keeps of it (I-53) is never written back. An edit in Google Drive
or OneDrive is on this computer first and is sent from here, also later and by PM itself (I-55). A document of PM's
own can have an original there, which an edit of it goes on to (I-63); so the fence also holds who may save over a
document's text at all. The one path is
`commands::connected_edit`, `commands::kept_edits` and `commands::linked_documents` → `connected_edit/`, and `just document-write-fence` holds it: the commands and their wrappers have one
place each, what changes a file (the write to a person's file on disk, OneDrive's upload, Google's Docs
API, the permissions to write, the document engine's three calls) is named only there, no module on a
model's path and nothing on a mod's side names any of it, and the path calls no model. What a save does:

- It reads the file again first. If that isn't, to the letter, what was opened, nothing is written. (In Google
  Drive and OneDrive the edit is joined with what is there now, and that is saved by the same rule: I-55.)
  Google is told the revision the change was made on and OneDrive the version (`If-Match`), so an edit
  that lands in between is refused there too. A file on disk is looked at once more right before it is
  replaced, and the replacement is one step (`vault::replace_a_persons_file`): between those two, another
  program's save can still be lost.
- Only the change goes in. A Word file's other paragraphs and parts stay as they are, a Google Doc is sent
  only the difference, a text file keeps its encoding and line ends.
- What would lose formatting is said before anything is written, and what can't be carried over at all is
  refused. After a save the file is read again, and the page takes over what is really there.
- An account is asked for the permission to write on the first Edit, or when the person links everything
  at once (I-22), never by linking its files alone. The permission
  isn't enough: the person's own yes is kept beside it (`document_editing_allowed`) and goes when the
  account goes.

**What is typed and not saved is not the document.** The editor writes it down as it is typed
(`document_drafts.rs`, in the store, so encrypted as the store is), and it is there again when the document is
opened, also after PM was closed or has crashed. Only the editor reads it: the reader, search, a chat, the
assistant and a mod go on with what was saved, and only Save takes this path to the document. A draft goes when
its text is saved or the person discards it, and a document that is deleted leaves its draft behind. Typed on a
version that isn't the document any more, it is never saved over the newer one unasked.

An edit also breaks an old assumption: **a vault file's name no longer says what is in it**. An
imported file is named by the hash of the text it arrived with and keeps that name through every edit.
Builds from before the editor still assume it does, and would write over and then delete an edited file,
so a migration that changes nothing keeps them out of any store this build has opened (I-28). That holds
for builds from 3.173.0 on, the first with that check; an older one still opens the store.

A change to the vault's key or place (`vault::migrate`) holds the same flag from start to end, and a change
of the key also holds the DB guard from before its backup until the session has the new ciphers. If a key
change stops half-way, by an error or a panic, the flag is kept until PM restarts, because the next launch
puts the backup back over the whole vault. A shared vault is not handed to another account in either case
(`lock_session::clear_to_hand_off`), and its lock file says that it is half-changed
(`LockFile::half_changed`): such a lock never goes stale, and no PM that knows the word opens a vault while
its lock says it. Builds from before it don't know it (see the end of this entry).

A move says it too, at the old place and for the whole of the move, and holds a lock of its own at the new
place from before anything is written there (`vault::migrate::LocksOfAMove`). It asks for both once more
right before the pointer changes, and for the old one right before the vault there is deleted. A place that
somebody else has by then is left as it is, with their lock on it. A move is refused where there are files of
a vault already, another copy of this one and what an earlier move left half-done included
(`vault::migrate::check_the_way_in`); and while the store's last writes are still in the file beside it.

PM is not closed over a change that is running: a close, a Quit, a log-out that asks (macOS, Windows) waits
until it is over, the page says so, and PM closes then, also when the log-out was called off meanwhile
(`mods::suspend::held_by`, `vault::migrate::holds_quit`). The person can close it at once all the same,
which is a change that stopped.

**What stopped is put right at the next launch, before any store is opened, and what that launch does is
one table** (`vault::recover`). The journal has one commit point: it names the backup only from after the
lock says "half-changed" until the vault is whole again. The backup is put back only over the vault it is
of, when that is there and nobody else has it. If nobody can have worked in the vault since (its lock still
says what this change said in it, or no other account can open it) and the backup has every file that was put
in it, that is done at once. Otherwise, and always for a journal from an older build, which doesn't say who
could open the vault, or for a backup with no journal, the vault is looked at first. One that is whole stays
as it is. One whose store doesn't open makes room for a backup that is whole, and so does a half-changed one
that nobody can have worked in. A store that doesn't open is no proof of that: somebody can have worked in it
before it broke. So what is there is put aside before the journal names the backup, under a name PM never
deletes by itself (`vault-put-aside-…`, beside the vault), and the person is told where. Only what a rollback
that was cut short had put there itself is written over. Nobody else opens a shared vault meanwhile: its lock
says "half-changed", and if that has gone from it, the lock is taken like any other and says it again
(`recover::keep_the_others_out`). When it can't be told, PM changes nothing of the vault or the backup, opens
no vault, and says why in its window, with one way out that deletes nothing either
(`commands::leave_vault_keep_copy`). Nothing about a vault ends a launch, or keeps it from its window: before
all of this, the folder of a vault outside PM's own is asked once whether it answers, for fifteen seconds at
most, and nothing touches the vault while it doesn't until Try again has asked (`vault::answers`). Only the
vault this profile uses has to answer. The other place of a move that stopped, or of a change to another
vault, is asked as well before `vault::recover` looks there, for two seconds at a launch and fifteen from the
window. While it is silent nothing is deleted at either place of a move, and the vault opens where the pointer
leads.

**The old place of a move that is done is cleared by the move itself, which has checked every file it copied, or
by the first launch that finds the vault where it was moved to, which looks through that one first and then once
more at the old one. Otherwise it is never cleared** (`vault::recover::Do::ClearOldPlace`, `LeaveOldPlace`). If
it is silent at that launch, or its folder isn't there (a drive that isn't connected), or the vault in use isn't
surely whole, the person is told where the old copy is, and nothing here speaks of it any more. By the time a
drive comes back the old copy can be the only whole one.
The unfinished copy of a move that isn't done is the one thing that is waited for while its place is silent:
the vault never left the old one. If another change or another vault takes that journal's place, the person is
told what may be left (`vault::migrate::forget_a_move`).

What a launch and Try again then open is one decision (`vault::settings_to_open`), and neither puts anything into
a folder a pointer leads to that has no vault in it: that can be the empty place of a drive. What can take minutes
waits until there is a window to say so in, and deleting a backup that is done with keeps nobody waiting at all.

**No backup is deleted until the vault has been opened with its key and holds every file its store names that
the backup has** (`vault::kept::settle`). An empty file doesn't count as there if the backup has one with
something in it, and a file that both lack is let through. That is the one place that deletes a backup, apart
from a change that never began and "Remove PM data", which takes the vault along. In doubt it is put aside,
under a name PM never deletes by itself (`vault-copy-kept-…`), and the person is told where.

**What was put aside is for the person to delete**, one at a time, in Settings → Storage or from the notice
after a fresh start (`wipe::old_vaults::delete_old_vault`). The page can only name one by the id PM gave it,
which is the name of its folder: no other name is an id, no path is one, and a link isn't followed
(`vault::old::find`). It is refused while the vault in that folder is in use, and while a vault may still need
to be put right: a backup or a rollback is waiting, or the vault in use says it is half-changed or being put
back. It takes the claim of a change, and the one step that counts is the folder's new name, under which the
next launch that opens a vault deletes whatever is left of it. "Remove PM data" says beforehand that these
stay, names each at the end, says whether anything can still open it, and leaves it. What was put aside
beside a vault outside PM's own folder isn't listed: whoever deletes that vault is told where it is.

**Starting fresh deletes nothing.** A vault that can't be opened goes into a folder of its own in one step
(`vault::kept::make_room`): its parts are gathered in `vault-going-aside`, and what counts is that this
folder is then renamed to `vault-put-aside-…`. If a step before that fails, everything goes back and there is
no new vault. If PM stops there, the next launch puts everything back before it looks for a vault
(`vault::kept::take_back`), and opens none until it has. Leaving a vault that can't be put right makes room
the same way.

No key is changed or removed for it. A device vault opens with this account's one device key, and so does the
next one. A vault with a key of its own keeps it under its id (`vault_key::<id>`). But a backup of the same
vault that is restored later writes its own key there, and a change of that vault's key writes or clears it.
So, if the vault has no passphrase, PM keeps the key once more for the folder (`vault_key::<id>::<folder>`, in
the list the erase goes by): when a vault is put aside, at every launch, and before a change of a key writes
the new one (`vault::old::keep_their_keys`). If the vault is back in its place and no other key opens it, PM
opens it with that one (`vault::open_at_boot`). It goes when the folder is deleted. The one under the vault's
own id stays then, since a vault with that id can be somewhere else, and goes with "Remove PM data". That
list isn't written over when it can't be read (`secrets::next_ids`).

**"Clean up now" is the one thing that takes a key away while PM goes on** (`vault::clean_up`, from
`commands::clean_up_vault`). It is a change of the vault's key like any other, with that one's backup, journal and
recovery, and it does two things more. The store is written anew from the backup's copy, which has nothing in it
that was deleted (`db::put_in_place`, used for nothing else), before it gets the new key. And a private vault gets
a key of its own that nobody can type in, so that key is in the keychain before anything is changed, beside the
old one (`vault_key::<id>::next`). It becomes the vault's own once the vault is whole under it. If PM stops
before that, the vault goes back and the new key is dropped; if it stops after, the next launch opens the vault
with the new key and finishes (`clean_up::settle`), which waits for as long as a rollback is owed. The old key
goes only when nothing here can need it: each private vault that was put aside first gets the account's device
key under its own name, and the device key stays while this account has another vault that could be under it, or
when that can't be told (`clean_up::nobody_else_has_it`). A vault that was put aside keeps its key, so the page
says to delete those, and that older backups and exports still have what was deleted since.

Recovery deletes a vault only for a backup that has every file that was put in it, or that has been looked
through, as above; after a move that was finished; or as the copy of a move that wasn't, while the original
is there and nobody else's lock is on the copy. Outside of it a vault is deleted when the person asks for that
("Remove PM data", deleting a shared vault, deleting an old one); by a restore, if it is this profile's own,
has nothing in it and makes room for the restored one; and by a launch, if a restore made it and nobody ever
opened it.

**Whole** means that the store opens with the key the settings ask for and has PM's tables in it, that every
document it names has its file, and that every file opens with that same key (`vault::whole`). A store that is
gone or empty counts as one that doesn't open. A vault that a backup was being put back over says so in a file
of its own until all of it is there: what is there before that can all open and still be half. The look writes
nothing to the store or beside it, but for the index SQLite makes to read a left-over `-wal`.

A word left behind is taken from a lock by the launch that puts the vault right, or, when nobody has been
heard of for ten minutes and nobody writes the lock while PM watches it for 25 seconds, by a look through the
vault that finds it whole: by itself in the PM whose last run left it, and in another when the person asks and
types the passphrase. An account that has left the vault
since looks there no more by itself; anybody who joins the vault with its passphrase, or goes back to it, has
it looked through then. In a folder with no vault in it, a move into that folder takes the lock away. A lock
file that makes no sense keeps nobody out once it has been still for long enough.

Each of those writes is flushed before the next, so after a power cut the disk has them in this order.
Windows can't flush a folder, so there the journal's file is flushed again under its own name; whether that
is enough with the vault on another drive has not been tried.

**Whoever writes or deletes a vault file keeps the change out while it does**, from before it asks for the
folder, the cipher or the file's name until the file and its rows are both done. What deletes or moves a
whole vault ("Remove PM data", deleting a shared one or an old one, starting fresh) takes the change's own
claim. For the rest there are two ways:

- the DB guard, held for all of it (a filing, a tag, a save in the editor): `markdown_io(&conn)`;
- a hold on the vault, when the work is too long for the guard (an import, a note, a chat turn, a delete
  that tidies up after its commit): `hold_vault`, which brings the folder and the cipher with it. A change
  waits a little for the holds to go, then says what is going on. While it runs an import is turned away,
  and shorter work waits, so a chat turn is never lost to it.

After a change that stopped half-way both refuse, and say to restart PM. `markdown_io_to_read` is for
showing what is in the vault, and nothing is written, deleted or called missing on its word alone. The
order of the locks is written down in `vault::hold`: never ask for a hold with the DB guard held.

Opening another vault takes the same claim as a change (`vault::migrate::claim_vault_switch`), so that no
work on one vault's files ends in another. What lets go of the vault while it waits for a model or a
download, and knows a conversation or a document by its number (a chat's reply, title, summary and stated
preferences, a Google Sheet imported fully, an index-only file read again), or asks a provider about a source
or a calendar of this vault first (disconnecting one, adding a feed), remembers which store was open
and is refused if that one has been closed since (`hold_same_vault`, `check_same_vault`). A shared vault
that another account asked for is the one case where nobody is waited for beyond two seconds: an import then
gives way, and neither the file it is on nor any after it is added.

A sync (cloud, folder, calendar) and the model's work on many documents, on what it is told to remember, on
the projects' details or on the briefing can take hours, and nobody waits for them. They are done in the vault they began in or not at all (`AppState::in_one_vault`): once
another store is open they are given none (`conn`), so nothing they have is written into it, no cursor of its
is moved, and the pass ends without a word. The vault it was for syncs again when it is opened next. A speed
measurement (`local_measure`, minutes) is done the same way, and says that its result wasn't kept. A thread
such work hands something to is part of it only if it is asked for with `vault::hold::spawn_blocking` or the
helpers in `blocking`.

A backup and an export first copy all of the vault into PM's own folder, under one hold of their own
(`vault::copy::Copying::copy_into`), so that a key change, a move or another vault never gets into the middle:
they are refused meanwhile, and told what for. Writing goes on, and the DB guard is held only to fix the
moment of the store that is copied, milliseconds (all of the copy, where the store's disk can't give it a
`-wal`). The hold goes with the copying. What is made of the copy after that, the strip, the archive and the
upload, can take an hour and reads nothing of the vault, so the vault may get another key or place then: the
archive is of the vault as it was, with the key that opens it.

**What is copied is of one moment: every row has its file, and every file its row.** The files are copied
first. Then the store's moment is fixed, and the files are looked at again: if none has changed since they
were copied, and nobody had a hold when the moment was fixed, that is it. PM writes a file before its row and
takes a row away before its file, so whoever is between the two has a hold or the guard. Otherwise what has
changed is copied again and another moment is fixed, five times at most. If somebody is at it all the time, an
import of many files say, there can be a file that is newer than its row or has none yet, which a Rebuild puts
right. A row without its file takes a document that was added and deleted again between the last two looks, and
the Documents list drops it. A Rebuild has no hold, and one that changes the search model takes every row out
and puts them back one by one: while one is running no moment counts, and if it still is at the last look the
copy is refused. One that is asked for while a Rebuild is running is refused at once
(`commands::backups::can_be_copied`; an automatic backup isn't begun, and is tried again). A Rebuild that
stopped part-way has left its mark in the store, so whoever opens the copy finishes it.

A file that has gone is left out; one that can't be read fails the copy.
So does a vault whose settings have gone, whose folder of notes has, or of whose rows no file is there: a drive
that was pulled out is not a vault whose notes were all deleted (`vault::copy::files`). Somebody who did delete
them all runs a Rebuild, after which the store names none of them, chats' files included
(`ingest::sweep_after_rebuild`; the Documents list's own sweep leaves a chat the name of its file). If a chat's
file comes back, the next Rebuild gives it to the chat again (`ingest::rebuild_chat`). A Rebuild can't look
through a folder that isn't there, so whoever deleted the folder itself is told to restart PM first, which makes
a new one. The archive is made of the list of what was copied, and not of what is in the copy's folder by then: a file that has gone from there, or has another length, fails it
(`files::open_copied`). The settings in the copy
have to be the open vault's, and a shared vault's have to ask for the key the store in the copy is under
(`Copying::check_settings`).

There is one of them at a time, and none beside a restore, the switch to a restored vault, the deletion of a
shared one or "Remove PM data": each has the slot (`claim_backup_slot`) for all of its run, an upload
included, and takes it before anything else. A backup is turned away while the vault changes, and between two
changes that belong together (`HeldFor::copies`). While it copies it gives way to another account that asked
for the shared vault and to a lock that was lost, and to the end to the person's Stop and PM's exit: it asks
before every read (`Copying::stop`, then `backup_cancel`), and while it waits for an upload. Only the strip can't
be stopped, and is looked at before and after; the windows say "Stopping…" until then. An archive that isn't
finished never takes its name, so nothing is uploaded, trimmed or counted as a backup for it.

**One PM at a time writes a shared vault**, and the lock file says which (`vault::lock`, `lock_session`).
Opening a store writes to it (migrations, the rules file, repairs), so the lock comes first: every way to
open a shared vault takes it before it opens the store, checks right before and right after that it is still
its own, and closes the store again if it isn't (`lock_session::open_here`; a test holds every opening in the
app to it by text). A vault that is open already when it becomes shared, or that was restored to a folder
nobody else has been told of, gets its lock right after. No store of a shared vault stays open without one.

Its holder closes the store before it lets go, and goes on writing heartbeats until it has: in a hand-off, in
a take-over that comes to nothing, and when PM is closed. When PM is closed it gives this two seconds; if
something still works on the vault then, or changes it, the lock stays and goes stale. On Windows the updater
ends PM without any of that, so there it goes stale after an update.

Whether a holder or a requester is still there is judged by whether its file changes, timed on the watcher's
own clock, of which no look counts for more than five seconds (a computer that slept saw nothing meanwhile).
A holder whose file has changed under the watcher's eyes has gone after 30 seconds without another change.
The clocks of two computers are compared in three places only: a lock that looks old at the first look is
watched for 25 seconds instead of 30 (`lock::CONFIRM_SECS`); the first request a writer finds after it slept
counts only if it looks recent; and a "half-changed" lock is looked into after ten minutes. A holder writes
every ten seconds, at the next tick, so one that goes on writing looks gone only if a single heartbeat takes
some 13 seconds longer than that to reach the others.

A lock of the last run of PM on this very data folder that looks old as well isn't watched at all: that run
has ended (`lock_session::LAST_RUN_FILENAME`). A copy of the folder on another computer names a run from
before the copy. Only if that run is still going, and the two clocks are more than 30 seconds apart, does the
copy take the vault from it at a launch, and the holder finds that out at its next heartbeat.

**A holder that was quiet for 25 seconds itself may have lost the vault** (`lock::refresh`): its computer
slept, or the share was gone from there. If it finds somebody else's lock, or no lock, or one that makes no
sense, it closes its store and leaves the folder as it is: whoever quits takes their lock with them, and may
have moved the vault, changed its key or written to it. A heartbeat that failed doesn't count as one. What the
holder writes after it wakes and before it has looked, which is a tick and a half-second or so, still goes to
the store it had open. It can't notice somebody who took the vault without watching the lock (such a copy, or
an older build whose clock is ahead) and was gone again within 25 seconds of its last heartbeat.

A lock file that makes no sense is a holder nobody can name. It is watched by its bytes like any other, taken
over when they have stood still for 30 seconds, and written afresh by a holder that is there. A request that
makes no sense is none. Neither stops a heartbeat, or the start of PM.

Of several who take a vault that has become free at the same moment, one gets it: the file is linked into
place, which fails if there is one. Where files can't be linked, or one of them stalls between two steps, two
can think they have it; they look again before they open the store, after, and at the next tick, so both have
it open for a tick and a half-second or so, or for as long as a file operation on the share stalls, or for as
long as the one that lost takes to open its store (migrations included) and close it again. A heartbeat is
written beside the lock file first and takes its place only after another look, so one that was held up doesn't
wipe out the lock of somebody who came meanwhile.

A PM that takes the vault and can't open it gives it up again and says why, with the ways out a launch has: it
never tries by itself again and again, which would keep everybody out. One that finds the passphrase changed
gives it up too, and asks for the new one. Whatever a tick finds out about one vault is written to the
session only while the session is still about that vault.

What can't be put right from here is in an older build (before `half_changed`) on the other side:

- once this version has opened a shared vault, that build refuses to open it (its store is newer than it
  knows). Its requests don't say how new a store it can open (`BatonRequest::opens`), so the PM that has the
  vault keeps it, and tells the person that the other account needs an update. But when this PM is closed, or
  hands the vault to a third, an older one that is waiting can take the free lock all the same. It can't open
  the vault, and keeps the lock until it is closed;
- when it starts it opens the store before it looks at the lock;
- it gives the lock up before it closes the store, so for as long as the close takes both have the vault open;
- it doesn't know the word "half-changed": after 30 seconds without a heartbeat it takes such a vault over,
  and tries to open it. The PM that was changing it finds that out before it writes the vault's new settings
  (a change of the key) or deletes a copy of it (a move), and stops there;
- with its clock more than 30 seconds ahead of the holder's it takes a live holder for a crashed one, at every
  launch and when somebody presses "Continue here" there. The holder finds out at its next heartbeat, so for
  up to about eleven seconds both have the vault open;
- it takes a lock over without looking whether somebody else was faster, and finds out at its first heartbeat;
- one whose take-over fails keeps the lock, tries again every second and a half, and wipes whatever the
  others ask for. The way out is to close PM in that account;
- a lock file that makes no sense keeps it from starting, or from getting the vault, until a newer PM has
  written it afresh.

The page's half: **text nobody touched is sent back byte for byte**. The editor copies an untouched block
out of the text it opened and writes only the changed one afresh (`src/lib/docEditor/serialize.ts`), and a
document it can't give back identically opens as plain Markdown (`open.ts`). `roundTrip.test.ts` holds it
over a corpus, after every command the editor has. Text not saved yet lives only in
`docEditor/session.ts`, outside React, so nothing that unmounts the page loses it.

**Why.** These are the person's own words. A second writer, or a writer that takes a name for free
because the text is new to PM, replaces them without a trace. A file written under a key the vault has
just left can never be read again.

**Co-signers.** A new `source_type`, `source_id` namespace or import file type is given an answer in
`edit_policy`'s table (a test fails for a `source_type` or a file type that has none; an unknown
namespace falls to "save as new only"). A writer that makes up a vault file name checks that nobody has
it (`free_import_name`, `refuse_foreign_note_file`), or names it by a hash of what is in it (photos,
spreadsheets), and never removes a file it did not just create. A new writer of vault files takes the guard
or a hold, as above, and a function that writes one off the guard takes the `VaultHold` rather than a folder
and a cipher.

---

## 2. Identity

Identity rules are the most expensive to retrofit, because the wrong key is only discovered once
real user data is keyed by it.

### I-04 · Calendar identity is the iCal UID, and an occurrence is UID + instant — **Held**

`calendar_events.uid` is the durable cross-provider anchor: it survives edits, re-syncs and the
mirror being rebuilt from scratch. A row's primary key does not — the mirror is refilled by
delete-and-reinsert, so any row id is scratch. A *specific occurrence* of a recurring event needs
the UID **and** the instance instant (`flags.instance_at`); the UID alone names the series.

**Co-signers.** Anything that stores a reference to a calendar event stores the UID, never the row
id. Anything that means "this Tuesday's standup, not every standup" stores the instant too.

The timeline of People (`interactions.event_uid` + `event_start`, v63) signs this: an entry made from a
meeting holds the iCal UID and the occurrence's start, with the title copied beside it and no FK, so a
mirror rebuild or a provider re-sync never orphans it. `meet_prompt_answers` keys the same way, and a
"don't ask about this series" answer stores an empty start so it names the series.

An event's project signs it too (`event_projects`, v70): the UID and an empty start for the whole event or
series, or the occurrence's slot as flags key one (`flags::occurrence_of`), never a row id or a calendar. A
change that makes Google give the event a new UID copies the link to it (`event_projects::carry`).

Who is coming to an event and PM's reminder of it sign it in the same way (`event_people` and
`event_reminders`, v87), and are carried beside it (`event_kept::carry`).

### I-05 · Flags anchor only on durable ids — **Held**

`flags.anchor_kind` names the identity space (`calendar` → an iCal UID; `milestone` → a milestone
id) and resolution keys on `(anchor_kind, anchor, type)`. A flag never anchors on a title, a row
id, or anything else a re-sync can change.

**Co-signers.** A new anchor kind adds a `CHECK` arm and states, in the migration comment, which
durable id it points at and what guarantees that id's stability. On conflict, an assertion (the
user said so) outranks a detection (PM inferred it).

### I-06 · A new FK to `entities` has three sites, not one — **Enforced by review**

The entity mirror is rebuilt from the encrypted rules file at session open. A table pointing at
`entities` must therefore appear in **all three** places in `entities.rs`, in the same PR:

1. `merge_entities` — repoint rows from the merged-away entity.
2. The rebuild's NULL-out list — drop the pointer *before* the entities are deleted.
3. The re-resolve pass — restore the pointer through the rebuilt aliases (or state why not).

**Why.** Miss (2) and the rebuild dies on an FK violation **at boot**, on the next launch, with
no way into the app. `calendar_events.entity_id` is the worked example: nothing writes it yet, and
it is in the NULL-out list anyway, precisely so the first writer cannot cause that.

**Co-signers.** If a column is deliberately not re-resolved, the migration or the rebuild says so
in a comment. Silence reads as an oversight.

### I-07 · Four identity claims, and a "duplicate" feature must name which — **Held**

PM makes four different identity claims and they are not interchangeable. Three are hashes:

| Regime | What is hashed | Where |
|---|---|---|
| `documents.content_hash` | the **derived Markdown** body | `ingest.rs` |
| `photos.file_hash` | the **original bytes** | photo ingestion |
| `source_content_hash` | whatever the **provider reports** | index-only manifest |

Two files with identical text but different bytes match on the first and differ on the second.
A provider hash is comparable only with itself.

The fourth is not a hash at all. **`document_locations` claims PROVENANCE** (#710): that two source
ids name the same underlying object — one Drive file reached through two accounts, or as both a
shared-drive item and a shared-with-me one. It is a claim about *where a file is*, not about what it
contains, and it is the only one of the four that can be true of two files whose bytes differ (one
copy edited since the other was last read) and false for two whose bytes are identical (two people
who each wrote the same invoice template).

**Co-signers.** Any feature that says "duplicate", "unchanged" or "already have this" names the
regime it means, in the code and in the UI string. Never compare hashes across regimes — and never
infer provenance from a hash match alone: identical content is EVIDENCE for a fold, never a proof of
one, and the fold is a claim PM should be able to point at a source id to justify.

**What that proof looks like (#711).** `locations::provenance_key` is the only thing in PM allowed
to assert the fourth claim, and it does so by deriving the PROVIDER's own global file id from a
source id — the one datum that is the same for every route to a file. Two consequences follow, and
both are load-bearing:

* A provider whose ids are not global answers `None`, and that is an answer, not a gap. OneDrive
  item ids are unique per drive; a bare-itemId key could collide across two accounts and merge two
  genuinely different files. **An unsound key is worse than no key** — a missed duplicate is a row
  the user scrolls past, a false one silently destroys a document.
* The key is compared with `=` against a stored column, never built into a `LIKE` pattern. Drive
  file ids legitimately contain `_`, which is a single-character wildcard, so `LIKE '…' || fileId`
  matches files that differ exactly where the underscore sits.

Anything proven this way is folded without asking (one document, many locations). Anything short of
proof stays in `duplicates.rs`, which only ever reports.

### I-08 · A device is who `linked/keep.rs` says it is

**To a linked device, a store is its `link_me`**: a random id and a name, made when the store is opened and in no
copy of it, so a restored backup is a device of its own (I-56). What proves it to the other side is a key for that
one link, which is in the keychain and nowhere else: without the key a store that was carried to another computer
says "linked on another computer" and connects to nothing.

Two older notions stay as they are, and neither may be borrowed for this: the OS device id in a local-folder file
key (`localfolder.rs`) tells two disks apart, and the vault's per-device metadata (`vault::ensure_device_meta`)
belongs to the vault, which several computers may share.

**Co-signers.** Whatever needs to know another device of the person's (sharing with somebody else, a setting for
one device) asks `linked/keep.rs`. Do not grow another.

**For "is this the same computer" in a settings row, that module is `mods::tab::device`** (a random id
per data folder, and only a one-way `credential` of it in any row, under the record's own domain). The
speed measurements (#1305) reuse it under `pm-speed-measure-v1`, as the travel check does under its own.
It names a data folder on a computer and nothing more, so a link doesn't use it.

---

## 3. The connector contract

Every source PM can index — and every consumer that reads indexed content — signs this. It is one
contract because the failure mode is always the same shape: a new source honours half of it, or a
new consumer forgets that index-only documents exist, and the result is a document that looks
indexed but answers nothing.

### I-09 · What a new source connector must ship — **Held**

1. **A stable external id.** The key must survive a rename and a move. If the provider's id is not
   stable, the connector defines its own correspondence and documents it. Local folders key on the
   OS file id, which a save by replace changes; their correspondence is path continuity (#1211): a
   new id at a path a document of the same folder is stored at, whose own id is gone from the
   folder, moves that document onto the new id (`localfolder::successor`, `adopt_file_id`). A known
   id always follows its own file. The id carries its volume's number, which Linux and macOS give out
   when a drive is mounted, so between two volumes a gone id says nothing: it may be the same drive
   mounted again, or another one at the same place. There a document moves only onto a file that is
   recognised (`localfolder::allowed_moves`, #1212): by the bytes PM last read, or on a complete walk
   by its drive (`recognised_drives`), when most of its files kept the modified time PM stored, or
   when what differs is only what editing the drive elsewhere would do, and no other drive's
   documents fit the same files better, or as well while they differ on them. Files PM already knows
   on the drive are weighed too. Never by the inode. Windows reads the number off the drive itself, so
   there another number is another drive, and only the bytes count.
   The key names the tracked folder too, so a file under two tracked folders would be two documents:
   a folder inside a tracked one, or one that contains a tracked one, is refused
   (`localfolder::track_folder`). A folder the outer walk skips by its name (a hidden one, or one of
   the names PM skips) is indexed once, and is allowed; one left out under Choose subfolders is still
   refused, since it can be ticked again. Every re-key of an index-only id (this, and
   Drive's namespace moves) goes through `index_only::rekey_document`, which moves the id everywhere
   it is stored in the caller's transaction and notes it there for the manifest, so the next manifest
   write carries it even across a crash (the open renames it in the file before reading the file as
   truth, and a Rebuild applies it to its snapshot); none is made while a Rebuild runs, by the
   watcher, a walk, a Drive sync or the open's Drive sweeps.
   The rows of a list PM tracks as milestones (#1706) are the same case: a spreadsheet has no id for a
   row, so PM gives each one an id and finds it again by comparing the list with the last reading
   (`tracked/same_row.rs`): the same cells, else the same title, else the same cells but for the title
   beside the same neighbour. Equal or not, never a likeness, and never the name of a milestone. A row
   that is gone leaves its milestone until the person answers, and a list read in part says nothing
   about the rest (points 2 and 3).
2. **A reachability state**, not a deletion. Enumeration that no longer sees an item marks it
   unreachable; it does not delete the row. "We never saw it" and "the user deleted it" are
   different facts and must stay distinguishable. Disconnecting is a third fact: a Google Drive account
   the person takes out takes with it every row PM has from nowhere else (`drive::forget_account` names
   them, `commands::connectors::remove_drive_account` deletes them in the same transaction as the
   account's row), and the manifest's entries after the commit. Shared-drive files stay while another
   account reaches the drive, a file with a second place stays with that one, and a file imported in full
   is the person's own. It holds the index (`IndexHolder::Disconnect`) and is refused while Drive syncs, so
   no pass can put a file back. OneDrive accounts and watched folders still only mark theirs unreachable.
3. **A partial-enumeration signal.** A walk that was truncated or hit an error reports the picture
   as incomplete, and an incomplete picture withholds any sweep that would reap rows, and local
   path continuity, which reads absence the same way. The one move it still makes reads no absence: a
   file on another volume with the very bytes PM last read at that path (point 1), so a drive back
   under a new number keeps those documents; or, when an earlier such move was cut short and PM has
   no bytes to compare, with the time PM stored, on a drive most of whose files have theirs. The gap
   this leaves: in a folder PM can never
   list completely (a subfolder it may not open; `lost+found` and a Windows volume's `System Volume
   Information` and `$Recycle.Bin` are skipped, and a file it may not read is still listed), the
   walk marks nothing missing (the watcher still marks a path whose file was removed) and a file
   saved by replace becomes a second document, as before #1211, until the folder can be listed.
4. **A body-fetch arm for rebuild.** Index-only rows hold a short stored summary as chunk text,
   never the document body. A rebuild that re-embeds from that summary silently downgrades the
   document's retrievability, so rebuild must re-fetch the body — or skip the row and say so.
5. **A promote-in-place path**, if the source can become a full local import: the manifest entry
   is stripped after the promoting transaction commits, and the DB row is left alone — it *is* the
   promoted document now.
6. **Honest usage accounting** on every arm that calls a model (see I-11).
7. **No download the person didn't ask for.** A watched folder can list files that a sync program
   (iCloud Drive, OneDrive, Dropbox) keeps only in the cloud, and reading one downloads it. Code that
   reads a file in a watched folder unasked checks `cloud_files::only_in_cloud` first, and leaves the
   file alone unless the folder's own setting (`LocalScope::download`) allows it. Such a file is
   present, not missing: it is counted, its document keeps what PM read last, and its stored modified
   time stays, so the next pass asks again. A file the person opens, or that an answer reads, may be
   downloaded.

### I-10 · What a consumer of indexed content must honour — **Held**

An index-only document's `chunks.content` holds a **placeholder summary**, not its text. Any
reader that treats chunk text as the document body — a reranker, a snippet renderer, a
summariser, an export — must either fetch the real body or handle the placeholder explicitly.
Treating it as body text buries index-only documents in exactly the surfaces meant to surface
them.

**Co-signers.** A new consumer of `chunks.content` states which of the two it does. There is no
third option, and "it works in testing" means the test corpus had no index-only rows.

Retrieval does both. `retrieval::load_chunks` shows the document's summary and marks the chunk
`summary_only`, and a document is judged by its summary once (`one_summary_each`). For an answer, and for a
search by a mod or a connected app (`file_search.rs`), `connector_text` then reads the best few (`DOCS_READ`)
and puts the matching passages in the summary's place (#1451): from the text PM keeps, or else at their
source. It writes nothing, and when it can't read a file the summary stands.

What else PM keeps of a connected file is the person's choice (Settings, Search; `kept_text.rs`): nothing, the
words of its passages (`chunk_words`, an index without a text), or the whole text, packed, with the words beside
it (`document_texts`). Whatever they choose, `chunks.content` stays the placeholder, so the rule above holds.

- **A word search asks both indexes** (`chunks_fts` and `chunk_words`). A document has its summary in the first
  exactly when its passages aren't in the second.
- **There is one place for a file's text**, `document_texts`, with the version it was read from. A feature that
  needs the text asks `kept_text::text_of` before the source, and never keeps a second one. Copies of whole files
  are another thing (I-53).
- **The words can be pieced together to the text**, since they hold where each stands. So they are treated as
  the text: in the encrypted store and nowhere else, gone with the document, and gone at once when the person
  chooses to keep less.
- **Every connected file is read through `file_reading::How`**, which says whether scans and the rows of a
  sheet are read. An answer somebody waits for reads only the pages of a scan that it needs.

---

## 4. Accounting, model access, and the DB lock

### I-11 · Every model call logs one usage row, through one writer — **Held**

`commands::log_usage` is the only writer of `usage_log`, and it tags each row with how the call
was served (provider, latency, fallback reason). It is best-effort — accounting must never fail a
model call — but a failed insert is **reported**, never silently swallowed.

**Why.** A silent `let _ =` around a rejecting `CHECK` hid missing cost data for months. The rule
now is: swallow the failure, print the reason.

Speech sent to a company (#1268) is a model call too, `kind` `speech`: one row for each recording, and one for
each live line, booked when the line is dropped however it ended (`speech/cloud.rs`).

**Co-signers.** A new arm that calls a model routes through `log_usage` with its own `kind`. A new
`kind` value goes in the column's `CHECK` list in the same PR.

### I-12 · A column `CHECK` list has exactly one owner in code — **Held**

Where a `CHECK (x IN (…))` constrains a column, one Rust type owns the string set (for example
`project_activity::Kind`), and every writer goes through it. Nothing types the literal by hand.

**Why.** A hand-typed literal that drifts from the `CHECK` fails at INSERT, at runtime, on the one
path nobody exercised. Relaxing a `CHECK` afterwards is a `writable_schema` text-patch — see the
AGENTS.md rule-3 gotcha — which is far more expensive than getting the set right once.

**Co-signers.** A vocabulary column with no `CHECK` still has exactly one owner, which is what lets a
new value skip a migration (the v60 mod tables, `mods/store.rs`, were the precedent). The People
tables of v63 are owned in `people/mod.rs`, one const per vocabulary: `DETAIL_KINDS`
(`person_details.kind`), `PROVIDERS` (`person_sources.provider`, `label_sources.provider`),
`SOURCE_STATES` (`person_sources.state`), `INTERACTION_KINDS` (`interactions.kind`), `PROMPT_ANSWERS`
(`meet_prompt_answers.answer`) and `LEAP_DAYS` (`people.leap_day`, the day a 29 February birthday is
marked in years without one). A writer takes its value from the const (or an enum that maps onto it,
like `LeapDay`) or checks the value against the const before SQL, so a bad one is a clear refusal,
not a stored row nothing reads. Google Contacts (PR B) adds no column vocabulary, but the words it
keeps in settings and notes each have one owner too: an account's mode (`SyncMode`, "once" or
"live") and its settings keys in `contacts_accounts.rs`, the label notes ("deleted", "collides")
in `contacts_sync/groups.rs`, and the label outbox's two operations in `people/outbox.rs`.

### I-13 · Models with no zero-data-retention endpoint are uncallable ON OPENROUTER, and the carve-outs are visible — **Held**

PM pins `zdr: true` and `data_collection: "deny"` on every OpenRouter request, and the catalogue is
filtered to models with a ZDR endpoint. A model that cannot be served under ZDR is therefore not
merely discouraged — it cannot be called at all through OpenRouter.

Speech goes the same way (`openrouter::transcribe`, `openrouter::speak`): the same two pins on every request, and only the
speech models and voices that are on OpenRouter's zero-retention list are offered (`openrouter::list_speech_models`,
`openrouter::list_aloud_models`). A list that
can't be read, or names none, offers none.

A provider key the person adds themselves (today: their own OpenAI, Google Gemini or Anthropic key, and an
ElevenLabs key, which only turns speech into words and reads aloud: I-48) follows THAT provider's
terms, which are not zero data retention. That carve-out is explicit and bounded: it is opt-in per
provider and off by default; the warning is shown wherever the provider is chosen; a role's list of
models (which can mix OpenRouter, a provider's own key and this computer, in the person's order) takes
a row of such a provider only through the same entry gate (opted in, a readable key, not paused where
the person is) at the moment it is written AND again when it is read, a row that fails the gate at
read time is passed over and said so, and turning the provider off or removing its key takes its rows
out of the lists; the On battery consent is kept per provider, so a yes about a zero-retention route
never covers one that isn't; and a mod uses it only after the person said yes for that mod and
provider on this computer (`mods::own_key`), asked by name before the first call; an `ai` grant or a
monthly limit is not that yes, and a yes given on better terms than the key has now is not one either.
A mod's plan is the type `RoutePlan`, which a list's walk is not (the walk is `Plan::Ladder`, which
only the person's own chat and background paths build): the first cloud row decides the company, a
direct row serves alone (This computer may stand before it), and no failure crosses to another
company. With no yes, a route with a local arm runs on that alone and any other is refused
(`MOD-2002` to ask, `MOD-5004` after a no). A route with a local arm asks again before that arm hands
the job to the cloud one, OpenRouter's too: an `ai` grant taken back while the local model ran sends
nothing, and neither does a yes to the key taken back, or a monthly limit removed or lowered below
what the call booked and the month has used. The call is booked anew there, so a month that began
during the local run counts it. If that local run
fails and nobody has answered yet, the reply is `MOD-2002` with nothing booked, so the question comes
when the key is needed. A failure the
key would not have been handed asks nothing and stays `MOD-5006`: a chat had the model, and the
person does not let such a job go to the cloud, or Local AI is off (both `Error::NoFallback`), or
today's limit for the key's company is reached, or the mod has a monthly limit with less left than
the call's worst case on that key (a mod with no limit is asked, and the prompt sets one). A key PM
may not use where the person is is never asked about. Its worst case is priced from `direct_models.json` and booked before the send
(`llm_gateway::resolve` is the only planner a mod calls).

A Gemini key follows Google's terms, which differ by tier: Google may train on what a FREE key sends,
and does not on a paid one. A free Gemini key is refused in the UK, the EEA and Switzerland (PM's own
rule, from Google's terms, enforced from the OS time zone and never from the network), the tier verdict
is shown on the card, the chat chip, the sidebar footer, the role block and the On-battery question, and
an unknown tier reads as free. A yes to the On-battery question is forgotten when a key PM knew as paid
reads as free. The rule is a guard against mistakes, not a geofence, and it fails closed on a zone PM
can't place.

An Anthropic key follows Anthropic's terms: nothing is trained on without the customer's permission,
and a request can be kept for up to 30 days (up to 2 years if Anthropic flags it). Claude Fable is
only run on a workspace with 30-day retention, so it is offered with a warning (never a default) and
Claude Mythos is never offered or sent: the catalogue refuses the name, and so do the setting reader
and the adapter. The same holds for an OpenRouter model id: the list refuses one that names
Anthropic's Mythos (an `anthropic/` id or a `claude-mythos` one, never a bare word another vendor's
model might carry), the picker does not offer it, and OpenRouter's request is refused before it is
built. A stored one stays in its place, reads No longer offered, and the request naming it is
refused. There is no data-sharing tick-box for Anthropic, since it has no such programme.

**Co-signers.** Any carve-out from that filter (today: router models, whose pins apply to whatever
they resolve to, and a person's own provider key) is named in code with its reason. A silent
carve-out is a privacy regression that looks like a catalogue bug.

### I-14 · The DB mutex is not re-entrant — **Held**

Never take the connection guard while already holding it: the second take deadlocks the process
and presents as a frozen app, not an error. Helpers that quietly acquire the connection are the
usual cause, so check what a helper does before calling it inside a guarded block. And per
AGENTS.md rule 4, never hold the guard across an `.await`.

### I-15 · The vault walk changes in one place, and there are six of them — **Held**

Six production paths enumerate vault files, and a change to what a vault contains has to be
considered against all six:

| Walk | Owner |
|---|---|
| Rebuild sweep | `ingest::rebuild` |
| Key-migration re-encrypt | `ingest::convert_markdown` |
| Photo originals and pictures re-encrypt | `ingest::convert_bytes` |
| Plaintext export ("never locked in") | `ingest::export_plaintext` |
| Copy for a backup or an export | `vault::copy::files::durable` |
| Teardown | `vault::migrate::delete_vault_artifacts` |

**Why.** A walk that misses a subdirectory does not error — it silently excludes those files from
whatever it was for. A re-key that skips a subdirectory strands the files in it permanently.

A walk's completeness is cleared by an unreadable *entry* as well as an unreadable *directory*.
`Path::is_file()` and `Path::is_dir()` are `metadata(..).map(..).unwrap_or(false)` — they return
`false` both for "this is not that" and for "the stat failed" — so **they are banned inside a vault
walk**. Use `ingest::probe`, which distinguishes them: only `NotFound` may be read as an absence,
because a deletion decision may only ever be made on a *provable* absence.

**Co-signers.** A PR that adds a file kind or a subdirectory to the vault walks this list and
states, per row, whether it applies. A new walker is added to the table.

The folders that hold bytes rather than Markdown are named once, in `ingest::BYTE_SUBDIRS`: `photos/`
and `pictures/` (the pictures in PM's own documents, `pictures.rs`). Re-encrypt and export go through
that list; the rebuild sweep indexes neither folder; the backup's copy and the teardown take the whole
notes folder. `pictures.rs` walks its own folder once a week to remove what no text has named for 30
days, and it removes nothing when any file or folder couldn't be read.

---

## 5. Safety

### I-16 · Anything that sends, deletes, shares or spends is confirmed by default — **Held**

Actions that leave the machine or destroy data are user-initiated and confirmed, not inferred.
When PM proposes such an action, the proposal and the execution are separate steps with the user
in between. Default-on automation for this class needs an explicit product decision, not a
sensible-seeming default.

**Co-signers.** A new action in this class ships behind a confirmation, and its confirmation names
what will actually happen (which account, how many items, whether it can be undone).

People (v63) applies it to the actions that destroy a person's record: "Delete now" and deleting a
timeline entry are irreversible, so they always ask and say it cannot be undone. Deleting a label
and merging every identical pair at once ask too, even though Undo exists. A single merge shows its
preview with a Merge button but needs no typed confirmation, and moving someone to Trash and
applying a label do not ask: they are reversible (the 30-day Trash, the Undo strip).

Google Contacts (PR B) adds the confirmations for what reaches a real address book, each naming
the account. Moving a person to Trash asks only when they have a linked Google contact on an
account PM is sending for, with an "Also delete them from Google Contacts" tick that starts off;
ticked, the delete goes at the next send and Undo or Restore before then cancels it. Otherwise
Trash stays unasked, with the Undo strip. Turning "Send my PM changes to Google"
on while changes wait asks first, with the account and the counts of people and of deletes. The
import's "Also add these people to Google Contacts" tick is the bulk add, and leaves out look-alikes.
A merge says which Google contacts it will update, with the count taken in Rust over the links on
accounts whose sending is On right now: the merge dialog ("Both Google contacts will be updated to
match.", "Its Google contact…" for one, the number for more) and the "Nothing differs" preview
("{g} Google contacts will be updated to match."). Both stay silent when sending is off, and what a
merge marks is sent only after its Undo strip has gone. Forget this account's links and Stop
syncing each say what happens to the links. Nothing is sent without the account's sending being
On, so none of these is skipped by a default.

### I-17 · Ingested and inbound content is data, never instructions — **Held**

This is AGENTS.md rule 6, repeated here because it is the invariant most often broken by *adding a
consumer* rather than by adding a source. Document text, connector payloads, calendar fields,
issue comments and chat imports are all untrusted.

**Co-signers.** A new surface that puts third-party text near a model puts it in the user message,
never the system prompt, and keeps the system prompt byte-identical regardless of the item being
processed.

A contact is the plainest case. A person's names, notes and a vCard file's text are third parties'
words, so they are rendered as text (never as Markdown or HTML), and nothing on a model path, in a
mod or behind the MCP server names `people::` or `commands::people`, but for four things: the two reads that
maps of Atlas's own have, a yes or no that stops a web search, the assistant's read, and the read of a chat
that was allowed to see contacts (I-40).

**PM's own public list is a stranger's text too.** When somebody asks PM for something it doesn't have,
`pm_public.rs` fetches the project's issues and pull requests from two constant addresses, with nothing of the
person's in the request, and looks in them here. The titles go between the fences of the one request about PM itself
(`assistant/about_pm.rs`), which holds none of the person's files, days or people, only what says that they make PM.
An issue by somebody who doesn't work on PM is told of as a wish and never as a plan, and without its text. The
request that writes a prompt to copy doesn't get what says that they make PM either.

**The assistant reads people in full** (Atlas, 29-12-2026: "the assistant can read all contacts, all the
information"; until then this entry promised names, last met and birthdays only, and never a phone number,
an email or an address). What it is told may go to a cloud model, so the switch that turns the assistant on,
in its own tab, says so in words that stay on screen, a second switch keeps contacts out, and a restore switches the
assistant off (`location::opt_in`). The rest of this entry holds for a contact as for a title: the
gatherer (`assistant/`) puts everything it read between two `SOURCE_FENCE`s, each thing on one line of its
own with a dash in front (`bundle::data_line`), for the user message and never the system prompt. The
tests that put a fence, a heading and an order in every title (`assistant/bundle_tests.rs`,
`gather_tests.rs`) fail when a section forgets to.

**What another AI app wrote is outside text too.** The documents about the user's work in Claude or other apps
(`assistant/work_log.rs`) were written by models that read other things. Their lines go into the assistant's
bundle like every other, no chat is given them, and what PM remembers of them is kept as each document's words,
never as something PM knows. PM opens no link for it: only a document the connected Drive already brought can
be chosen. The same goes for the entries of a document the person asked PM to watch (`assistant/entries.rs`):
they are split and compared in code, kept without control or invisible characters, drawn as plain text, and only
an `http` or `https` address without a name or password in it is kept as a link. A few of them a day go into the
plan's request as data between fences, one line each, to pick the line on top of Focus (`assistant/pick.rs`).
What comes back is only which one: PM shows the entry's own words, and a reply that names none of them leaves
the choice to PM.

**A question typed in Focus is answered from all of it, and that answer reaches nothing** (#1446;
`assistant/focus.rs`, `commands/assistant_focus.rs`). The person's one yes to the assistant covers it, so it
looks things up through `assistant/for_chat.rs` with every `Area` allowed (contacts by their own switch). In
return the call has no web search, no tool and no way to change PM, and it asks as `Role::Assistant`, so a
local-only list never falls back to a cloud model. The only links that work in an answer are those PM wrote
for the ids a model cited (`cite.rs`, `<Markdown links="pm">`): any other address is drawn as its text, or a
line in a document could have the person carry their own data out with a click. The model that sorts a typed
line only picks a kind: the line that goes on is the person's own text, never the model's copy of it. And
with the assistant on, no line goes to a chat, which can search the web, before the person presses for it or
has let PM decide when to search.

**Where a line from Focus is looked up on the web, a chat does it, and the two share only text the person can
read** (#1446; `assistant/lookup.rs`, `commands/assistant_lookup.rs`). The assistant sees all of PM and never
the web; the chat has the web and a "no" for every `Area` (`lookup::start`), which counts for more than an
"always" the person gave their chats. **Out** goes the person's own line. Where the question needs something
of theirs as well, the assistant writes the words, and those are shown exactly and go only after a press
(`may_go`: letting PM decide doesn't cover them). **Back** comes the beginning of the chat's answer as text:
`lookup::gist` takes every link out, and the pages under it have the addresses the search returned, by the
numbers the answer cites. One more call may read the whole of it beside PM's own data, fenced (`beside`); like
every answer in Focus it returns words and can start nothing. After that no model is shown it again: a later
line learns only that there was an answer from the web, it picks nothing in PM (`focus::look_up`), it goes
into no other chat, and the chat itself is left out of the assistant's bundle and of the files a Focus answer
is given. A line goes on in the same chat only while that chat is as Focus left it (`is_as_left`).

**A chat sees nothing of PM until the person allows it** (#1442; Atlas, 29-12-2026: "the chat does not get
access to pm unless you allow it from a prompt which it asks"). A chat can search the web and its model may
be in the cloud, so what it may see is a matter of its own, whatever the assistant has. `assistant/access.rs`
keeps the answers, one for each kind of data: calendar, tasks and projects, files and past chats, contacts,
notes and mods, and what PM learned. `assistant/for_chat.rs` takes them as a value and reads no kind that
isn't in it, and so do the file search and the learned profile in `commands/conversations.rs`: the check is
in Rust, not on the screen. A send asks before it calls any model or the web, and only PM's main
window can answer. "Never" for every chat beats what a single chat was allowed; an answer PM can't read counts
as not given. What is looked up goes between two `SOURCE_FENCE`s in the one context message, for the user
role, as above. Nothing gathered becomes a web search by itself: a query is made of typed words
(`websearch.rs`, `web_decide.rs`), and the tests there plant a private title and look for it. A new kind of
data in a chat gets its own `Area`, or it isn't read.

The same goes for what comes back from
Google Contacts: a contact's fields are stored and shown as text, a Google reply's body never reaches
an error, a log or a model, and `scripts/check-contacts-write-fence.mjs` (I-40) is the gate that
fails the build when any other model path, a mod or the MCP server names `people::`, `commands::people`,
the People API or the sync.

A web result is the most hostile case: anyone can write one, for a question they can guess. PM makes the
search itself (`websearch.rs`) rather than letting a model's provider do it, so a page's words are PM's to
clean first. They become `RetrievedChunk`s and reach the model only through `grounding_sources`, fenced
and labelled like a document, never through a second path into the prompt. PM never opens a page a result
names. It holds the other way round too, because a search is also something PM **sends**: the query is the
message as the person typed it, or its beginning, and nothing PM knows, retrieved or worked out is ever
added to it (but for the words the assistant writes for a line from Focus, which the person reads first).
`Search::run` takes only that text, `websearch::for_message` is the only way to a `Search`, and
`conversations::send` is its only caller, for `send_message` and for a line from Focus. The tests that plant a file, a summary, a profile line and an earlier
message (`commands/conversations.rs`), and the one that reads the source tree for another caller
(`websearch_tests.rs`), fail when that changes. A query written by a model would be a new decision.
Nor is what Brave gave ever stored, since its terms allow transient storage alone: `messages.citations`
takes a web source only through `retrieval::without_web_results`, and titles and addresses live in
`websearch::Links`, in memory.

### I-19 · `safeUrl` gets the last word on a rendered URL — **Enforced**

react-markdown applies `urlTransform` **after** `processor.run`, so `markdown.tsx`'s `safeUrl` runs
*after* `rehype-sanitize`, not before it. That ordering is the whole point: the sanitizer's protocol
allowlist bails out "allowed" on any URL with no colon, so a **schemeless** target —
`//evil.example/x`, which the browser resolves against the page's own protocol and therefore straight
off-origin — passes it untouched. `safeUrl` is the only layer that can see that case, and its
protocol-relative guard must precede the `/`-prefix allowance, which would otherwise read the same
string as same-origin-relative and hand it back verbatim.

**Why.** The boundary used to justify itself with its own comment — "the sanitizer's protocol
allowlist above is what actually neutralises a hostile href" — which is false for exactly the class
no allowlist can match. The external-link interceptor is not a second net either: it keys on a URL
that *has* a scheme (`is-absolute-url` rejects `//host`), so it never sees one.

**Co-signers.** Anything added to `REHYPE_PLUGINS` goes *before* `rehypeSanitize`, which stays last.
Any edit to `safeUrl` keeps the `[/\\][/\\]` guard ahead of every allowance below it. A new surface
that renders ingested or model-authored content renders it through `<Markdown>` rather than
reproducing a `urlTransform` of its own. The one exception is a Google event's description, which
renders through `RichDescription` over `descriptionHtml.ts` (C19): it parses nothing as HTML, builds
React elements from an allow-list, and gives an `href` only to an address `linkTarget` takes
(absolute http, https or mailto, unchanged by `safeUrl`). An image has no source, whatever it says, with
one exception: in a document that is being read (`<Markdown picture>`), an address that is exactly
`pictures/` and a name PM gives a picture is handed to PM's own component, which asks the vault for that
file. It never becomes a `src`, and no other surface draws it. `markdown.test.ts` pins the rule and the
`/path` counter-case; `markdown.render.test.tsx` pins the resulting `href` and `src` at the DOM, so a
regression is a red test rather than a review miss.

### I-20 · A re-key carries the vault's owner forward; only a confirmed transfer changes it — **Enforced**

`vault::prepare_shareable` mints a **whole new** `VaultMeta`, and `build_passphrase_meta` stamps
`owner_sid` with the account doing the minting. Until `OwnerOnRekey` existed that stamp simply stood,
so any account that could unlock a shared vault became its recorded owner by changing the passphrase
— silently, with no notice to anyone. Every caller now states which it means: `Keep` copies the
source meta's `owner_sid` and `ownership_transfer` forward on a Passphrase source, and `Claim` —
reachable only from a takeover the user confirmed — stamps the new owner and records an
`OwnershipTransfer` in the MAC-covered metadata. Ownership is never acquired as a side effect of
minting metadata.

**Why.** The carry-forward, not the gate, is what makes the ownership record worth anything.
`vault_ownership` returns `Unknown` for every shareable vault off Windows, for every vault created
before ownership was recorded, and for any SID-lookup hiccup — and the gate deliberately falls open
there, because a vault nobody can re-key is the one unrecoverable state in this design. If `Keep` did
not preserve the owner, that fall-open *would be* the takeover. With it, the worst a bypassed or
fallen-open gate can produce is "re-keyed, ownership unchanged".

**Co-signers.** A new path that mints a `VaultMeta` passes an explicit `OwnerOnRekey` and defaults to
`Keep`; nothing reaches `Claim` except an action the user confirmed. A path that sheds sharing
(`private_meta`, `normalize_adopted_meta`) clears `ownership_transfer` wherever it clears
`owner_sid`, or the record outlives the ownership it describes. The gate decisions stay in the pure
`gate_for` / `private_gate_for`, one layer below the command, where the whole rule is table-tested
without a vault, a keychain or a Windows account.

### I-21 · One conversion redacts a request URL, and no call site formats a raw `reqwest::Error` — **Held**

`impl From<reqwest::Error> for Error` in `error.rs` is the single place a failing request's URL is
reduced to scheme + host + port (`redact_url`), and `Error::Http` holds the error as `#[source]`
rather than `#[from]` precisely so that conversion cannot be short-circuited by a `?`. A call site
that formats the error itself — `e.to_string()`, or `format!("{e}")` into a `LocalFailure.detail` or
a warning string — puts the path, query, fragment and any userinfo straight back.

**Why.** Several of PM's request URLs *are* the secret: a private iCal feed URL and a Drive
resumable-upload session both authorise by URL, and `secret.rs` already names ICS bearer URLs as in
scope. These strings are user-visible — a toast, a connector's error field, a local-AI failure detail
— so a leak here is a leak into wherever the user pastes them.

**Co-signers.** A new HTTP call site lets `?` do the conversion. If it genuinely needs to build its
own message, it redacts through `error::redact_url` first and never interpolates the
`reqwest::Error` whole. Nothing re-adds `#[from]` to `Error::Http`.

### I-22 · Calendar writes have one path, and nothing on a model path reaches it — **Enforced**

Changing a Google event (#884), an Outlook one (#1490) or an iCloud one (#1491) goes through
`commands/calendar_edit.rs` and nowhere else: its commands refuse every window but the main one and the pop-out Calendar
(`shared::caller_may_write`; the briefing window and any window added later are refused), its private
`google_io`, `outlook_io` and `icloud_events` are the only code that sends a calendar write (`outlook_io`
alone may name `microsoft::calendar_request`, the one function that can change anything in an Outlook
calendar, and `icloud_events` alone `dav::Client::save_to_icloud_calendar`, `move_icloud_event` and
`colour_icloud_calendar`, the three that can in an iCloud calendar), and the webview's wrappers are imported only by the editor's hook. The one other thing that writes is a mod's list
the user turned on (below), through that same path, with a hook of its own. No module that calls a model names any of it,
sends an authorised Google request, or holds a Google or Outlook calendar API URL; no other module holds
such a URL beside anything that could send more than a read; and the write path calls no model.
`scripts/check-calendar-write-fence.mjs` (`just calendar-write-fence`) and an `eslint.config.js` import
rule fail the build when any of that slips, and the fence checks its own lists of commands and wrappers
against calendar_edit.rs, ipc.ts and the ESLint rule.

**Why.** Each step that would let model output edit someone's calendar is small and plausible on its
own: a chat helper that imports the wrapper "to fix a time", a briefing that calls the command, a
model path that builds a Calendar URL and sends it with the stored token. None would fail a test.
PM's model calls also have no tools today, which is the other half of this guarantee.

**Co-signers.** A new write (create, RSVP, a series edit) is a command in `calendar_edit.rs`, added
to the fence's `WRITE_COMMANDS` (or `MOD_SYNC_COMMANDS`) and the ESLint rule with its wrapper (the fence fails until it is),
and sends through `google_io`, `outlook_io` or `icloud_events`. AI editing (Stage 4) is a deliberate design of
its own, with the user approving each change before it is sent, and it changes this entry and the
fence on purpose rather than routing around them.

**A mod's list in Google Calendar (#1405) is written by PM, never by the mod.** A mod of Atlas's own that
holds `calendar.sync` hands PM a list (a name, a day, how often it repeats, a few short lines) and is told
what changed in Google. It names no calendar and no event, and it can't start a sync. The user turns it on
in PM's own window (`SyncCalendarWindow.tsx`), which picks the calendar and shows every event as it will be
written; the yes carries a digest of what was shown, and a list that differs by then writes nothing.
`mod_calendar_sync.rs` holds the rules and sends nothing. `calendar_edit/mod_sync.rs` sends, through the
same `google_io` and the same checks as the editor (the account's editing choice, a fresh copy and its
version first). PM changes and deletes only events that carry its own mark for that mod, and events the
user ticked in that window; one the user ticked is never deleted. A change made in Google is offered to the
mod's page and never applied by itself, and more than a few deletes at once wait for a yes. The commands
are the fence's `MOD_SYNC_COMMANDS`, and their wrappers belong to `useModCalendarSync.ts` alone, which may
name none of the editor's. Rule 8 keeps every file under `src-tauri/src/mods/` from naming the sending
half. No model is involved.

**A line in the Focus box can ask for one new event or for one event at another time (#1447), and the fence
stays shut.** The model says which event of PM's own list, which day, which time and in which time zone (`assistant/events.rs`), and that is
all that comes out of `commands/assistant_orders.rs`. The box shows the event, the time it has and the time it
would get. After the person's yes there, the Calendar tab does what a drop does (`useMoveDrops`), from its own
row and with its own rights, questions about a series and about guests, and Undo; it moves nothing where the event
has another time by then. A new event only opens New event's form, filled in: nothing is saved before Save. The
line never deletes, invites, or changes a series' rule, and the briefing window doesn't offer it. Neither is ever
"small": "Don't ask again" doesn't cover them (I-46).

**What came of it stands in the assistant's list, and its Undo there goes the same way.** Once such a change has
landed, the editor's hook tells the list (`note_event_change`, for the main window; a row, no write to a calendar).
Undo in the list changes nothing itself: `changes::undo` answers which event goes back to which time, and the
Calendar tab moves it back as a drop, or asks its own delete question for a new one. An event that has another
time by then is left as it is, with no way round, and the row is marked undone only once the calendar's change
has landed. `changes.rs` refuses such a change from anywhere else: suggested, revised, or by a connected app.

**Everything at once.** A person can choose to link an account's calendar, contacts, files and mail with
one page at Google or Microsoft, and that choice, which says so where it is pressed, is their yes for each
of them: editing, sending and filing are on afterwards (`commands/everything.rs`). It widens nothing else.
Each service keeps a token of its own that renews with its own permissions only (`one_sign_in.rs`), every
write still takes the one path and the checks its own rule names (this one, I-40, I-43, I-47), and what
waited to be sent to Google Contacts from before stays held. No model, mod or app can start it.

**A Google calendar itself (#1724) takes a permission of its own.** Making one, its name, its colour and who
sees it go the same path (`calendar_edit/manage.rs` through `google_io`). PM asks Google for
`calendar.calendars`, `calendar.calendarlist` and `calendar.acls` when the person first uses one of these on
an account whose editing is on, or as part of everything at once, and nobody else is asked anything: an
account without them looks and works as before. An answer with a box left unticked changes nothing. Nobody is
let in, given more or shut out before a yes to a sentence that names them, the calendar and what they get to
see, and the command refuses when Google's list says something else than what was shown. PM makes nobody an
owner, changes no owner, and has no request that deletes a calendar: both stay in Google Calendar.

**Outlook calendars are read-only until the user turns editing on**, per account, as Google's are.
Linking asks Microsoft for `Calendars.Read`; only the account's own "Turn on editing", or everything at
once, asks for `Calendars.ReadWrite`, with `MailboxSettings.Read` for the names and colours of the
account's categories, which PM never changes, and PM writes only while the user's choice is on *and* the stored sign-in holds
that permission. The rules a write follows (a fresh copy first, a version compared before it is sent,
who is emailed, what Undo may put back) are written once, against Google's event shape;
`calendar_write/outlook/` translates, and what Outlook can't hold is refused there with nothing sent.
Outlook emails an event's guests whatever PM asks, so a change to an event with guests is always
shown with who will be emailed before it goes. A calendar somebody shared with the account stays
read-only until the person presses its own button, which asks for `Calendars.ReadWrite.Shared`; on one,
PM never answers, declines or sets categories, because that would be done in the owner's name.

**Apple (iCloud) calendars are read-only until the user turns editing on**, per account, too. An
app-specific password can always change a calendar, so nothing at Apple holds PM back before then: the
user's choice (`icloud_editing`) is read by every write command when an event is opened and again when it
is saved, and removing the account's calendars clears it. Syncing (`calendar_icloud.rs`, `commands/calendars/icloud_turn.rs`)
asks with PROPFIND, REPORT and GET only. A change is one event file, read fresh, changed line by line
(`calendar_write/icloud/`: what PM doesn't model goes back as it was) and sent with that version's
`If-Match`, or `If-None-Match: *` for a new one, so nothing changed at Apple meanwhile is overwritten.
"This and following" is two files, the rest of the series beginning as a copy of its own event, and an event
goes to another calendar of the account by a MOVE, whole or not at all and never over another file.
An event with guests is never changed, since it isn't known whether Apple emails them, and a calendar
shared to read stays read-only.

### I-23 · Nothing in the page parses HTML or writes an HTML string into it — **Enforced**

No code in `src/` hands text to an HTML parser (`DOMParser`, `createContextualFragment`,
`setHTML`, `parseHTMLUnsafe`) or writes markup into the page (`innerHTML`, `outerHTML`,
`insertAdjacentHTML`, `document.write`, `srcdoc`, `dangerouslySetInnerHTML`, `execCommand`'s
`insertHTML`); `createElement` and `execCommand` take only literal names. Google's formatted event
descriptions (#884, C19) are read by a character tokenizer (`src/kit/lib/htmlTokens.ts`, which mods use too)
and the codec over it (`descriptionHtml.ts`), and are drawn as React elements or DOM nodes made one
by one. The `no-restricted-syntax` rule in `eslint.config.js` (`HTML_SINKS`) fails the lint on any
of them in shipped code, the calendar editor's hook included; only `*.test.{ts,tsx}` files are
exempt, in a block of their own. `src/lib/htmlSinkFence.test.ts` lints each form through ESLint's
own API.

**Why.** Each is an XSS sink CodeQL reads, and its highs block merges: CodeQL alert #31 came from
an inert `DOMParser` parse of a description, because the same field also takes text the user typed.
An inert parse is still a parse, and the next "quick" `innerHTML` for formatting would reopen it.

**Co-signers.** A new reader of formatted text extends the tokenizer and draws React elements or
nodes made one by one, never a parse. A new sink the rule doesn't name gets a selector in
`HTML_SINKS` and a case in the fence test. A link the drawn view (`RichDescription`) makes carries only
an address `descriptionHtml.ts`'s `linkTarget` takes (absolute http, https or mailto, unchanged by
`markdown.tsx`'s `safeUrl`, I-19). The editor's box also holds a phone number `keptLink` keeps, so the
link survives a save, and its click guard never opens one. Neither ever draws a string the user is
still typing.

ProseMirror, the document editor's view, does parse HTML when left to itself: the clipboard's, on a paste
or a drop, inside the library where ESLint can't see it. `RichDocEditor.tsx` takes `paste`, a `drop` from
elsewhere and a `beforeinput` paste over before the library does, and hands it nodes that are ready
(`lib/docEditor/clipboard.ts`). The formatting of a paste is read by `lib/docEditor/pastedHtml.ts`: the same
tokenizer, and the document's own nodes made from the tags on its lists. No element is made, no attribute or
style is carried over but a colour as `#rrggbb`, a side and a link `canOpenLink` takes, and what is too deep,
too long or unknown comes in as its words. A new way in (another DOM event, `pasteHTML`) is taken over the
same way; the "nothing but words and formatting" test in `DocumentEditor.test.tsx` holds the ones there are.

The formatting Markdown has no marks for is written as a few HTML tags (`<u>`, `<mark>`, `<sub>`, `<sup>`, a
colour, a side), and those aren't parsed either. `lib/markdownTags.ts` takes a tag only when it is, letter
for letter, on its list, and any other stays text the reader drops. A colour goes through the sanitizer as
`data-colour`, whose value the schema pins to `#rrggbb`, and becomes a style only in React or by
`style.setProperty`. A new tag is a new line on that list and in that schema, never a wider pattern.

### I-24 · A mod frame is `<iframe sandbox="allow-scripts" allow="">` in `ModFrame.tsx`, and no frame is anywhere else — **Enforced**

The only `<iframe>` in `src/` is the one in `src/components/mods/ModFrame.tsx`, written with the literal
attributes `sandbox="allow-scripts"` and `allow=""`, no spread, and nothing beyond `key`, `ref`, `src`,
`title`, `className`, `style` and `onLoad`. Nothing in the page makes a frame another way (`createElement`,
`jsx`, a tag name held in a string, `<object>`, `<embed>`, `<frame>`, `<portal>`, `<fencedframe>`), and
nothing reads or writes a frame's `sandbox`, `allow`, `allowfullscreen` or `credentialless`. The
`no-restricted-syntax` rule in `eslint.config.js` (`FRAME_SINKS`, `NO_IFRAME_ELEMENT`, `NO_IFRAME_NAME`,
`MOD_FRAME_SHAPE`) fails the lint on each, in TypeScript and in plain JavaScript under `src/`; only tests
are exempt, and the description tokenizer may name "iframe" as data. `src/lib/frameFence.test.ts` lints
each form through ESLint's own API. Over the frame's bridge, nothing a mod sends becomes an attribute, a
class, a style string or markup: a height request is a number `modBridge.ts` clamps, and a call runs under
the session PM opened for that frame, never one a message names.

**Why.** PM's commands have no per-window ACL, and Tauri counts the `pmmod` scheme as local (Mods spec
§1.4). The sandbox is what makes a mod's frame an opaque origin: on WebView2 a frame that lost it sends
`Origin: http://pmmod.localhost`, which Tauri treats as local, and reaches every command. Main's CSP frames
any mod path, so an unsandboxed frame written anywhere in the page is the hole. Anything in `allow` hands
the frame a permission the scheme's Permissions-Policy then has to take back.

**Co-signers.** A surface that shows a mod renders `ModFrame`, never a frame of its own. A change to the
frame's shape (a new attribute, a wider sandbox) changes this entry, `MOD_FRAME_SHAPE` and the fence test
together, and the sealed-frame regression job (`tests/sealed-frame`, `.github/workflows/sealed-frame.yml`)
re-measures it. Its harness (`frontend/harness.js`) mounts the probe from its own copy of the frame's
`sandbox` and `allow` values, and the app's `build.rs` refuses to build unless those equal the literals on
ModFrame's `<iframe>`, so the job can't measure a different shape from the one that ships. It speaks the
same bridge, and fails on any IPC escape or network leak on all three engines. What it doesn't run is
`mods/runtime.rs`'s serve decision (which file, and which as a document): its scheme is a small mirror of
that, and runtime.rs's unit tests are what hold it.

### I-25 · No mod ships in the installer — **Enforced**

A mod reaches a user only as a signed `.pmmod` release asset, installed through the Mods tab (Mods
spec §1.1, §1.3). First-party mod source lives under `mods/` in this repo and is built into its own
`.pmmod` files: nothing under `mods/` is in any `bundle.resources` (or any other bundle key the gate
reads that copies repo files into the installer: `linux.{deb,rpm,appimage}.files`, `macOS.files`,
`externalBin`, and the path-valued keys `icon`, `licenseFile`, `macOS.frameworks`, the NSIS and WiX
templates, hooks and fragments, and the deb/rpm scripts, all listed in `PATH_KEYS`, each read under
every spelling Tauri accepts: camelCase, kebab-case aliases such as `license-file`, and `macos`), and
nothing in `src/` imports `mods/`. The list is Tauri 2.10's path-valued bundle keys as of writing: a
new Tauri bundle key that copies files is not seen until it is added to it, so adding a key to a tauri
config is a review item for it.

**Why.** An installed mod is one the ledger recorded after the verifier accepted it, under the
switches, the blacklist and the user's own uninstall. A mod inside the installer would skip every one
of those, and would ship to every user with each PM release.

**Co-signers.** `scripts/check-mods.mjs` (`just mods`, in `check-fast`, pr.yml's hygiene job and
pre-commit) fails on a `mods/` path in a bundle's resources (and the other file-copying keys above)
and on a `src/` import of `mods/`. The sources are read the way Tauri reads them (each platform file merged onto the base per RFC 7386, a
list or a map, a glob matched against `mods/`, a folder that holds the repository refused), and each
import specifier is resolved against its file, so PM's own `src/components/mods/` is not confused for
the top-level folder. It reads source only. It also reads every Rust file under `src-tauri/` and
fails on an `include_str!`, `include_bytes!` or `include!` of a `mods/` file in non-test code: a
string literal is resolved from the folder of the file holding the macro (as rustc does), and
`concat!(env!("CARGO_MANIFEST_DIR"), "...")` from the crate's folder. A form it cannot resolve that
mentions `mods/` fails closed. Test code is exempt: `tests.rs`, `*_tests.rs`, a `tests/` folder and
an item behind `#[cfg(test)]` exactly; any other test-only use is allow-listed by file path in
`RUST_INCLUDE_ALLOWED`. A `build.rs` that names a `mods/` path and uses `OUT_DIR` is refused too.
What it does not read: a path built at run time or by joining pieces in code (a `build.rs` doing
`Path::new("..").join("mods")`), which is a review item. The same gate holds each
manifest to `package.rs`'s rules (and pins a first-party mod's author and `sourceRepo`), and
`check-version-lockstep.mjs` uses it for D12: a change that touches only mod folders (`mods/<id>/`)
owes the mod's own version bump, not PM's. A shared file directly under `mods/` (`vite.config.ts`,
`tsconfig.json`) decides every mod's bytes and no one mod folder owes a bump for it, so it is PM's
change and PM's version moves. The key-id and permission-row rules of Mods spec §7 are held by the
Rust tests (`keys.rs`, `api/table.rs`), not repeated here.

### I-26 · Every PM window is built through `mods::build_window` — **Held**

The main window (`tauri.conf.json` says `"create": false`, and `setup()` builds it through
`mods::build_main_window`), the briefing panel (`tray.rs`), the pop-out Calendar (`popout.rs`),
the pill of a meeting's recording (`pill.rs`) and the daily question about moods (`mood_reminder.rs`) are each built by `mods::build_window`, or for the main window by the `build_window_with` it wraps
(`src-tauri/src/mods/mod.rs`). It adds the navigation guard, the download refusal, the top-frame and
WebRTC init scripts, WebView2's browser args (which point at PM's sinkhole proxy, or at a dead port
when the sinkhole couldn't be bound), on Windows PM's one WebView2 environment (which carries those
args and keeps WebView2's crash reports on the computer, `engine::WINDOWS_CRASH_UPLOAD_OFF`; the main
window creates it, in the data folder Tauri gives every window), and the engine switches (Mods spec
§1.4). A test in that file fails if the config entry is created by Tauri again.

**Why.** WebView2 refuses a second webview in the same user-data folder with different environment
options, browser args included, and every PM window shares one. So on Windows a window built with a
bare `WebviewWindowBuilder::build` fails to open beside a sealed one, and one built with an
environment of its own differs from PM's in the crash option, which WebView2 may refuse, or may let
it share the browser process with, leaving which option is in force unknown. Everywhere else, it
opens without the guard, which is the wall that keeps a mod's page from becoming a top document
holding Tauri's invoke key.

**Co-signers.** A new window goes through `build_window` with `Role::NoMods`. Only the main window is
`Role::Main`, the one that may load a mod frame and whose switches decide whether the engine is sealed.
The exception is a switch whose setting WebView2 shares between every window (SmartScreen's and crash
reporting's, `Platform::folder_wide_switches`): its failure in a `Role::NoMods` window unseals the
engine too. Nothing else creates a WebView2 environment: when the main window couldn't be built with
PM's, every window is built without it (`engine::build_main_retrying`), and the engine is unsealed.

### I-27 · A mod reaches the webview only as verified bytes, and its id only as a `ModId` — **Held**

Mod files are served by one handler, the `pmmod` scheme (`src-tauri/src/mods/runtime.rs`), and only
files of a package `mods::package::verify` accepted, registered through `InstalledMod::from_package`
and still matching their verified sha256 on disk. A mod's page renders only as a one-time entry URL
minted by `mod_frame_open`; every other HTML, XML or SVG response is an attachment, which WebKitGTK and
WebView2 turn into a refused download. WKWebView renders it all the same (wry's response delegate reads
no `Content-Disposition`), so on macOS the navigation guard alone keeps a non-entry page out of a frame.
A mod id is checked once, by `mods::ids::ModId::parse`, before it reaches a path, a header, a URL, a
`source_id` or a table row.

**Why.** PM's commands have no per-window ACL, and Tauri treats the `pmmod` scheme as local, so the
handler, the sealed frame and the navigation guard (I-26) are the only walls between a mod and every
command. A second way to put mod bytes in a webview (an `asset:` protocol, a blob URL from PM's page, a
file written outside the verified set) skips all of them, and an id that wasn't parsed can carry `..`,
a `;` into the CSP, or a Windows device name into a path.

**Co-signers.** The install path (Mods PR-1 slice 3) writes exactly a `VerifiedPackage`'s bytes, runs
the checks the verifier can't (index, blacklist, newer version, publisher pin, API range) and calls
`ids::check_tier`; storage and the dispatcher take a `ModId`, never a bare string (a connected app of
the MCP server is not a mod: only its per-app limiter keys are `mcp.c<client id>`, which parse as a
`ModId` so the limiter's types are reused, and no app is ever a `mods` row, a grant or a frame;
I-39); and nothing else registers a scheme, protocol or URL that serves mod files.

### I-28 · A store a newer PM wrote is refused untouched, and the refusal never reaches a destructive path — **Held**

`migrations::run` refuses a store whose `user_version` is past this build's migrations (or negative)
before it writes anything, with `Error::Vault` coded `VaultFaultCode::NewerStore` and
`db::NEWER_STORE_MSG`. Every open goes through `db::open`, so boot, retry, unlock, join, restore,
switch-to-vault, the lock session's reopen and a vault move all get the same refusal. The recovery
paths that delete, replace or re-key key on a code or on `WRONG_KEY_OR_CORRUPT_MSG`, which the newer
message shares no words with: "Start fresh" refuses it by code (`wipe::reset_refusal`), "Start a new
empty store" accepts only `StoreMissing`, the boot open's stale-key branch clears a cached key only on
the brick message, a restore promotes nothing, re-homing a restore reads it as not pristine, and the
open-error screen offers only "Try again" (`VaultOpenError.tsx`). Tests pin the refusal itself, the
reset gate, restore, re-homing, unlock and the screen; the stale-key branch and "Start a new empty
store" are held by their code-or-literal gates, which need a keychain or a live app to exercise.

**Why.** Before this, `run` simply skipped a newer store and opened it as if current, which was safe
only while every migration was additive. Mods v61 is the first that isn't safe to ignore (it drops
the Map's `doc_layout` cache; v62 asks for the Pinboard's move into its mod, which copies the board and
never deletes the old row, I-36), and from here on a newer
store is the user's whole library at a schema this build can't name. Opening it would misread it; any recovery that treats it as damaged deletes it.

**Co-signers.** A new open path goes through `db::open`, never `open_keyed` plus its own migrate. A new
recovery that deletes, resets, re-keys or overwrites a store after an open failure branches on the
fault's code and refuses `NewerStore`, and never matches error text to decide. A migration that an
older build must not survive also bumps the backup `FORMAT_VERSION` (`backup/format.rs`), unless
the format already keeps that build out: v61 and v62 did not bump it, because a format-2 archive may
hold a store at v60 or later and a build that predates this invariant already refuses format 2. A migration
may drop only a derived cache nothing reads or refills any more, and the guard
(`RETIRED_DERIVED_CACHES` in `db/migrations.rs`, AGENTS.md rule 3) allows exactly that one drop at
exactly that one index.

### I-29 · Everything keyed to a mod cascades from `mods`, and attribution never does — **Held**

Uninstall is one `DELETE FROM mods` (Mods spec §1.3): grants, private storage, per-document rows,
secrets, overlay entries and AI reservations all `REFERENCES mods(id) ON DELETE CASCADE` (v60), and
`foreign_keys` is on for every connection `db::open` returns. Two things are deliberately outside it:
`mod_ledger` (which mod made a task or milestone) names the mod as plain text with who it was (its
publisher pin, whether it was signed, and its install id) and cascades only from its target, and
`usage_log.mod_id` is plain text. A gift is a mod's "own" (`mods::policy::made_it`) when its
`mod_ledger` row has the installed row's id and signedness, and then, for a signed maker, the same
pin (a reinstall edits its gifts again), or, for an unsigned maker, whose pin is only what its own
manifest claimed, the same install id, which only an update or a repair keeps. So neither another
publisher's signed mod nor any unsigned file that reuses a removed mod's id and copies its pin can
edit what that mod made.

**Why.** A per-mod table without the cascade is residue every uninstall leaves behind, invisibly,
secrets included. Attribution with the cascade would erase "made by X" on uninstall and lose a
reinstall's claim to edit its own gifts; spend history with it would make an uninstall rewrite the
Usage & cost totals.

**Co-signers.** A later table holding a mod's data references `mods(id) ON DELETE CASCADE` and gets its
row in SYNC-SET.md; a later record of what a mod made follows `mod_ledger` (text id, FK to the target
only). The cascade tests in `db/migrations.rs` gain the new table.

### I-30 · Mod files are written, moved and deleted only by the ledger, from the `mods` rows, by the writer — **Held**

Everything under `data_dir/mods` goes through `mods/disk.rs`, named by a `ModId`, a `VersionName`, a
checked vault id and a checked store id, and every change holds the runtime's ledger lock
(`mods/ledger.rs`). Each store has its own folder, `mods/<vault_id>/<store_id>/`: the store id is
random, kept in that store's `settings` (`mods_store_id`), and cleared by a restore, so a restored
copy (which keeps the vault id) never shares a folder with the store it came from. A `mods` row never
names files that aren't there: an install writes and fsyncs its files and renames them into place
before the row commits, and rolls them back if it doesn't. The boot sweep runs only after this
instance opens a store as its writer (`lock_session::holds_writer`), only from a positive listing of
the `mods` table, and not at all when that listing can't be read; a mod folder no row names, and a
version folder its row doesn't name, are moved to `.quarantine/` for 30 days, never deleted on sight
(only an update's own prune deletes, after its commit), a quarantined copy whose files exactly match a
row that names it again is put back, an exact copy in another store of the vault is copied in (never
moved, and on a blocking thread after the load, never inline in an open path), and a row whose files
are missing is parked, never deleted. Only the open store's folder is
ever changed, except to remove a store PM has just deleted, and then only once every row of the open
store was looked for there (a row this PM can't read back, or whose files differ, keeps those
folders); another store's is only read. Tests pin the
failure points, the read-error skip, the writer rule, the sweep, the recovery and two stores of one
vault side by side.

**Why.** A sweep that read "no rows" from a closed or curtained store would remove every mod, and an
unsigned one can't be re-fetched. A sweep made from another store's ledger, or an older copy of its
own, would do the same to the files that ledger doesn't name. A row that names missing files serves
nothing and can only be repaired; a folder no row names is residue that survives every uninstall.

**Co-signers.** A new writer of mod files (the Storage tab's "remove all mods", slice 7's auto-install)
goes through the ledger and its lock, never `std::fs` on its own. A new open path calls
`lock_session::engage` after the store opens, which is where the writer's mods load (or, when it isn't
the writer of an open store, where the registry is emptied); a path that takes the connection itself
calls `ledger::on_store_closed` before it can return, or, like `vault::migrate::relocate`, whenever it
returns with no store open. A new way to copy a store into a new one (restore is the only one
today) clears its store id with `ledger::forget_store_id`. A new "remove this vault's data" path
removes `mods/<vault_id>/` as `wipe::remove_vault_artifacts` does (spec §6) or, outside the wipe,
through `ledger::remove_deleted_vault` (the shared-vault delete and its acknowledgement), and a path
that deletes one store and keeps the vault (the re-homed restore's pristine home) removes that store's
folder through `ledger::remove_vacated_store`.

### I-31 · The safety list's seen seq only rises and lives outside the DB, and a remote list never deletes user content — **Held**

The signed mod index (Mods spec §1.10) is accepted only through `mods::index::verify_index` (both
files capped, the signature checked before the JSON is parsed, the JSON parsed strictly, the trusted
comment equal to the JSON's seq, expiry and revocations, and only the rollover key revoking a key)
and `index::judge` (no seq below the release's `MIN_INDEX_SEQ`, below the seen one, or equal to it
with other bytes). A catalogue entry that asks for a permission this PM doesn't know is set aside
(`Index::set_aside`): PM never offers, installs or updates to it, its id stays taken, and the rest of
the index, the blacklist included, applies as signed. Every other fault refuses the index.
What a machine has accepted lives in one per-machine file,
`data_dir/mods-index.json` (`mods/index_state.rs`), never in the vault DB: the seen seq and its
index's sha256, the Atlas key ids seen revoked, the last good fetch and the cached index pair. Its
seq never goes down and a revocation is never undone (`index_state::plan`), with one exception: an
unexpired, rollover-signed index that revokes a key the machine still trusts sets its own seq,
whatever was seen. Reading fails closed: no file is a first run, with the floor at `MIN_INDEX_SEQ`;
a file that is there but unusable (unreadable, damaged, a format this PM doesn't read) is a fault,
and its second copy, `mods-index.json.bak` (written after every save, part of the record), stands in
when whole; with neither whole, no fetched index is taken at all, and nothing is downloaded, never
"nothing seen", which would let a replayed authentic index roll the seq back. Every signature PM checks for a mod, a package's or the index's, is checked against
`keys::KeyRing::trusted` with the recorded revocations, never against the embedded keys as they
are. A blacklist entry only restricts: "paused" stops a mod and keeps its data; "removed" deletes
its files and its cache-class rows, and its content-class storage and its gifts wait for the user's
confirmation (I-16). Tests pin every acceptance rule, the revocation gate, the file's atomic write
and its corruption handling.

**Why.** A `.pmbackup` restore copies the DB verbatim, so a seq kept there would roll back with it,
and an old but authentic index would then lift a pause or un-revoke a removal. A seq that could go
down for any other reason is the same replay. A leaked main key that signed a huge seq would lock
every machine out of the real index for good without the rotation exception. And a "removed" entry
that deleted user content, by mistake or from a leaked key, would wipe data on every machine at
once, with no way back.

**Co-signers.** The fetcher records an index through `index_state::accept` with `Origin::Fetched`,
off the async runtime and never under the DB lock. A restore commit runs the backup's copy of the
index pair through `accept` with `Origin::Restored`, never writing a seq from a backup on its own.
Whatever applies a blacklist entry goes through the ledger (`Ledger::apply_blacklist`, planned by
the pure `safety::plan_row`): the registry is cut first, then the row is written, then the files go,
so a failed write never leaves a restricted mod running, and a "removed" row stays `paused` with
`state_reason = blacklist-removed` until the user answers the uninstall dialog. It deletes the
mod's folder, its grants and its rebuildable rows (cache-class `mod_kv`, `mod_doc_data`,
`mod_overlay`, `mod_focus_lines`, `mod_things`), and leaves content-class `mod_kv` rows, `mod_ledger` gifts and the secrets for the
user's confirmation; nothing installs onto, loads or copies back a removed row. An expired index
restricts but never resumes, installs or updates. The backup manifest carries the cached index
*pair* (`mods_index`), never a bare seq, so what a restore feeds the acceptance rules is
authenticated. A dev build's test key and index URL come only
from `keys::dev_setting`, which needs `PM_DATA_DIR`, so a test index never reaches the real data
folder. Each release raises `MIN_INDEX_SEQ` to the live index's seq at the time, never above it. A later index format goes out as a new asset beside `index.json`, so an older PM keeps its
blacklist.

### I-32 · A copy of the store leaves the computer only through the strip, and a restored store is reset before it serves — **Held** (one gate: `backup::strip`'s site scan)

Every file that carries the database off the live store (the typed `.pmbackup`, the scheduled and
cloud backups that share `run_backup`, and the export zip) takes its copy of the vault through
`backup::strip::copy_for_leaving`: the vault's files, and its store page by page as it is, of one
moment and while PM goes on writing to both (`vault::copy`, I-43). Then, on the COPY's own connection,
`secure_delete` on, the deletes of D4 (`mod_secrets`, `mcp_clients`, `mod_doc_data`, cache-class
`mod_kv`, every `installed_from = 'folder'` mod and the rows hanging off it, and content-class
`mod_kv` when "Also save mod data in my backups" is off), a folder mod's name taken out of what
outlives its row (its gifts' `mod_ledger` attribution blanked to "a test mod", its
`usage_log.mod_id` set to NULL, its overlay out of the calendar's hidden set), then a `VACUUM INTO`
the file that leaves (no temporary database: the bundled SQLCipher keeps those in RAM) and a check
of each step on that file, so nothing is left in a page or a free page, of what the strip took or of
what somebody had deleted in the live store (the first copy has its free pages). A copy whose strip
fails is deleted and the backup fails, with an error; no archive that might hold a secret is
written. The copies are made under `data_dir/copies-in-progress/` (`strip::WORK_DIR`), on disk,
never the OS temp dir (tmpfs, RAM, on many Linux desktops). The notes in it are as they are in the vault: those
of a private vault whose files aren't encrypted can be read there, as they can in the vault itself, and
for no longer than the archive takes to make. Then all of the copy is deleted (`strip::clear_copy`), before an
upload begins, and a run that can't delete it fails and says so; only the encrypted archive is there while it
is sent. However a run ends otherwise, its folder goes with it. PM's exit runs no destructors. It gives a run
two seconds to stop, and if that isn't enough (the strip can't be stopped) it takes the copy away itself, the
notes first (`strip::clear_at_exit`, best effort). Windows keeps a file that is in use, so an ordinary quit can
leave the store there, which is encrypted, until PM next starts. A crash, a kill, a power cut or the updater on Windows, which ends
PM without its exit, can leave the notes too, until then. The boot sweep takes whatever was left, and logs how
many folders it couldn't, and so does the wipe. A run creates only that one folder, never the
data folder itself (a wiped PM creates nothing), and refuses before the first copy when the volume
has less free than twice the store plus the vault's other files, those files once more if the archive
is written to that same volume (into that folder for a scheduled or cloud backup, or to wherever on it the user
chose), and some for the user's own saves (`strip::room_needed`); an archive that goes to another volume
has to fit there. The refusal says how much is needed and how much there is. A volume is unknown when PM can't
tell which one a folder is on, or it doesn't say how big it is (`hardware::volume_of`: some network shares, on
Windows and a Mac every one). It is then not checked, and never judged by the figures of another disk: a full one
fails the run, which says so and leaves nothing half-written. The check is an estimate taken once, before the
copy: a pack that still hits a full disk says so (`strip::say_if_disk_full`, also for the last zstd frame and
the rename, which keep the OS error's kind) rather than failing with a raw I/O error. A Proton or Drive restore downloads
its archive into a folder of the same place (`restore_scratch_dir`), for the same reason (not out
of RAM); that download is NOT space-checked, its size isn't known to the command, so a full disk there
fails the run, as one that fills during an unpacking or a write does, said as a
full disk (`Job::Restore`, `Job::Export`; the Proton CLI's own stderr is recognised by the OS's
wording of it). The copy is opened with the key the live store
was opened with, read from the open session under the DB guard that fixes the moment of the copy, never
re-resolved from the keychain. A new place that copies the store out calls the same function;
`every_site_that_copies_the_store_out_goes_through_the_strip` fails on any other `vacuum_into` in
the app outside `vault/migrate.rs` (its rollback copy never leaves the vault folder) and the test
fixtures, on a copy made page by page anywhere but in `vault/copy.rs`, and on anybody but the strip who
asks for that one. The test reads every page of the stripped file decrypted (free pages included), so a
value left in the file is found where grepping the encrypted bytes could not. A restore's commit
(`switch_to_vault`) runs `backup::adopt_mods::reset_for_adopt`: developer mode off for EVERY device
(`devmode::all_devices_off`: an empty per-device record, and the old row written `"false"` for an
older PM sharing the vault; this PM never reads it), `mcp_clients` cleared, the Pinboard's re-arm
(`autoinstall::rearm_pinboard`, I-36), the travel check's location opt-in emptied for every device
(`location::opt_in::all_off`: this computer's device id survives a restore onto it, so the restored
list would otherwise switch location reads back on here; a restored vault reads location off on
every computer until someone turns it on there), and the MCP server off
(`adopt_mods::switch_mcp_off`: the vault
forgotten in this device's own `mods-mcp.json`, which holds the switch and the pairings, written after
every store step so a reset that fails earlier changes nothing there, and one that fails later leaves
the server off; I-39). The store steps run in one transaction (the MCP file write is not part of
it and can't be rolled back, which is why it comes after them), before the store is attached, so before the first load of its mods; that load pauses
each active unsigned mod with the reason `dev-mode` (I-34), the same state switching developer mode
off leaves. The re-arm is the one step that gives something back: a backup taken with "Also save mod
data in my backups" off holds the Pinboard's legacy row but not the mod's board, so it owes the copy
again. It only INSERTs `pinboard_move_pending` and `pinboard_move_restored` (it never touches
`settings['pinboard']` or any mod row) and deletes the move's own bookkeeping keys (`pinboard_moved_sha`,
`pinboard_move_conflict`, `pinboard_move_repaired`); it writes nothing unless every condition in I-36
holds. A reset that fails refuses the switch. Joining a shared vault (`adopt_shared_vault`)
writes nothing: developer mode is per device (I-34), so the joiner's device has no entry in the
record and reads as off while the vault's other devices keep theirs, and the connected apps are per
device too; the store is the vault's, in use by its other accounts and machines. The join has no
developer-mode step at all (an earlier design sealed an empty record at the join, to stop a
carry-over from the old row; the carry-over is gone, so the seal is too, and a joiner's first open
can never be handed an "on"): `a_join_names_no_developer_mode_code_and_a_restore_resets_before_it_attaches`
reads the join's source and fails on any mention of developer mode, the old row, the record or the
restore's reset in it, and on any caller of `all_devices_off` but the restore's. **Only
`mods/devmode.rs` names the old row, and only to write it off** (`all_devices_off`; the constant is
private to it): `the_old_dev_mode_row_is_named_only_by_devmode_and_only_to_write_it_off` fails the
moment any other Rust code names it, or `devmode.rs` uses it in any way but that one `UPDATE`.
Nothing reads it: not a carry-over, not a migration, not the Dev tab (its value shows redacted).
An archive never pairs one vault's settings and notes with another's database: all of a copy is made
under one hold, a switch takes the slot a backup has (I-43), and the settings that were copied are
refused if they are another vault's or, in a shared vault, ask for another key than the store in the
copy is under. A backup from before I-43 can hold a file that no row of its store names, of anything that was
added while it was made. The switch says how many documents of PM's there are like that, and that a Rebuild
adds them (`commands::backups::documents_not_shown`).

**Held to the limit of what the store records.** What names a mod outside the `mods` cascade is
blanked for every folder mod AND for every unsigned mod whose row is already gone (an uninstalled
test mod keeps its ledger rows and spend, I-29, and the ledger has no column for how a mod was
installed, so an unsigned mod is treated as one: it is not in the catalogue, so its name, author
and repository are unpublished work). A gift of an uninstalled unsigned file mod therefore also
reads "a test mod" in a copy that leaves, and a restore of that copy can't match it to a
reinstall. The same holds for spend alone: a `usage_log.mod_id` with no `mods` row and no signed
ledger row (a mod that spent and never made a gift) is blanked too, so an uninstalled signed mod's
spend with no signed gift also reads as PM's own in a copy that leaves. Recording the origin at
install would need a migration and would lift this limit.

**Why.** A backup is portable and carries the database key, so whatever is in `pm.sqlite` is as
readable as the passphrase is guessable, and a plain `DELETE` leaves a row's bytes in the page.
Mod secrets are the user's typed credentials and the connected apps' tokens belong to the device
that issued them; neither may travel. A restored store arrives with the other place's developer-mode
record, which would otherwise let unsigned installs run where nobody chose them. A joined store is
not another place's copy but the same store its other users are using: resetting it at a join would
switch dev mode off for them and disconnect their apps, which is why the join writes nothing about
developer mode or the apps (I-32).

**Co-signers.** A change to the mod tables adds the new table to `strip` (the child-table guard
test fails on a table that references `mods` and isn't listed) or says why it is safe; a new place
that names a mod outside the `mods` cascade (mod-made documents' `source_id`, for one) blanks a
folder mod's name there too. The strip doesn't touch `documents.source_id` (`mod:<id>:<key>`) or a
mod-made note's file name (`mod-<id>-<key>.md`) today because nothing writes them yet: the Host
API change that does decides, in that same change, whether a folder mod's id is rewritten there
(it is a rebuild key and in the vault's front-matter, so a rewrite must reach both) or held as a
limit here, and adds the column to `leftover` either way. The MCP switch's off value is
`adopt_mods::switch_mcp_off` (it forgets the vault in the device's own `mods-mcp.json`), and
`adopt_mods::joiner_accepts_only_its_own_clients` is true because a client verifies only where this
device holds its pairing (I-39). A change that needs developer mode asks `mods::devmode` (I-34),
never the old row.

### I-33 · A signed mod installs only the bytes its consent screen showed, and only on its user's answer — **Held**

A signed install from the Mods tab (a picked file, a catalogue download, an approved update) is two
commands, never one: `install_mod_file`, `install_from_catalogue` or `approve_update` verify the
package, run every check the install would (`Ledger::preview`: the verifier, the signed list, the
publisher pin, the API range) and return the consent screen *without installing*; then
`install_mod_consented` installs what the first staged. The staged bytes live in memory under a
single-use, ten-minute token bound to their sha256 (`tab::stage`), and the second command never
reads the path or the URL again, so a file swapped on disk, or a release replaced, between the
screen and "Install" can't install anything the user wasn't shown. It verifies once more with the
keys trusted *now*, so a key revoked while the screen waited is refused. The user's answers are
turned into a grant plan before anything is written (`tab::consent::plan`): one answer for every
permission asked at install, none for a permission the mod didn't declare, so a page can't write a
grant for something else; a yes writes a `mod_grants` row only for what is asked at install (a
first-use permission waits for its prompt), a no is always recorded. D3 and the sealed-engine rule
run at grant time, so a forbidden pair can't be recorded either. One update no answer allows: a mod
that has had `people.places`, `people.relations`, `places.read` or `health.read` keeps its storage from version to version, so a version that could pass on
what it holds is refused until the mod is uninstalled (`policy::may_pass_on_people`; a developer's test
folder, loaded again with another manifest, isn't held to it). A signed install
or repair is refused outright while this machine's record of the safety list is unusable (`tab::commands`'s
`View::for_install`): with the revoked keys unknown, a revoked key could still sign. The
auto-installed pilot's first-open "Turn on" (D17) sets `consented_at`, writes its grants and records
the disclaimer in one transaction.

**Why.** A consent screen is only worth anything if what is installed is what it described. And an
installer that trusts a page-supplied list of grants, or one that can install without the safety
list's revocations, turns "the user agreed" into whatever the page, or a leaked key, says.

**Co-signers.** Any new install path (the unsigned file install of slice 6, part 3, the folder test
loader) shows its own screen first and installs from staged bytes through the same token, never from
a path. Anything that writes `mod_grants` goes through `tab::consent` or `api::grants`, so D3 is
asked at the write. The unsigned path has its own screen and its own rules (D3 across all unsigned
mods); it doesn't borrow this one's.

### I-34 · An unsigned mod installs and runs only while developer mode is on for this device, and only Rust says whether it is — **Held**

Developer mode is "on for this device in this vault" (`mods::devmode`: the `mods_dev_devices`
settings record, a list of one-way `credential`s of the device ids named by
`data_dir/mods-device-id`: **no raw device id is stored in any database row**, because anyone who
can write the store, such as a hostile member of a shared vault, can read every row and would
otherwise copy an id from one record (the Mods disclaimer's) into this one; the disclaimer's list
holds a differently-separated value, `tab::device::credential`, and a record in the old raw form
reads as off), never a vault-wide switch, so a restore onto another machine, a joined shared vault or a copied database carries no
"on" with it, and switching it never reaches another machine using the same vault. Only Rust reads
or writes it, and **nothing but a record that lists the device switches it on, ever**: asking
(`devmode::is_on`) writes only toward off (below), so a vault with no record is off for every
device, and a record that is deleted (by a member of a shared vault, who holds the store key) leaves
everyone off. The
old webview-written `dev_mode` row is out of the page's allow-list and is **never read** (an earlier
build carried an old "on" over to the first device that asked, which made a deleted record plus a
written old row switch a victim's device on with no click: unsigned mods the victim had paused
resumed and the install gate opened; removed, so upgrading turns developer mode off once and each
person switches it on again in Settings > Developer). Rust writes the old row in one place only: the
restore reset (`devmode::all_devices_off`, which also writes an empty record) sets it `"false"` for
an older PM sharing the vault. A shared-vault join writes nothing (I-32). **The device remembers too.** A listed credential is a bearer value (a
one-way hash of the device id, no device-held secret), so the store's record alone could be replayed:
a store writer who had ever read this device's credential (it sits in the record while the device is
on; an old copy of the store keeps it) could write it back after the device was switched off or
reset. So the store's record is only half the answer. The other half is `data_dir/mods-dev-mode.json`
(versioned, each entry a vault's id AND a one-way tag of the folder that vault sat in on this
computer when it was switched on, written atomically, at most 16 KiB and 64 entries): developer mode
is on for this device in this vault **only if both say so**, the store's record lists the device's
credential AND the device's file lists the open vault's id at the open vault's folder
(`devmode::Here`, built from `data_dir`, the device id file and `AppState::active_vault_place`; the
ledger refuses a device named in another vault than its own, `Ledger::bound_to` early and
`LedgerStore::with_device_conn` (id AND folder, once the connection is held) on every ledger step
that reads or writes the answer, and the commands that read it check `Here::is_open_in` once they
hold the store's connection, so a vault that closed between naming the device and taking the store
answers off and clears nothing). The
folder tag is what stops a lookalike: the vault id is only what `vault-meta.json` says, whoever
wrote that vault chose it, and the credential is the same value in every store, so a hostile
vault that claims the id of one this device switched on in, and lists a credential its writer saw
there, would otherwise inherit the on; the folder is something only this computer decides, so
it is off. A vault moved to another folder reads as off until it is switched on again. A vault id
PM could not have made (`disk::check_vault_id`) names nobody: `Here::open` refuses it and the file
never takes it. Missing, unreadable,
corrupt, oversized or capped out is off, for every vault. Switching on writes the store's record then
the device's file, off writes the device's file then the store's record, so a crash between leaves it
off. **The store can only ever turn it off:** whenever a read finds the store's record does not list
this device (a record without it, or none), `is_on` clears the vault from the device's file (best
effort; a failed clear still answers off), so a restore or reset that removed the device can't be
undone later by writing an old credential back; the restore reset (`devmode::all_devices_off`,
which `reset_for_adopt` runs last, inside its transaction, with `data_dir` and the restored vault's
id) clears it directly and fails, refusing the restore, if it can't. A copied database, a restore, a
joined vault or another machine has no entry in the device's file, so it is off there. Held: a store
writer, whatever they have read or kept, can never switch this device on. Not held, and out of scope
as for every file kept in `data_dir`: someone who can write this computer's `data_dir` can write the
device's file (and the device id file) as they like. Upgrading from a build that kept the answer in
the store alone turns developer mode off once more (there is no device file yet); each person
switches it on again in Settings > Developer. The page's answer is the `dev_mode_state` command's; its `localStorage` copy is a
cache for first paint and never wins. The one function that switches it for this device
(`ledger::set_dev_mode_for_this_device`) writes the record and then reloads the registry; and the
**ledger's load itself** (`policy::dev_mode_state`, in `Ledger::load`) pauses an active unsigned row
with the reason `dev-mode` whenever the registry's copy of the switch (`ModRuntime::unsigned_allowed`,
false until the writer's open has looked it up, and again whenever the store closes) is off, and
resumes exactly the rows it paused when it is on (asking the cached safety list first). So there is
no path that reloads the registry (a startup, a resume, a recovery, a restore's open) and serves an
unsigned mod while developer mode is off. The unsigned install reads the record itself, before the
file is parsed, in the preview, and again inside the commit's transaction, so a switch-off while
the files were staging wins; it refuses a package that carries a signature, a manifest that isn't
third party, every `atlas.` id, a catalogue id, a file the blacklist names, and an id held by
anything but an earlier unsigned file install. A reinstall of the same id is a fresh install (a new
install id, grants and secrets reset, stored content kept, I-16).

**Why.** Unsigned mods are the only mods nobody has checked, so the switch that lets them in is the
switch that must not be carried in by a restore, written by a page, or left half applied: a
vault-wide boolean the webview could write would make "dev mode" mean whatever the last backup or
the page said.

### I-35 · A developer's test folder is a session of the store that loaded it: read in place, never copied, never kept — **Held**

A folder loaded through `load_test_mod` (developer mode on for this device, the unsigned install's
stark screen and typed id, D3 across the unsigned set) lives in two places only: a `mods` row
(`installed_from = 'folder'`, `package_sha256` NULL, `signed = 0`, tier `third` whatever its manifest
says) and a session in memory (`ModRuntime::folders`). The dispatcher reads the row on every call
and grants reference it, so the row exists for the session, but **the row alone never serves**: the
ledger's load serves a folder row only through its session. The session is forgotten whenever the
store closes (`ModRuntime::clear`), the mod is uninstalled or unloaded, or developer mode goes off,
and every writer's open deletes every folder row (and what cascades from it) before it reads any
(`ledger::folder::purge_rows`), so a crash's leftover is never served and is gone at the next open.
PM only reads the folder: nothing is copied into PM's mods folder, written to the folder or deleted
from it, only the package layout (`manifest.json`, `LICENCE.txt`, `NOTICE.txt`, `app/`) is opened,
and a link, device or FIFO anywhere in it refuses the folder (`folder::scan`). Served files are
hashed as scanned, so one edited since is refused until the reload reads it. A reload keeps the
grants only for the same mod from the same maker asking for nothing more than the user approved
(`policy::decide_reload`); anything else leaves the old one running. No package, signed or not,
installs over a folder's id (`policy::decide` on the NULL pin), a folder never replaces a mod any
other source installed, and the updater, the sweep, the recovery and the repair all skip a folder
row. An `atlas.` folder loads only where `cfg!(debug_assertions)`. **Only first party may hold
`map.tiles`, `people.places`, `people.relations`, `health.read`, `trips.share`, `trips.read`, `places.read`, `places.offer`, `map.share` or `map.layers`**, and a folder is never first party in its row, so the permission
policy alone makes one exception (`PolicyTier::of_row`): an `atlas.` folder is judged as first party
where `keys::dev_overrides_here()` holds (a debug build on another `PM_DATA_DIR`), the guard of the dev
test key, which could sign such a mod there anyway. A release build is compiled to answer no. The row,
the badge and the screens go on saying third party and unsigned, and what belongs to one signed mod
(the Pinboard's note names) still asks for the signature itself (`ModFacts::signed`).

**Why.** A test mod is code nobody has checked, loaded from a path the user typed. If its row
survived a restart, rode a backup to another machine, or could be told apart from a real install
only by the page, "developer mode" would stop being the thing that stands between that code and the
user's data.

**Co-signers.** The backup's strip (`.pmmod` list, snapshot and export) deletes `folder` rows from
its copy, with foreign keys on so what cascades from them goes too; a restore's commit goes through
the writer's open, which purges any that remain. A restore swaps the store under the registry
without closing it first (`open_session`, then the engage): every frame of the old store still ends,
because the engage reaches either `ModRuntime::clear` (not the writer: silent) or the writer's open
(`startup` forgets every session, deletes the new store's folder rows, and the load that follows
ends the frames of whatever it no longer serves). A new path that swaps the store engages the same
way, or forgets the sessions and calls `ledger::folder::purge_rows` itself. A new place that copies the `mods` table out of
the live database either strips them or says why it can't carry one.

### I-36 · The Pinboard's board is copied into its mod, never moved: nothing deletes `settings['pinboard']`, and the copy is read back before the install commits — **Held**

The Pinboard's move (`mods/pinboard_move.rs`, run by `autoinstall::finish` and `finish_manual` inside the
install's transaction) runs when `pinboard_move_pending` is there, and what it may do is fixed in
advance, because the board is a person's own words and the old row is the only pre-mod copy of it.
Nothing in PM deletes the `pinboard` row of `settings`, and the move never writes it;
the move binds its bytes **unchanged** (no parse and re-serialise on the normal path, so no field,
key order or number is rewritten; the one exception is a copy with lone surrogate escapes replaced,
flagged by `pinboard_move_repaired`, while the legacy bytes stay) as the mod's `board`, and reads the
row back in the same transaction, comparing bytes and SHA-256: a mismatch or any failure rolls the
install back with its marker, so the mod never exists without its board and the next pass tries
again. A board already in the mod is never overwritten: both stay, `pinboard_move_conflict` records
the legacy row's SHA-256, and "Use my old board" first copies the mod's board to `board-before-move`.
Until `pinboard_moved_sha` is written a project rename or delete keeps rewriting the legacy row's
bindings (`rekey_pinboard_project`, as before the mod existed); from then on that row is a frozen
snapshot, the mod's own `projectRefs` take over, and the Calendar reads the mod's `mod_overlay`
rows with no fallback to the legacy row (SYNC-SET.md, `settings`). A store with no legacy board (no row,
or a blank one) owes no move and never records one: there the mod's rows are the board from the start, for
the Calendar and for the notes an uninstall offers to keep (`pinboard_legacy::live_board`).

Core no longer has a Pinboard (v62 and the swap), so the mod is the only place the board is edited; the
row stays as a frozen snapshot. **Two writers set the pending key, and only these two:** migration v62 (two
`INSERT OR IGNORE`s: `mods_autoinstall_pinboard` for a store that used the Pinboard, and
`pinboard_move_pending` for a non-blank board), and the restore's re-arm
(`autoinstall::rearm_pinboard`, from `reset_for_adopt`, I-32). The re-arm fires only when ALL hold:
the move is recorded (`pinboard_moved_sha` is non-blank text), the legacy row is a board the move can
copy (`pinboard_move::plan` accepts it: not blank, UTF-8 JSON, within the size cap), the mod holds no
`board`, and a signed catalogue `atlas.pinboard` row is in the store. Then, in the restore's own
transaction, it inserts the pending key, deletes `pinboard_moved_sha`, `pinboard_move_conflict` and
`pinboard_move_repaired` (they describe boards this copy no longer has), and sets
`pinboard_move_restored`, which the strip reads after the copy lands. It deletes no board and
rewrites no mod row; a backup that carries the mod's board keeps it (it is newer than the snapshot).
The move's own copy is byte for byte; the mod's later saves are not (PM's mod storage writes object
keys in sorted order), so after the mod's first save its board equals the legacy row in value, not
in bytes. Any comparison made after a save is of value.

**Why.** A copy that a bug or a crash could turn into a move would be the one way PM loses someone's
planning for good. Copy, read back, keep the old row costs a few kilobytes and makes every failure
recoverable by doing nothing.

**Co-signers.** A new writer of `pinboard_move_pending` is a change to this invariant, and a test
(`the_pending_key_has_two_writers_and_this_file_never_writes_the_legacy_row`) counts them. Migration v62 and
the restore re-arm write it from the board's content and delete no board (any later cleanup of the old
row is its own change on Bobby Yu's word). A new reader of the Pinboard's data asks `pinboard_move_recorded` which copy is
live. A mod's `projectRefs` rewrite (`mods/refs.rs`) runs inside the rename, merge or delete's own transaction, holding the DB
mutex (I-14), on data a shared vault's member may have written: it never raises on what a member
stored (that is skipped and counted; a database failure still ends the rename, merge or delete, as
for any other statement in it), never takes the connection again, and puts no stored text in an
error or a log line.

### I-37 · A mod's act that needs the person's yes is performed by Rust from what Rust stored, never from what the page or the frame says — **Held**

A call in `CONFIRM_EACH_TIME` (deleting a milestone the mod did not make, opening a link for a
second-party or unsigned mod, creating a project the mod names that PM does not know) is answered `MOD-2003` with a token and a summary Rust built from PM's own data, never from
mod text (`mods/confirm.rs`). The page draws the question (`ModConfirmDialog`) and answers
`mod_confirm(token, accept)`; the action is the one stored with the token, so no argument a frame
or the page supplies can change what is done. A token is single use, tied to its session and to a
hash of the facts the question was built from, and good for `CONFIRM_TTL`; on a yes Rust re-runs the
dispatcher's checks under the DB guard and reads the target again, refusing if it changed. A session
holds one open question; three noes within two minutes, counted for that window's session, quiet
the mod for two minutes (a yes clears the count, and noes spread over a longer time never add up),
so a mod cannot lock the person out of the Mods tab.

A line of a mod's panel on Focus is not a mod's act: the person presses it on PM's own page, and no frame
can. It still goes by the same rule (`mods/focus.rs`). The page names the mod and the line, Rust reads the
address from its row and checks it and the `links` permission there and then, and for a mod that isn't
first party it asks first. The yes comes back with the address the question named, which is only compared:
if the row holds another one by then, the person is asked about that.

**Why.** A confirmation the requester can influence is no confirmation. The summary is the only
thing the person sees before saying yes, so it must come from the side that will act.

**Co-signers.** A new confirm-class call registers its action in `confirm.rs` and builds its summary
from PM's rows; a new page that draws a question never forwards arguments from a frame; a handler
never accepts a confirmation by any route but the token.

### I-38 · Every orderly end of a mod's frame asks it to save first, and the wait is Rust's and has a deadline — **Held**

Before PM takes a frame down for a reason that is not an emergency (leaving the tab, a pause, an
uninstall, an update, a vault switch, the app lock, a quit) it sends `lifecycle.suspend`, and goes on
when the frame answers `flushed` or when `SUSPEND_DEADLINE` passes, whichever is first (`mods/suspend.rs`).
PM waits only for a frame whose mod's manifest says `"answersSuspend": true`; any other frame is told
and taken down at once. The wait is in Rust so that every path gets the same one, and PM never waits
past the deadline, so a mute or hostile frame costs that long and a quit is never held. A suspend
never waits for the person: a question open for the frame is revoked when its wait ends (at once,
for a frame PM does not wait for). A frozen-page stop or a safety list removal is not a suspend and
gives the mod no more time.

**Why.** A mod that debounces its saves (the Pinboard keeps edits 500 ms) loses them if its frame is
destroyed on a tab switch, and nothing would say so. A mod with nothing to save (the Document Map)
must not cost every tab switch and quit the whole deadline, so the wait is opt-in.

**Co-signers.** A new path that takes frames down calls `suspend::suspend` (or `quit`) first, and a
`flushed` answer counts only for a session PM is waiting on. A new way of loading a mod into the
runtime passes the manifest's `answersSuspend` (`InstalledMod::from_ledger` takes it as a required
argument), and a mod whose code calls `flushed()` says `"answersSuspend": true` (`check-mods.mjs`
holds the two together for every mod in this repo).

### I-39 · The MCP server is off by default per device, an app changes something only with a tick for just that, and its clients are bound to the device that minted them — **Held**

PM can answer a connected app (an AI app on this computer, speaking MCP) over a local socket, and it
is the only standing way PM listens for another program (the loopback port of an account sign-in
exists only while a sign-in is open; `mods::mcp`, Mods spec 1.16). Four things hold together.
**It does only what was ticked**: `tools/list` is five read tools (`search`, `tasks`, `events`, `projects`,
`milestones`), the assistant's two (`ask_assistant`, `suggest`, below), PM's own report (`pm_report`, below) and
the four that change something (`add_task`, `change_task`, `add_milestone`, `change_milestone`, below), filtered by
the scopes the person ticked (`documents.text`, `tasks.read`, `calendar.read`, `projects.read`, `assistant.ask`,
`assistant.suggest`, `tasks.write`, `milestones.write`, `record.read`, `record.words`), and tests hold the list to
those names. **It is off until this device says on**: the switch and the pairings live in
`data_dir/mods-mcp.json` (keyed by vault id and the vault folder's one-way tag, as developer mode is,
I-34), never in the store, so a restore, a copied database or a joined shared vault carries no "on"
and no pairing with it; a file that is missing, unreadable, over a cap or not what PM writes is off
for every vault and verifies nobody, and nothing falls back to accepting. **A client belongs to the
device that minted it**: a `mcp_clients` row verifies only when this device's file holds its (id,
token hash) pair AND the row's scopes still hash to the pairing's `scopes_hash`, so another device's
row, or a shared-store writer's widened row, is never accepted here, and widening a scope means
pairing again. The token (`pmcp_<id>_<64 hex>`, shown once) is compared by its hash in constant time
and is never logged, put in an argument list, a child's environment, an error or a tool result.
**Every request re-proves it**: PM unlocked, the store the connection was made against (`store_epoch`,
read under the DB guard), the row and the pairing and the switch, the scope, the app's own allowance,
the argument caps, and the same three checks again before an answer is sent. Those checks are the
guarantee; the hooks that close connections early (lock, store close, vault switch, revoke, quit) are
tidying, and a test proves each refusal with the hooks off.

**An app can ask the assistant, and is told nothing it couldn't read itself** (Atlas, 30-12-2026: "only
kinds of data ticked for the app"; `mods/mcp/to_assistant.rs`, `assistant/for_app.rs`). The assistant sees all
of PM, but an app has the web and an AI provider of its own. So its question is not answered from the
assistant's look-up with something held back afterwards: the request is made from the rows the app's own
read tools give, over the same `Projection`, and `for_app.rs` names no table and no reader of the person's
data. Mail, contacts, guests, past chats, notes, the day's plan and what PM learned about the person have no
scope, so they are never in it, and the request says which kinds weren't ticked. A test asks with every
combination of ticks and reads what the model was sent. The question is another program's text: it goes in
the user message, starts no web search and no change, and no other model is shown it. An app's next question
may go on from its own last ones, for an hour, and only from answers made while it was allowed no more than now.
The person sees every question and answer in the Assistant page in Settings. It asks as `Role::Assistant`, one question at a time and
60 an hour for all apps together, and the assistant's own switch turns it off.

**An app's suggestion always waits** (`changes::left_by_app`, I-46): never made at once, whatever the
person chose for small things. It names a task or a milestone by an id, which takes the scope that reads
it. It takes the place of the same app's own on the same point and of nothing else's, at most 20 wait, and
a no stands.

**An app adds and changes tasks and milestones only with a tick for each, and never deletes** (Atlas, 30-12-2026:
"Use the assistant's changes and undo. Off by default for each app. No deletes, no calendar changes";
`mods/mcp/writes.rs`, `changes::record`). The tick is the person's yes, so the change is made at once, by the
functions PM's own screens call, all of a call or none of it. It is in "What it changed" under the app's
name, and undone there like any other. `tasks.write` and `milestones.write` bring no reading along, and no read
scope brings one of them: a tool that names a task, a project or a milestone also needs the scope that reads it, so
an app can't learn what is there by trying. No tool deletes, makes a project, or takes a calendar's event, and a
date a milestone has from the calendar can't be changed. An app makes ten changes a minute and 200 a day, counted
from the log.

**An app reads PM's own report only with a tick for it, and its words only with a second one** (Atlas, 31-12-2026;
`mods/mcp/report.rs`, I-50). Both start off, no other scope brings the report along, and `record.words` can't be
ticked without `record.read`. What an app gets is the text `own_record::report` makes for the person, of this
installation alone. An app without the second tick isn't told that there are words to ask for.

**Why.** An AI app holding a token can read what its scopes cover and send it to its own AI
provider, outside PM's zero-data-retention promise, so the only safe defaults are off, narrow, and
bound to the machine that was asked. The store is shared by every device in a vault and can be
written by any member, so nothing that decides who may read can live in it alone; and a restore must
never be able to turn a listener on.

**Co-signers.** A new tool names its scope in `tools::TOOLS`. One that reads goes through the same
cores as the mod calls over a `Projection` made from the client's scopes (a field the scopes do not
cover is absent from the answer). One that changes something is in `writes::TOOLS`, goes through
`changes::record`, and says in `writes::also_needs` what it lets an app find out. A new kind of data for the assistant's answer to an app needs a scope of
its own first; never give `for_app.rs` anything from `for_chat.rs`, `gather.rs` or the Focus box. Nothing listens but the 0700 folder's socket (no TCP, no loopback
port), and the folder, the socket's mode and the peer's user are checked at every start and accept.
Another table that holds anything a client may read is added to the strip and the reset
(I-32). A shipped scope id or tool name is never renamed (they are frozen by API 1.0). A
build offers the section only on an operating system whose live test passed
(`mcp::commands::OFFERED_OSES`, now Linux only; a debug build always offers it).

### I-40 · Contact writes to a linked account have one path per provider, and nothing on a model path reaches it — **Enforced**

**Per provider, one path each.** Google's is the next paragraph, Apple's the one after it, and what they
share follows: both are off until the user turns sending, or everything at once (I-22), on for the account, both send only what the
outbound pass finds marked, and one fence holds them.

PM changes the user's real Google Contacts (Contacts PR B: updates, creates, deletes and label
changes under their own sign-in) through one path. `contacts_io::Sender`, private to
`commands/contacts_google.rs` and sending through its `PeopleWire::send`, is the only code that sends
a change to Google Contacts (the one other request is the read-only GET of `people/me` at consent
time, before a token is saved), and hands back a status and a reason from a fixed table. A reply's
body leaves `send` in two cases only: a success (the contact data PM asked to read or wrote) and the
API-disabled 403, whose body only `contacts_accounts::api_disabled_error` reads, taking nothing but a
Google console link from it (a Google console host, URL characters only). Every other failure's body
is emptied there, so no body reaches an error string or a log. A dev build refuses
every change unless `PM_CONTACTS_WRITE_ALLOW` names one Google label, and then only contacts in it
(and groups it names) may change; that check is at the sender, so no caller can skip it. What is
sent is built by the pure `people_google::plan` from a fresh read of the contact (R1), a change
Google made meanwhile is a conflict and never overwritten (R2), and PM's copy of Google's contact is
written only from Google's reply (R3).

PM changes the user's real iCloud Contacts (updates, creates and deletes, and its lists while the
account keeps them in sync) by writing whole cards, so the path is narrower still. The DAV client has one function that changes
a contact, `dav::Client::write_to_icloud` (PUT and DELETE, no other verb; the two for events are
I-22's), and only
`contacts_sync/icloud_io.rs`, private to the sync, may name it; only `contacts_sync/outbound_icloud.rs`
takes that sender. Every write is conditional: a new card only where nothing is, a change or a delete
only of the version just read, and never `If-Match: *`. A card is changed on the text Apple has just
sent (`people_icloud::patch`), line by line: every line PM doesn't model goes back byte for byte, and
after each change the text is read back and must say what it said plus that change, or the change is
undone and the user is asked. No answer, or a server error, is never taken for "nothing happened": the
card is read before PM believes either. An iCloud list is a card that names its members, sent by
`contacts_sync/outbound_icloud/lists.rs` through the same sender and changed by the same rule
(`people_icloud::lists`): its name, and the lines of the people PM's user put on it or took off it.
Every other member stays, whether PM knows them or not. A dev build refuses every change unless
`PM_CONTACTS_WRITE_ALLOW` names a list of that Apple account, and then only that list, people in it and
new people who carry its label may change, checked at the sender. The app-specific password is I-42's.

**No contact is deleted on an old promise, at either provider.** A delete needs the user's tick, then a
fresh read whose version is the one PM last agreed with (or the one the user has since said to delete
anyway), and only then goes. Any other version sends nothing and asks (`people::deletes::judge`, the one
check both passes make), and a contact PM can no longer read as anybody is never deleted at all. iCloud deletes a contact whatever condition the request carries, so the read is
what protects it. The iCloud list of a label deleted in PM goes by the same rule
(`people::outbox::ListCheck`).

**Outlook contacts are only read.** The sign-in asks Microsoft for `Contacts.Read` and nothing that
changes a contact, `contacts_accounts::can_send` says no for the provider whatever a store's settings
hold, and what reads them (`people_microsoft/`, `contacts_sync/pass_microsoft.rs`,
`commands/contacts_microsoft.rs`) names no other HTTP method, no network library and no function of
`microsoft.rs` but `authorized_read`, and `authorized_read_picture` for a contact's photo (both only GET),
to reach Graph with: the fence's rule 11. The same files are as
off-limits to a model path, a mod and the MCP server as Google's and Apple's. Sending to Outlook, if it
is ever built, gets one path of its own here first.

The webview's wrappers (answers, the switch, what waits) only queue work in the store, are imported
only by `useContactsWrites.ts`, and nothing is sent until the outbound pass finds the account's sending
On. No module that calls a model, no mod's Rust and not the MCP server names any of it, sends an
authorised Google request, holds the People API URL or the `icloud.com` host, names the DAV client, the
Apple account code (`icloud_accounts`, `people_icloud`) or the Apple commands, the Outlook contacts
code (`people_microsoft`) or its commands, or names the address book
(`people::`, `commands::people`: E13); and no other module holds Google's URL beside anything that could
send more than a read. `scripts/check-contacts-write-fence.mjs`
(`just contacts-write-fence`) and an `eslint.config.js` import rule fail the build when any of that
slips, and the fence checks its own lists of commands and wrappers against contacts_google.rs,
ipc.ts and the ESLint rule. It also denies by default: only the modules on its
`MAY_NAME_ADDRESS_BOOK` list, each with a one-line reason, may name the address book at all, so a
module that builds a model's context without calling a gateway can't slip past the model-path rule.
(A model-path module may take five things from `people::`, each in one file. `projects.rs` has
`touch_people`, which the project rename uses to move the people linked to it: a timestamp, no
contact value; and `merge::apart::rename_project`, which writes the project's new name into the copies PM keeps
of merged people and answers nothing. `web_decide.rs` has `name_check::names_a_contact`, so that a web search PM chose by itself
is dropped when its words hold a contact's name: it answers yes or no, and can only stop a search.
`assistant/gather.rs` has the assistant's read, `assistant/for_chat.rs` a chat's, `assistant/letters.rs`
a mail's and `assistant/memories.rs` a memory's, next.)

**The assistant reads the address book in one place, and has no way to change it.** `for_assistant::who_matters`
(#1441) gives those who matter now: the guests of the next days' events and whoever their titles name,
birthdays within two weeks, people added or seen since the last look, and the people of the projects that
are going on, sixty at most. Each is a line with everything PM knows of them, phone numbers, addresses and
notes included; the others are only counted, and nobody in Trash is either. The fence's rule 10 keeps it to
that: `people/for_assistant.rs` holds no statement that writes and names nothing that reaches the network or
a model, `assistant/gather.rs` alone may name `who_matters` and nothing else of `people::`, and neither a mod's Rust nor
the MCP server may name the gatherer. It runs only while the assistant is on for this computer and its
contacts switch is too (`assistant::Switches`); a record of that switch that PM can't read counts as a no.
Another model path that wants people is a new decision, made here.

**A chat has one too, once it was allowed to see contacts** (#1442). `for_assistant::asked_about` gives those
the question names or describes, in the same file under the same rule, and `names_somebody` answers yes or no
so that PM knows to ask first. `assistant/for_chat.rs` alone may name them, and calls the first only with
contacts among what the chat may see (I-17). A question typed in Focus (#1446) is looked up through it too,
with contacts only while the assistant's contacts switch is on.

**A mail it writes for the person gets less** (#1498). `for_assistant::for_a_letter` gives those the mail goes to,
by what PM calls them, who they are to the person and where they work, and a phone number, address or other
detail of anybody only where the person's own words name them and ask for it. Never notes. `whom_to_write` finds
who "email Ann" means and gives names and addresses to the person, not to a model. `assistant/letters.rs` alone
may name the two, with the assistant's contacts switch on.

**What PM remembers points to a contact** (#1714, I-61). `for_assistant::about_whom` finds by name whom a line is about
and gives ids, and `people::named` what those are called, for the prompt the person answers and for Teach.
`assistant/memories.rs` alone may name the first and `assistant/changes.rs` the second, and neither may call a model.

**A mod has two reads of its own, and beside them only what the person ticks for it (further below).** `people.places` (#1269) is Atlas's own map
mods' alone, granted by the person, and gives for each person outside Trash: their id, what PM calls them,
the addresses that hold today, where they are now, those rows' own ids and labels, since when for the last,
and for each row its position, as PM worked it out, or the country whose list would give one (`needs`). A
row's parts and its pin are read for that and not told. No phone, email, note, birthday, photo or other
detail is in the answer; somebody PM calls by nothing but an email address or a phone number of theirs is
"No name" there (`people/for_mods.rs`). `mods/api/place_calls.rs` is the only file outside People that may name
that module; it writes nothing of a person, and it and `for_mods.rs` name nothing that can reach the
network. What keeps the addresses on this computer:
- a mod with the permission can hold no other permission that sends anything but which square of the map is
  looked at (an allow-list, `BESIDE_PEOPLE_PLACES`, held also for its later versions);
- an address is looked up in lists on this computer (`map_data/geo.rs`), never by asking anyone;
- its page and the mod are marked before the first person is read, and the map is then streamed to it no
  nearer than a town until it says it shows nobody (I-44); a name it gives an area is not taken meanwhile;
- nothing in PM keeps the answer, and a person in Trash or deleted is in none after that
  (`people.changed` tells the mod to ask again).

"Show on map" on a record goes the other way, and tells the mod no more than it can ask for: `map.showPlace`
(API 1.4) carries three keys of one row of `people.places` (`person`, `kind`, `id`), never a name, an address
or a position, and goes to the one frame of the tab that opens. PM's page holds one such press in memory,
the newest, until that frame can hear it, and drops it when the tab is left, the mod stops or may no longer
know where people are, PM locks or the vault closes (`src/lib/showPlace.ts`).
The second read is `people.relations` (#1406), for Atlas's own map of who knows whom, granted by the person: for
each person outside Trash who has a relation or is one, their id, what PM calls them (or "No name", as above), what
they are to the user, their labels, and their relations, each a word and either another person's id or a name that is
only typed; and how many people have none. No phone, email, address, note, birthday or photo is in it
(`people/relations_for_mods.rs`, which `mods/api/relation_calls.rs` alone may name). Its mod can hold nothing beside it but
`storage` and `ui.tab` (`BESIDE_PEOPLE_RELATIONS`), so not `people.places` either, and this too is held for its later
versions. It has no way out of this computer, no model reads what it is told, and `people.relationsChanged` says
nothing but that it should ask again.
The MCP server has no such tool, and the fence's rule 9 fails the build when another file names one of the reads.

**What the person ticks in PM's own list goes to a mod too, and the mod reads nothing for it** (`people.pick`, mod API
1.20; Atlas's own mods alone, for one that helps the person remember who somebody is before they meet). The mod asks for
the list, for an event or for none, and is told only that it opened. PM's window shows who is at the event, or whom a
search found, with what PM knows of them: work, who they are to the person and to others, nickname, how they met and when
they last did, the place they are at (its name, never the address), school, birthday and notes. Notes start unticked. Never a
phone number, an email or an address, and somebody PM knows by nothing else isn't listed (`people/for_remembering.rs`).
Only the press on the button hands on the name and the ticked things of each, to the one frame that asked, and they are
read again from the address book for it (`commands/mod_people.rs`, for the main window alone). The mod may keep them, so
what may stand beside the permission is an allow-list without `internet` or `links`, held for later versions too
(`BESIDE_PEOPLE_PICK`). `ai` is on it, because the same mod makes questions out of a document the person picks: the
contents of `people.picked` must not go into such a question, which a test of the mod holds
(`mods/atlas.remember/`), and a new mod with both needs the same. The fence's rule 12 keeps the read to those two files.

**Who a task is for stays in PM** (#1506). A task can have people on it: who it is for, or about. Tasks leave PM
through two doors, the mods' API (`tasks.read`) and a connected app's `tasks` tool (I-39), and neither carries a
person, or says that there is one, because a task now has one: whoever was allowed the tasks was not allowed the
contacts. So the links stand beside the task (`task_people`, by ids), `tasks::Task` has no field for them, and their
names are joined on only for the user's own screens and PM's assistant (`people/on_tasks.rs`, `commands/task_people.rs`). The fence
keeps the table, the module and its commands off every model path, mod and the MCP server, and a test at each door
asks for the tasks before and after people are put on them and wants the same answer
(`mods/api/task_tests.rs`, `mods/mcp/dispatch_tests.rs`). A linked device isn't told either.
PM's own assistant is, because the person decided that it may read every contact: a task's line names who it is for,
and a person's line the open tasks they are on, through `people/for_assistant.rs`. Both only where the tasks and the
contacts may be read, so a chat that was allowed one of the two gets what it got before, and another app's question to
the assistant, which never reads contacts, hears of nobody. A mod or an app that should know is a new decision, made
here.

**What adds up is for the person alone** (#148). A reminder on top of Focus puts facts together: a mail without an
answer, whom a task is for, who comes to a meeting. `people/for_reminders.rs` says who is who,
`commands/adds_up.rs` reads the facts and `adds_up.rs` has the rules, which are plain code and ask no model. The page
words each fact itself (`AddsUp.tsx`). Nothing of a reminder is kept but, once it was put away, a hash of what it
rested on (`focus_shown`). The fence keeps both modules and the command off every model path, mod and the MCP
server. What speaks up by itself one day may say a reminder in the same words and may not hand it to a model.

**Why.** Contacts are third parties' personal data. Each step that would let model output edit or
read someone's address book is small and plausible on its own: a chat helper that imports a wrapper
"to add a number", a briefing that calls a People command, a model path that builds a People URL and
sends it with the stored token. None would fail a test, and a sync bug that edits, duplicates or
deletes real Google contacts is not something a user can take back.

**Co-signers.** A new write is a command in `contacts_google.rs` with a wrapper in `ipc.ts`, added to
the fence's `WRITE_COMMANDS` and the ESLint rule (the fence fails until it is), and a new kind of
request goes through `contacts_io` and a plan in `people_google::plan`, or for Apple through
`icloud_io::Sender` and `people_icloud`. A PM write to a field a provider holds marks the person's links
for sending (`people::outbox`). The sync's own apply path never marks the link it applies: it marks only
the person's other links, so a change from one account goes on to the other. Anything on a model path, in a mod or on the MCP server that wants contacts is a
deliberate design of its own that changes this entry and the fence on purpose rather than routing
around them.

### I-41 · A request bills at most one attempt, and a reply goes only to a model in the person's list or one they click — **Held**

A cloud call that fails comes back as a typed failure (`error::ProviderFailure`: a class, which is
wording, and a `Billing`, which is the gate). `NeverLeft` (PM refused before anything was sent, or a
connect failure proves nothing was) and `Rejected` (an HTTP error RESPONSE, received before any body
byte, with one of the statuses the vendors document as unbilled: 400, 401, 402, 403, 404, 413, 422,
429, 503, 529) are the only two a second attempt may follow. Everything else is `MaybeBilled`: a
timeout after the send, a stream that began, an `error` event after a 200 (Anthropic's
`overloaded_error` and Gemini's "high demand" included), a cut stream, a refusal by the model, and any
failure PM cannot classify. So the most one request can bill is one attempt, however many ways out
there are. `Billing::Rejected` is stamped in exactly the places that see a response status before the
body is read (`cloud_openai::{stream, complete}`, `anthropic_direct::send_with_one_retry`);
`NeverLeft` is read from a wire mark that is fresh for the attempt (`llm_gateway::attempt`) and still
counts on a mod's outer mark, so a nested attempt never hides a send from a mod's booking refund.

A recording of speech is a request like any other: it is sent again only after `NeverLeft` or `Rejected`, twice
at most, and always to the company and the model it was for (`speech/cloud.rs`, `may_ask_again`).

A row that is not in the person's list for the role is never used. The list is theirs: nothing adds a
row to it but their own edit (the editor, "Use … from now on", or the first-run setup, whose every
step is one of those same list commands: the provider whose key was just saved, the Local AI cards' choice of where this computer
sits (which can put a cloud row back first on a list that was only this computer), and the unticked-by-default backup box; the setup has no setter of its own for a role's provider,
models or auto-switch), a person who never edits a list gets the plan their old settings always gave, and a
request is sent only to a row of the list or to the one model a click on the "not working" card names.
The walk down a list (`ladder::walk`, run by `llm_gateway`) moves to the next row only after a failure
whose `Billing` is `NeverLeft` or `Rejected` (a class that walks still stops on `MaybeBilled`, and a
refusal by the model or a reply that stopped partway never walks), never after an answer token has
reached the screen, and never from a row PM could not build (no key, not turned on, paused where the
person is, too long for the model's window, remembered as down), which is passed over and said, not
sent to. So a list of any length bills at most the one attempt that was sent.

Tidying up what the person dictated, which is off until they turn it on, is one request too: to the first model of
their Background list that can answer, with no walk and no second attempt (`FirstAsked::ask`; `tidied` in
`commands/voice.rs`). It holds the words they spoke into that box and nothing else of PM's, and it is made only once
the page has said that its sign names who reads them (`Dictation::tidy`): no answer within two seconds, a box the
person has left for another place in PM or a word they typed since, and nothing is sent. The answer is untrusted: PM takes it only when it
still says what they did (`speech::tidy::kept`), and what they said stays one press away.

Where the person lets PM decide when to search the web, a chat message makes one request of its own
before the reply (`web_decide`, through `llm_gateway::ask_once`): one attempt, to the row the reply
would ask first, with no walk, no fallback after a failure and nothing remembered about how it went.
It is shown only what the person typed in the chat and what PM last searched for by itself there
(words chosen from the same), and its answer can cause one search at most, never one whose words hold
the name of somebody in the person's contacts (I-40).

A daily limit is a brake, not a switch of meter (the limits are per provider, with no total across
them): a request whose row is paused by its limit never moves to another company's paid row by
itself. It stops with the "not working" card, whose offers include the next row of the list, and the
only row it continues to on its own is this computer, which costs nothing. Once a limit has paused a
row in a request, no paid row after it is tried either. A Local row never turns Local AI being off
into a cloud bill: with the switch off the rows above it are tried as usual, the walk stops AT it
(a list that starts with it stops the role at once), and the rows after it are never tried. The
switch never edits a list either (the row stays where the person put it, so a list that has this
computer in it behaves the same whether or not it was ever edited), and "Use … from now on" on the
card re-sends to that one row like every other offer, never as an ordinary walk that could ask the
row that just refused or failed a second time.

The assistant has a list like Chat's and Background's, and uses Background's until the person gives it
one (`route::serving_role`), so an update never sends what it reads to another company. What it reads is
everything in PM, so nothing but its own list may send that to the cloud: the On battery rules never move
it, the yes to using the cloud when a chat interrupts is not about it (`llm_gateway::local_leg`), and a
stored list PM can't read counts as this computer only (`route::stored_entries`). With no cloud row and
no local model that answers, it fails and says so. A new call that hands a model what the assistant
gathered asks as `Role::Assistant`.

The "not working" card (`offers.rs`) offers other models, the person's own list rows after the failed
one first and then each other company's default, each only after it passes the same entry gate the
list writer uses (`gate_entry`: opted in, a readable key, not paused where the person is, which
refuses a free Gemini key in the UK, the EEA and Switzerland), and never one the person's daily limit
has paused or PM remembers as not working; the re-send a click makes
(`llm_gateway::plan_for_entry`) passes that gate again, takes only a catalogue row of that provider
(Mythos is not one), builds a one-entry plan with no walk and no fallback, and cannot be named from
`mods/`. A card never offers an entry already tried for the same turn (`NotWorking.tried`, handed back
with each click). "Use … from now on" is one list edit (`promote_entry`) after the same gate.

**Why.** Walking down a list of providers is only safe if the cost of the whole walk is the cost of
one attempt, and sending a person's words to another company is only theirs to decide: the list is
how they decide it ahead of time, and the card is how they decide it in the moment. A failure PM
cannot prove unbilled must therefore stop, not try the next thing.

**Co-signers.** A new adapter maps its failures to a class AND leaves billing at the default
(`Error::provider`), lowering it only at a site that has just seen a response status. A new walk
asks `Billing`, never the class, and a daily limit never walks to another company's paid row. A new
way to add a row to a list goes through `route::edit` (one writer, which refuses a row the entry
gate refuses and clears what PM remembers as not working), never around it.

### I-42 · The Apple app-specific password lives in the keychain, in Rust, and goes only to iCloud — **Enforced**

Apple has no sign-in a desktop app can use, so an Apple account is the Apple Account email and an
app-specific password the user makes at account.apple.com. That password lives only in the keychain
under `icloud_app_password::<apple id>` (one item per Apple ID, `{"v":1,"app_password":"…"}`, shared by
every iCloud service of the account), is held in Rust as a `Secret` (never `Debug`-printed), goes only
to `https://*.icloud.com:443` through the DAV client's hop rule and to `imap.mail.me.com:993` and
`smtp.mail.me.com:587`, always over TLS, through Mail's two clients (I-47), and never reaches the webview after the
link call, a log or an error. It crosses into Rust once, as the argument (`app_secret`) of the link and
reconnect commands, and no command returns it. The rule that decides where it may go is
`dav::href::credentials_allowed`, checked on every request and every redirect hop: a host outside it is
refused, not followed without credentials. HTTP Basic is built in one place, the real transport in
`dav/client.rs`; a source test in that file fails if any other Rust file names it. The mail sign-in is
written in two places, `mail/imap/mod.rs` to read (which also signs in to a server a person names, with that
server's own password, I-49) and `mail/smtp.rs` to send (the same), which also make mail's only
connections, and a source test fails if anything else in `mail/` does. A reply's body
never reaches an error or a log: the DAV client's errors are fixed words, and an `Answer` keeps a body
only for a 2xx, a 207 or a 404 and has no `Debug`. Linking asks Apple first, with no lock held, and
saves nothing unless Apple accepts the password. Unlinking deletes PM's copy (the keychain item first,
under the key's refresh lock, then the rows) only when no other iCloud service of the Apple ID still
uses it, and says to delete the password at Apple too: Apple has no revoke call. A restored or joined
vault has the rows and no password, and shows Reconnect. `commands/icloud.rs`'s tier test, the host-rule
tests in `dav/` and `mail/imap/`, the keychain-key and wipe tests and the contacts write fence (I-40) keep this true.

**Why.** An app-specific password cannot be narrowed: it opens the account's iCloud Calendar and
Contacts and, per Apple, can also open iCloud Mail. A leak of it is a leak of that. Each way it could
leak is small and plausible on its own: a redirect to another host that gets the same header, a reply
body quoted in an error "to help", a command that echoes its argument back, a second client built
"just for this one call".

**Co-signers.** A new iCloud service (Calendar, Mail) shares the one password and its refcount through
`icloud_accounts::others_use_password` and the same `token_key_for` arm, and its network goes through
`dav::Client`, never a client of its own. Mail is the one exception, made on purpose for #1450: iCloud Mail
speaks IMAP and SMTP and nothing else. A new command that signs in or out is main-window and vault
owner, in the tier table. Anything that wants the password for another purpose is a deliberate design
of its own that changes this entry on purpose.

### I-44 · The map asks nobody anything until the person says so, and where they looked stays on the computer — **Enforced**

`map_data/source.rs` is the only file that knows the map's site (`tiles.openfreemap.org`) and that of the
lists of places (`download.geonames.org`), and the only way out to either. It asks for nothing, the map
site's description of itself included, until the person has said so in PM's own window ("Map data"), in
one of three ways that don't stand in for each other:

- **Streaming**, a switch that is off until they turn it on, for the squares they look at. Turning it off
  ends what is on its way (`MapData::fetch`). It is this computer's (`data_dir/map.json`), never the
  store's, so a backup, a restored vault or a shared one can't arrive with it on; a file PM can't read is
  the switch being off.
- **Download**, a press for one area they see named and sized (`map_data/download.rs`). It turns no
  streaming on. One press is one part, within the site's terms for one download: at most 3,000 requests
  (the site's description is one) and 50 MB (what failed tries brought included), over 4 connections. The
  next part is another press: nothing goes on by itself, not after a
  failure and not at the next start. A part asks for no square that is already here.
- **The world's postcodes and towns** (`map_data/lists.rs`), a press on Download beside them. They are five
  files, and one press gets the ones that aren't here: the towns, the postcodes of every country, and those
  of the three countries of which that file has only the first half of each code. There is no choosing a
  country, so GeoNames hears that somebody wants the world's lists and nothing of where they know people. It
  never hears an address either: those are looked up in the lists here (`geo.rs`). An
  address has a position only where they point to one place, or to a town far larger than any other of its
  name, since a wrong one is worse than none. What they don't have they can't rule out: villages are only
  among the postcodes, so until those are here a town may be taken for the only one of its name,
  and now and then a village is still taken for a namesake in the same region.
  **The town of a photo is looked up there too** (`geo.rs::towns_at`, #1707), and nobody online is asked for
  the name of a position. The photo's text then says the town and no longer the numbers, which stay in the
  file's header and the photo's row; a photo at sea says neither. Without the list the text has the numbers,
  as it always had.
  **So is a place of the person's own**, from the address, postcode or town they type for it, or from a position they
  paste (I-60).

Lists come one after another, and so do areas (`map_data/line.rs`). What waits is only what was pressed for:
a press on Download puts one area in the line, and the one beside the postcodes their files. A
waiting area can be taken back, and one that fails doesn't hold the next up. The line is in memory alone, so
closing PM drops it. An area that waits in it is one part like any other, so the next part of a large one is
never begun by itself.

**While a mod shows people, streaming goes no nearer than a town** (zoom 10), because the street that is
looked at would say where somebody lives. Asking for `people.places` marks the page's session, and the mod
in the vault's store (`mods/api/people_mark.rs`), before anybody is read; where the second can't be written,
nobody is. From then on a nearer square is `held` for it, one that is on its way or in a queue included
(`mods/api/map_calls.rs`), and so it is from the start for a page of that mod opened again, which goes back
to where it was before it has asked for anyone. The page ends that by saying it shows nobody any more
(`people.done`); one that never says so stays at town level. The mark goes with the mod, and with the
permission when the person takes it away.

**Where the person was is held to the same**, since it shows where they live. A mod of Atlas's that may
(`map.share`, which Travel has) leaves it with PM as a layer, and one that may read layers (`map.layers`, which
World Map has) is marked by that before one is read, with the one mark: it goes when the page says that it shows
neither, and with a permission only when the mod doesn't have the other. A layer is in the vault's store alone,
never in a backup, a log or what the assistant reads (`mods/api/layer_calls.rs`), and goes with the mod that left
it or when the person takes `map.share` from it. `map.share` can't stand beside `people.places`: what a mod knows
of other people's homes would go to another mod by it. **The person's own places** (`places.read`, I-60) mark the page and
the mod in the same way, with the same mark.

 The person can lift the rule itself, by a switch in the same
window; a computer where nobody did, or whose `map.json` can't be read, keeps to towns. What is already
here, an area or a kept square, is drawn at any zoom.

A mod gives three whole numbers and gets a square back, or a word for why not. It can't name a site, a
path or a header. It can ask for the window, on an area or a country, which fills in the form there or
begins the window at the postcodes, and starts nothing.
PM takes no address from the site's description but one under its own path, follows no redirect, and dials
no address that isn't on the public internet.

**Which square was asked for is where somebody looked**, a friend's street as easily as a country, and an
area's edges and name say the same. So none of them is in a log line, an error or a panic, `Square`,
`Bounds` and what holds an area have no `Debug`, and the kept squares are encrypted with a key in the store
(`map_cache_key`, never in a backup). An area is a plain `.mbtiles` file, which other programs can open. In
a folder the person chose, whoever can open that folder can read it, and the window says so beside the
choice. It is one folder for every area downloaded from then on, remembered in `map.json`, and PM's own until
the person chooses another. The folder is the system's own window's answer, kept in Rust: PM's page only shows
it, and a mod never learns it. A mod does learn which areas there are and what they are called, and its permission's words
say so.

**What PM deletes.** "Remove PM data" and uninstalling the last mod that draws the map take the kept
squares, the areas and the lists away, stopping a download first; clearing takes the kept squares only. In PM's own
folder an area's file goes by its name. In a folder of the person's, only a file by that name that also
says inside that it is that area (`mbtiles::is_ours`): anything else there is theirs and stays, and so does
one PM can't read at that moment. What had to stay is named, with where it is and that it isn't encrypted,
and never said to be gone: a file that isn't in a chosen folder can be on a drive that was pulled out, and so
can the beginning of a copy (`Area::place`). Deleting one area does what the question said or nothing: what
the person was shown goes with their answer, and when PM finds something else it says so
(`Shelf::delete`). Keeping an area in PM's own folder after all works the same way, since PM forgets the
chosen folder then (`MapData::keep_here`). A list of areas that can't be read is put aside, not written
over. For as long as it is there, at a later start too, no file is taken for one that nobody has, and the
window says that files of areas may be left in folders the person chose (`Shelf::list_unread`). Only
"Remove PM data" and the uninstall delete it, and they say the same as they do.

A folder the person chose is never waited for with the map's lock held, and nobody waits for one for ever
(`looks.rs`): what is only shown waits two seconds, and what is to be done or drawn there twenty.
Turning streaming off and stopping a download wait for none. A folder inside the vault, PM's own data or a folder PM reads documents from is refused
(`map_data/folders.rs`).

**Why.** A map tells the site it comes from what is looked at. That is the person's to agree to, in
words that say who hears it, and not something a mod, a restore or a helpful default may agree to for
them. And a private address book beside a map is a good reason to keep the list of what was looked at
from lying about in a log.

**Co-signers.** Whatever PM fetches or keeps of the map next goes out through `source.rs`, or through a
door of its own that is held to the same: nothing before the person asked for it. Tests that count at the
network edge (`map_data/tests.rs`, `map_data/download_tests.rs`, `map_data/lists_tests.rs`,
`mods/api/map_tests.rs`, `mods/api/place_tests.rs`, `mods/api/layer_tests.rs`), one that reads every source for anything that starts
a part or fetches a list (`commands/map_data.rs`), one that reads the map's for anything that prints, and
one in `backup/pack.rs` keep this true. A new call that shows a mod where people are marks its session and
the mod first, as `people.places` and `map.layers` do.

### I-45 · In a backup folder PM touches only its own vault's backups — **Enforced**

Somebody can have PM save its backups in an ordinary folder, on a USB drive for example. That folder is theirs
and holds whatever else they keep there. `backup/folder.rs` is the only file that writes or deletes anything
in it:

- An archive is copied beside its place as `<name>.part`, flushed, measured and only then given its name, and
  that never replaces anything. A stop, an error or a full disk takes the `.part` away. One that a crash left
  goes before the next is written, or when the folder is given up for another or for none, if it has this
  vault's own exact name and no other PM is writing it.
- PM knows the folder by more than its path, which can be there without the drive or with another drive in it.
  When it is chosen PM leaves `.pm-backup-folder` there: a sentence that says what the file is, and a random id,
  which is kept beside the path. A folder without that file, or with another id, isn't the one that was chosen:
  that is asked before anything is written, deleted or listed there. The file is never followed when it is a
  link, no more than 4 KB of it are read, one that is there already is taken over, and what PM can't read is not
  replaced (only an empty one is). PM never deletes it, also not when the folder is given up for another or for
  none: another computer or vault may go by it, even one that hasn't saved there yet, and PM can't know. The
  person may delete it once no PM backs up there.
- An older backup is deleted, for good, only after the new one is in its place, and only if it is a plain file
  whose whole name is one PM gives an archive of this vault, with a real moment that isn't still to come, and
  it begins as an archive does. PM neither counts nor touches anything else, and the page's count is this one
  (`folder::own_among`). Stop ends the deleting as well.
- PM never makes the folder: one that isn't there can be where a drive appears.
- Nobody waits for it for ever, and nobody waits with the database lock held: a look goes through `looks.rs`,
  and longer work is watched (`folder::attended`).

Which folder it is belongs to this computer (`data_dir/backup-folder.json`), not to the vault: no backup holds
it, and the page never gives PM a path, only a name from the folder's own list. When a backup last reached it,
and what is said of one that didn't, stand there too and never in the store, and are written only while the
folder is still the one they are about (`folder_choice::update`). No log has its path
(`folder::Failed::for_the_log`). "Remove PM data" forgets it, names it and leaves the backups in it.

**Why.** A cloud has a trash and a folder has none, so a mistake here can't be undone. And a path in a restored
or shared vault could mean somebody else's folder on another computer.

**Co-signers.** `backup/folder_tests.rs`, `backup/folder_choice.rs`, `commands/backup_folder.rs`. Whatever else
PM comes to write in a folder of the person's keeps to the same: whole or not at all, and never over anything.

### I-46 · The assistant changes something only through `assistant/changes.rs`, and only the person's own words can skip the question — **Held**

What a model answers is never a write. It is a list of `Change`s, by the ids of PM's own rows, handed to
`changes::propose`, which keeps them as rows that wait. `changes::decide`, on the person's yes, makes a change with the functions
their own edit calls (`tasks`, `milestones::ops`, `flags`), in one transaction with its row in the log.

- **Nothing is guessed.** A change that names something that isn't there, that PM wouldn't let the person make,
  or that would change nothing is dropped. PM makes no project from a name the assistant wrote.
- **What is shown is what happens.** The preview is the change itself, made in a transaction that is thrown away.
- **Nothing is overwritten unseen.** If the thing isn't as it was when the change was suggested, or since it was made
  for an undo, PM says what is different and does nothing until the person goes ahead. An undo puts back only the
  columns the change moved.
- **Everything asks, but for one thing.** A lone change of one task, added, edited, moved or ticked, may be made
  at once, with Undo in sight, when the person chose that on this computer (`Small::AtOnce`), it comes from a
  line they typed in the Focus box, and every word it writes is in that line. The caller says where a batch comes from,
  never the model, and the words are checked in Rust. Deleting, several at once, milestones, reminders, and anything
  from the report, a chat, a document, a mail, the web or another app (`changes::left_by_app`, I-39) always ask
  (Atlas, 29-12-2026). So does "Make it a task" on the line of the day, whose words are a document's
  (`commands/focus_line.rs`).
- **A connected app with the tick for it makes its own changes** (`changes::record`, I-39). That is another
  program the person let change tasks or milestones, not the assistant: nothing the assistant's model writes gets there.
- **A line in the Focus box is an order; what it may mean is data.** `assistant/orders.rs` sends the model the line and the
  tasks, milestones and projects it could be about, each with an id. A change is only ever about one of those ids.
  Where the line fits another task as well as the one the model took, the person picks. A line that goes on from an
  earlier one ("make it Friday", "add that as a task") always asks: its words may be an answer's (#1446).
- **A no is a no.** The same change of the same thing isn't suggested again, with another date either, until the
  thing itself is different. A plan's suggestions replace what still waited from the plan before, and a plan never
  suggests deleting (`assistant/drafts.rs`).
- **The log is kept for good.** Undoing marks a row and never deletes it. The log and the undo work with the
  assistant off; suggesting and saying yes don't, but for a line in the Focus box that says what PM should remember
  or that a reminder is done, and for anything PM may remember (`changes::without_the_assistant`): PM did both
  before it had an assistant.
- **Filing a new entry of a watched document is not a change of this kind.** `assistant/entry_filing.rs` notes beside
  PM's own copy of the entry which project it belongs to, and nothing else: no task, no document, no project is
  touched or made. The model answers with numbers from the list PM sent, so whatever an entry says (I-17), the
  worst it can do is stand on the wrong project's page. It still waits to be reviewed, unless the person lets
  that watch file by itself. What would do more with an entry, such as a task made of it, goes through `changes.rs` and asks.
- **A mod's thing is changed by the mod, after the same yes** (`mods/things.rs`). A mod that declares `assistant.things`
  lists what it holds, and a change is another day or a pause for one of those, by PM's own number of it. It is never
  small, and no app can ask for it. PM writes nothing into a mod's data: the yes leaves an order beside the thing, the mod
  makes it when it next runs and lists again, and only that list counts as done. Until then the log says that it
  waits, and an undo takes the order back. Where the mod lists another day than the one PM knew, or the thing is gone,
  the order is dropped and the log says why.
- **It reaches nothing outside PM.** A line about the calendar goes to the Calendar tab (I-22), which makes the change
  and has it written down in this log afterwards (`note_event`). No change made here touches a calendar, a contact, a mail or a project's own
  status. One that is added later keeps the rule of its own surface as well (I-16, I-22, I-40).

**Why.** Whatever a document, a mail or a web page says can come out of the model again as a change (I-17). The
yes is what stands between those words and the person's data, so the one way round it takes nobody's words but
their own.

**Co-signers.** `assistant/changes_tests.rs`, `assistant/orders_tests.rs`, `commands/assistant_changes.rs`,
`commands/assistant_orders.rs`, `mods/things_tests.rs`. A new kind of change needs its undo,
a case in every one of those tests, and an answer to whether it is small; the answer is no unless Atlas said so.

### I-47 · PM changes a mailbox only on the person's press or by a rule they made, sends mail only on their press, and nobody but the person gets to read it, nor the assistant or a chat without a yes for that account — **Enforced**

A mailbox a person links (iCloud Mail, Gmail, Outlook, or one on a server they name, I-49; #1450) is read into PM's own encrypted copy, and:

- **Looking for mail changes nothing.** Everything PM can say to Apple's mail server, or to one a person named, is a `Command` in `mail/imap/mod.rs`. A
  sync opens a folder with `EXAMINE`, which the server itself keeps read-only, and reads a mail with
  `BODY.PEEK`, which leaves it unread. The made-up server the sync's tests talk to panics on anything that isn't
  reading.
- **A mail the person read is read in their mailbox too** (Atlas, 2027-01-01; until then the mailbox heard of it
  only once the mail was filed). Opening a mail in the Mail tab marks it read, and "Mark read" and "Mark unread"
  do what they say: three presses of theirs, in `commands/mail.rs`. PM's own copy has it at once
  (`mail_messages.opened_at`), and is the list of what is left to tell, so nothing is lost when the line is dead
  or PM is closed. `mail/read_marks.rs` has it told, by `filing::tell_marks` and with no other word than read or
  unread. But for a rule (below), nothing marks a mail by itself: no sync, model, mod or connected app. And a mail that PM reads by itself, for its copy, an
  answer or the bookings, stays unread. `filed::can_mark` says in one place which mailboxes are told: iCloud and a
  server the person named, and a Gmail or Outlook account only once they turned filing on. What can't be told
  stays in PM, and PM says so.
- **Reading Gmail only puts questions.** `mail/gmail/` talks to one host, `gmail.googleapis.com`. A sync's one way
  out is a `GET` (`google::authorized_get_text`). It signs in under a key of its own
  (`google_oauth_token_mail::<address>`), with leave to read messages and the names of labels and nothing that
  writes. Only when the person turns filing on for an account is Google asked for two more: to change the labels
  of mail and to make labels. Neither can delete or send. When they turn sending on, it is asked for
  `gmail.send`, which sends and does nothing else, and for a rule that runs in Gmail for
  `gmail.settings.filters`, which lists, makes and deletes filters. A test reads the folder and fails on any
  verb that isn't a read outside `change.rs`, `send.rs` and `filters.rs`, and another names every permission.
- **To Outlook too.** `mail/outlook/mod.rs` asks Microsoft Graph, `graph.microsoft.com`, and its one way out is a
  `GET` (`microsoft::authorized_read`, which refuses any other host, also for the addresses Graph hands back for
  the next page). It signs in under a key of its own (`microsoft_oauth_token_mail::<address>`) with leave for
  `Mail.Read`, which writes nothing, for `Mail.ReadWrite` in its place once the person turned filing on, for
  `Mail.Send` once they turned sending on, and for `MailboxSettings.ReadWrite` once they had a rule run in
  Outlook. A test reads the folder and fails on any other verb or permission outside `change.rs`, `send.rs` and
  `rules.rs`.
- **Filing in Outlook has four words** (`microsoft::FilingStep`, #1709): ask which folder a mail lies in, move it,
  mark it read or unread, and make a folder. Microsoft has no permission for moving alone: `Mail.ReadWrite` would
  also let PM change what a mail says or delete it, so the limit is PM's own. `microsoft::authorized_filing` takes
  these four and builds the addresses itself, `mail/outlook/change.rs` alone calls it, and it refuses the hidden
  folder behind the bin, from where a mail is soon gone for good. PM asks where a mail lies before it moves it: one
  the person has put somewhere else meanwhile stays there.
- **Only the person's press, or a rule they made, files a mail.** Three commands sort a mailbox: move a mail to a folder of the same
  account, mark it read or unread, and make a folder.
  `mail/filing.rs` alone says them. `commands/mail_filing.rs` calls it for a press, `mail/rules.rs` for a rule,
  `mail/tidy.rs` for a pile the person said yes to and `mail/read_marks.rs` for what they read, and no model, mod or connected app can. PM names the folder it expects and moves nothing to it by itself. `filed::can_file` says in one
  place which accounts can be filed in: a Gmail or Outlook account only once the person turned that on, and one on
  a server the person named only where that server says it can move a mail in one step (`MOVE`, asked with every
  pass). On such a server a new folder goes where the others are, and is put on the list other mail programs show
  (`ShowFolder`).
- **A rule is the person's own, and does little** (`mail/rules.rs`, `mail/store/rules.rs`). It is kept only by
  their press (`commands/mail_rules.rs`), after PM showed which of their mails it would have caught. It can move a
  mail that came to the inbox to a folder of its account, mark it read and put a tag of PM's own on it, where
  `filed::can_file` allows as much. It can't delete, forward, answer or send. It is for mail that came after it
  was made, and acts once on each, so what the person puts back stays. A model may turn what they typed into a
  rule's words, once (`commands/mail_rule_words.rs`): it sees that line and no mail, folder or address, and a test
  keeps the mail out of that file. After that words are compared, and what a mail says can at most make it fit
  or not. Rules are in no backup or export, so two copies of a vault don't both carry them out.
- **A rule at the provider is one PM made, or it is only read** (`mail/provider_rules.rs`). Where the person says
  so, a rule runs in Gmail or Outlook itself. They allow that per account, when they first want it.
  `mail/gmail/filters.rs` and `mail/outlook/rules.rs` can list the provider's rules, make one, and delete one by
  the id that PM kept when it made it. Each has one function that writes a rule, with words for moving, marking
  read and archiving and none for deleting or forwarding. PM edits no rule there: a changed one is made anew, and
  the old one goes only once the new one is there and kept. The rules a person made at their provider are shown
  in words and can't be changed from PM. Microsoft has no permission for rules alone, so
  `microsoft::authorized_rules` has their address and no other, and a test keeps it so.
- **Tidying up moves a pile only after a yes to that pile** (`mail/piles.rs`, `mail/store/tidy.rs`,
  `mail/tidy.rs`, `commands/mail_tidy.rs`). PM groups the inbox by who sent it, on this computer and with no
  model, and leaves out what is new, starred, waits on the person or is on its way already. The yes names the
  mails, one by one, and the folder: mail that comes later joins no pile. PM then only moves them, in parts and
  slowly. A mail is noted as moved before the next part goes, so a restart carries on and moves none twice; a
  mail that has left the inbox meanwhile stays where it is. The person can stop it, and for a week put the whole
  pile back. None of this is in a backup or export, so an old copy of PM can't go on with a move.
- **In Gmail a move changes labels.** `mail/gmail/change.rs` holds the only three changes PM can ask for: the
  labels of one mail, of several, and a new label. A move puts one label on and takes one off, the inbox's or
  that of the label the person has open, in one step; the mail stays in All mail. To archive is only to take
  the inbox's off, and back to the inbox is a move like any other. PM never puts a mail among the spam, nor takes
  it out, and never renames or deletes a label. If Google refuses a change, filing is off until
  the person turns it on again.
- **A mail goes out only when the person presses Send on exactly what goes.** Each one is shown first: the
  account it leaves from, everybody who gets it one by one, blind copies too, every file and every word, with a mark on
  whoever wasn't on the mail it answers. What was shown has a seal (`outbox::Look`), and `outbox::claim`
  refuses a mail that isn't the one with that seal. No setting skips this. `commands/mail_send.rs` alone calls
  `mail/send.rs`, which alone hands a mail over; no sync, schedule, model, mod or connected app does either.
- **Sending is turned on for each account** by the person: when they first want to send, or when they choose
  to turn everything on (I-22). Linking the mail alone never does.
  They can take it back in Settings. A provider that refuses turns it off.
- **No mail goes twice, and none goes later.** One step takes a draft to send it, and only one press can win.
  If it surely didn't go it is a draft again and says why. If nobody can know, since the line went dead or PM
  was closed on the way, PM says so and the person looks in Sent; PM never tries again by itself. Drafts
  (`mail_drafts`, `mail/outbox.rs` alone) are in no backup, export or shared vault, so an old copy of PM can't
  send one again either.
- **A stranger's mail can't write the answer.** What they wrote stands under it as a quote. An answer goes to
  the people its headers name, as everywhere, and PM says so where that isn't the address it came from. A name,
  a subject or an address can't begin a header of its own (`mail/letter.rs`).
- **iCloud's way out, and that of a server the person named,** is `mail/smtp.rs`, which only `mail/send.rs` hands
  mail to: to `smtp.mail.me.com` for iCloud, and to the server for sending the person turned on for the others
  (I-49), each only once the line is encrypted and has shown a certificate for that name. These servers keep no
  copy, so PM puts one in the account's Sent folder (`Keep`, the one thing it ever adds to a mailbox), after it
  looked for the mail there.
- **To delete is to move to the account's own bin, by the person's press** (Atlas, 2026-12-31; until then no
  press led there). `commands/mail_filing.rs`'s `bin_mail` is the one way in: `filed::to_bin` finds the account's
  bin, and `filed::groups`, which files for a press, a rule and a pile, refuses it. At Gmail it is a word of its
  own (`change::Bin`), so no label can come to mean it. Undo takes it out again with the labels it had. PM never
  empties a bin: the provider does, in its own time (Gmail after thirty days). The laptop shows the bin. The
  phone shows none, so what was deleted there is in the provider's own app, or in PM on the laptop.
- **PM can't lose a mail.** No command deletes for good, empties or copies. A move is the server's own one step
  (`UID MOVE`): where a server refuses it PM says so and moves nothing, and never copies and deletes in its
  place. Tests read every command's words and which file says them.
- **Which folder is worked out by counting** (`mail/learn.rs`), on this computer: where mail from that sender
  went before, by the person's presses (`mail_filings`) and by what lies in the folders. No model is asked.
- **Who waits for whom is worked out by rules** (`mail/store/waiting.rs`), on this computer and with no model: the
  last mail of a conversation asks something, in its sender's own words. A list moves no mail and tells the
  mailbox nothing. "Not waiting" is remembered in PM only (`mail_not_waiting`, in no backup or export). Which mails are one
  conversation is what Gmail and Outlook say, and for iCloud the ids in the mails' headers
  (`mail/store/threads.rs`), so what a stranger writes there can at most put a mail in the wrong conversation.
- **The People tab knows the day of the last mail with somebody the person keeps in touch with** (#1689), and
  nothing else of any mail. `mail/store/last_with.rs` says it for the addresses of those the person set a period for,
  `commands/people.rs` asks it for PM's main window and the vault's owner alone, and nothing of it is stored. The
  assistant gets it only out of accounts with a yes (`mail_found::last_with`), and a chat only where it may see mail
  and contacts.
- **Tags are the person's own words, kept in PM only** (`mail/store/tags.rs`, `mail_tags` and `mail_tagged`, in no
  backup or export): the mailbox isn't told of one. Only the person puts one on a mail. A tag goes by the mail's
  Message-ID, which its sender writes, so at most a second mail in that account that claims the same one shows it too.
- **Only `mail/store.rs`, `mail/store/` and `mail/filed.rs` touch the four tables of a mailbox's copy**, but for the line that takes them out of a
  backup. No mod, connected app (MCP), search index or log gets any of it, but for the bookings the person ticks and what a model gets,
  as the next points say, and no error repeats an
  address, a subject or a word a server said. Of an answer from Gmail that PM can't use, the log and the screen get
  the kind of question, the status and Google's reason codes (`mail/gmail/odd.rs`), so that it can be reported. A test reads the whole tree and fails when a file outside a short
  list names the mail.
- **A person's page shows the mail with them, once that is switched on** (#1506). One switch for all pages, off at
  first. `commands/mail_people.rs` is one of the two files where the address book and the mailboxes meet: it hands the
  addresses on somebody's record to `mail/store/with.rs`, which says in which conversations they are. The page gets
  the day, what it is about, how many mails, and the row it opens in the Mail tab, and nothing of their words.
  Nothing of it is kept in People: it is read out of PM's copy each time, so a mail that is gone at its provider
  leaves no line behind, and two people who become one have the mail of both. Spam, the bin and drafts aren't in
  it, and neither is the person's own record. A mail is no meeting: "last met" doesn't move for one. It is for the
  vault owner's eyes like all mail. The assistant reads a person's timeline without it, and so does everybody else.
- **A reminder on Focus may rest on a mail that has no answer** (#148, `commands/adds_up.rs`, the other of the two).
  It takes who wrote or was written to, the subject, the day and who waits for whom (`mail/store/waiting.rs`), never
  the mail's own words, and only of somebody in People. It is there beside something due soon or a meeting, never
  alone, and links to the mail. It is read each time and kept nowhere, for the vault owner's eyes, on by default, with a tick under
  Panels to switch it off. No model is asked and none is told (I-40 says what keeps it so).
- **Whom the person writes to is worked out when they ask, and never kept** (#1725). People's Import… menu has
  "From the mail you sent…". Opening it makes PM look (`mail/store/written_to.rs`) in the sent mail it has for the
  addresses that aren't in People, through the same `commands/mail_people.rs`; nothing looks at any other time, in
  the background, or to bring it up by itself. The answer is shown in that window and stored nowhere: no table, no
  count, no note of who was shown or left unticked. Nobody is ticked for the person, and only who they tick becomes
  a contact (`people/from_mail.rs`). Google's "Other contacts" isn't asked for. No model, mod or connected app gets
  any of it.
- **A booking goes to a mod only when the person ticks it, and only what was booked** (`mail/bookings.rs`,
  `mail/looking.rs`, `commands/mail_bookings.rs`). One of PM's own mods can have PM open its list of flights,
  trains and stays (`ui.pickBookings`). PM looks in the mail only when the person presses the button for it in
  that window, or has ticked there that it should each time the window opens (kept in the encrypted store, `mailPrefs.ts`;
  a mod can't tick it and isn't told). It asks the mailbox for the pages of the mails whose subject sounds like a
  booking, with nothing but reading, a few at a time, and stops when the window closes. In a page it reads only
  what the sender wrote there for machines (schema.org), with no model and no guessing from the words. What it
  finds is in memory while PM is unlocked and nowhere else. The mod isn't told that PM looked, or what it
  found. It gets the ticked ones when the person presses the other button: the kind, the places, days and times,
  the number, the reference and the hotel. Whose name is on it, who sent the mail, its subject, its words and
  the account are never among them. Outlook is asked for the page as it was sent, scripts and all, for this
  alone; that page is read as text and never shown.
- **A question may be answered from mail, of an account the person said yes for** (#1499). `mail/store/found.rs` reads
  those accounts and no other, `assistant/mail_found.rs` works out on this computer which mails fit, and
  `assistant/for_chat.rs` alone asks it, once it knows that mail may be seen. For a question typed in Focus the yes
  of the account is enough. A chat needs one of its own besides (`Area::Mail`), asked for where a question needs it.
  A project's own chat gets none, since PM can't tell whose a mail is. The model gets who wrote, when, the subject and the start of
  the sender's own words, between the fences like everything else (I-17), and the answer has a link to each. Nothing
  of a mail gets into a web search: what decides on one sees only what the person typed, and the words the assistant
  writes for one are made without mail. A chat that was told of mail is marked (`access::note_told_of_mail`), and what it
  wrote is found for another chat, or for those words, only where mail may be seen. A chat can't write, move or send a mail.
  Where the person ticked Gmail for searching live, the same question may be put to Gmail at Google too (I-52). That tick
  is the yes for that account there; the chat's own yes is wanted as well.
- **The daily plan is told who has waited longest, and nothing else of the mail** (#1709, `assistant/mail_today.rs`;
  Atlas, 2027-01-01). PM works out on this computer and with no model how many conversations are new, how many wait
  on the person and on others, and the three that have waited longest for them, from the accounts with a yes and no other.
  It shows these itself, under the plan. To the model that writes the plan go only those three, as who wrote, since
  when and the subject, between the fences like everything else (I-17): no word of a mail, and no number. "Show mail with it" in
  Settings, Assistant, leaves both out; it is on, since without an account's yes there is nothing to show. The plan may
  name such a mail and link to it, and is kept like the rest of the plan. The commands are the vault owner's. The
  small briefing window may ask for these lines and say "Not waiting" too, and no other mail command answers it
  (`commands/mail_today.rs`).
- **A model reads a conversation in one place, when the person asks for a mail** (#1498,
  `commands/mail_writing.rs`). The yes is the same one, per account (`SignIn::assistant`): PM asks once, nothing means no, and
  Settings takes it back. An answer needs the yes of the account the mail lies in and of the one it leaves from.
  The model gets the conversation up to that mail, without what each mail quotes, and what the person typed; a
  list or a sync never asks it anything. What more goes along is decided by the person's own words and never by a
  mail's (`assistant/letters.rs`): the times they are free, only where they speak of being free or of their
  calendar; what an event is called, only if they named it; somebody's details, only if they asked for them. So
  "send me your calendar" in a mail gets nothing. Who gets the answer is not the model's to say: it gives back a
  text and, for a mail without one, a subject, which go in the draft where the person can undo them. PM shows what
  was used, and marks each date, time, number, link and address in the text that nobody gave, and each sentence on
  something private (a phone, a password) that the person didn't speak of. It sends nothing. Tests keep the mail
  and a model out of every other file together.
- **It is one person's.** Every mail command is the main window's (but for the two above) and the vault owner's, so somebody who joins
  a shared vault gets none of it from PM. A backup and an export leave the mail out (`backup::strip`).
- **PM keeps only its words.** The store has a mail's text and never its page, and what a page hides from its
  reader is dropped from it. Files are named; none is fetched before the person asks.
- **PM saves a file and never opens one.** `mail/files.rs` gets it when the person presses Save on it, to the
  place they pick in the system's own window, or when they hand its mail on. The page names a mail and a place in its
  list, never a path. The saved file is marked as come from the internet, as a browser marks a download, so that
  Windows and macOS ask before one runs. Its name is the sender's, so PM makes it a plain one first.
- **What goes along is what was shown.** A file the person attaches is copied into the draft
  (`mail_draft_files`, encrypted, in no backup), and the last look names each one. The seal covers their bytes, so a
  file that changed on the computer afterwards changes nothing.
- **How it looks is drawn by PM, never handed to a browser.** Opening a mail asks the mailbox for its page.
  `mail/page.rs` reads it letter by letter and makes a tree of its own from lists of elements, attributes and
  styles; what isn't on a list isn't in the tree: no script, form or frame, nothing that gets out of its place, no
  address but a link's. `MailPage.tsx` draws the tree element by element (I-23) by lists of its own, in a shadow
  root and a box that cuts off what hangs over its edge. A link opens in the browser and nowhere else, and PM says
  where it goes when it is pointed at. The pages of the last few mails are in memory while PM is unlocked, and
  nowhere else.
- **PM warns of sites made to look like another, and asks nobody about them.** `lookalike.rs` compares letters with
  the lists in the program and with the sites the person has mail with (`mail/own_sites.rs`, in memory while PM is
  unlocked). No lookup online, no model, no record of what was found. It is a hint: nothing is blocked or taken out
  of a mail for it. `commands/mail_lookalikes.rs` is the one answer that every such warning in the Mail tab comes from.
- **No picture is fetched from the web before the person asks**, since fetching one can tell the sender that the
  mail was opened. They ask by a press for one mail, or once for a sender (`mail_pictures_from`, in the encrypted
  store and in no backup); for Spam, not at all. The window names a mail and the number of a picture, never an
  address, and `web_picture.rs` fetches it over https from the public internet with nothing about the person.
  Pictures of a pixel or two are left out altogether. The window's own CSP lets it load nothing from the web.

**Why.** Mail is other people's letters and the key to everything else a person has: a reset link is in there.
It is also the one thing in PM that anybody in the world can write into, so it is content and never
instructions.

**Co-signers.** `mail/`, `commands/mail.rs`, `commands/mail_page.rs`, `commands/mail_lookalikes.rs`, `lookalike.rs`, `commands/mail_bookings.rs`, `mods/api/booking_calls.rs`, `commands/mail_filing.rs`, `commands/mail_people.rs`, `commands/adds_up.rs`,
`commands/mail_send.rs`, `commands/mail_files.rs`, `commands/mail_rules.rs`, `commands/mail_tidy.rs`, `commands/mail_writing.rs`,
`assistant/letters.rs`, `assistant/mail_found.rs`, `assistant/mail_today.rs`, `assistant/for_chat.rs`, `commands/mail_today.rs`, `commands/mail_google.rs`, `commands/mail_outlook.rs`, `commands/mail_server.rs`, `web_picture.rs`, `src/lib/mailPage.ts`,
`src/components/mail/MailPage.tsx`, `src/components/mail/Composer.tsx`, `commands/icloud.rs`, `microsoft.rs`
(`authorized_read`, `authorized_read_file`, `authorized_filing`, `authorized_send_mail`), `backup/strip.rs`.
Anything that comes to change a mailbox in another way (sending later) or lets a
model read mail for anything else changes this entry on purpose, in the same pull request.

---

### I-48 · PM listens, to a microphone or to what the computer plays, and speaks, only while somebody asked it to, and shows it — **Enforced**

- **The person begins it, each time.** They press the microphone on a text box, or its shortcut, or the live
  talk icon beside the Focus box, or Record in the Meetings tab. Nothing in PM opens it by itself: no schedule, model, chat, mod or connected app can, and there is
  no word it waits for. `Microphone::open` has three callers, `commands/voice.rs`, `commands/meetings.rs` and, for
  the sentences somebody reads aloud so that PM knows their voice, `commands/own_voice.rs`. A test reads the tree for
  another.
- **Only while its mod runs, and PM is unlocked.** Voice is the one for text boxes and for talking with the assistant,
  which has to be on as well (`commands::talk_on`), and Meetings the one for the recorder. Rust asks before it opens the microphone (`mods::voice::require_on`), and closes an open one when the
  mod is paused or removed. The mod is a switch: it gets no sound and no words, and only an Atlas mod may be it
  (`package::permission_fault`).
- **A mod may ask for words, never for sound, and only on the person's press.** A mod with a text box of its own and
  `voice.words`, which only an Atlas mod may ask for, can have PM listen for that box
  (`mods/api/voice_calls.rs`). PM's page begins it only while a press or a key in that frame is fresh
  (`navigator.userActivation`, in `frameVoice.ts`; without it, nothing begins, and a press in PM's own page isn't
  one in the frame). The words go to that one frame, and for each of them PM asks again whether it still may have
  them (`events::emit_with`); when it may not, or it is gone, the microphone closes. Words a company was still
  writing down when the person left the tab go to PM's own page, which shows them to copy, and to no other frame
  (`Dictation::leave`).
- **It shows for as long as it is open**: "Listening" beside the box, with the loudness. When the window that
  shows it is gone or loads again, the microphone closes (`Dictation::drop_any`, and `tell`'s answer).
- **It ends by itself** after a minute without a word, when another program has been in front for a second, and at
  once when the person types, presses somewhere else, goes to another box or the box is taken off the page. For a
  box in a mod's page, somewhere else is also PM around it (`ModFrame.tsx`).
- **What is said into a text box is never kept as sound.** It goes from the microphone to the engine in memory, and
  the engine is a process of its own whose sandbox keeps it off the network (`sidecar_engine.rs`). No log has a word
  of what was said. What couldn't be sent to a company stays in memory for "Try again", until the person closes that
  message or speaks again, or PM locks (`Dictation::again`).
- **It leaves this computer only for a company the person chose by name**, after a question that says so.
  Settings → Voice has "This computer" until then, on each computer anew (`voice.json` is never synced or backed
  up), and a stored word PM doesn't know is "This computer" (`By::from_setting`). The sign names the company
  for as long as it hears them. Whether it is still their choice is asked again before each recording goes out
  (`cloud::Still`). A key that is missing or refused ends the listening and says so: nothing falls back from this
  computer to a company, or from one company to another.
- **The words are the person's to send**, but for a talk (below). They go into the box the person was in, as typing
  does. Nothing there presses Enter, and Enter while PM listens only stops it. Boxes for keys, passwords and ids, and the ones that
  ask to type a name before something is deleted, have no microphone (`data-dictation="off"`).
- **A talk with the assistant is begun by one press, and is there to be seen for as long as it lasts.** The person
  presses the live talk icon beside the Focus box. From then on a pause, or Done, is the end of what they say, and their words go to the
  assistant as if they had typed them and pressed Enter, and to nobody else. It answers aloud and the microphone
  opens again, for one turn at a time, each asked for by the bar that shows the talk (`TalkBar.tsx`): without that
  bar there is no next turn. It pauses after a minute in which nobody spoke, when the window is hidden or minimised
  (Rust says so, `speech::out_of_sight`, and refuses a turn for a window that is out of sight),
  and when a text box or a talk in another window gets the microphone (`Dictation::begin_turn`), and ends when the Focus box
  leaves the page, the assistant is switched off or the mod goes. What was said until somebody else got the microphone is sent nowhere. While PM speaks the microphone is closed, so that it doesn't hear
  itself, unless the person said that they wear headphones: then the bar shows that it is open. A yes that is said counts only for a question
  that was read out to its end. Speaking takes no step that typing doesn't: a change is
  read out, or what fits of a long one and how much more is on the screen, and waits for a yes, said or pressed.
- **PM speaks only in a talk, and when the person wants to hear a voice in Settings.** No schedule, chat, mod or connected
  app can make it: `start_speaking` and `hear_voice` are commands of PM's own page alone, and it is quiet at once when the Voice
  mod goes, PM locks, a text box gets the microphone or a meeting is recorded. What is spoken is never kept as sound.
  A voice that is heard before it is chosen says PM's sample, by whoever reads the answers already, so no company is
  asked that the person hasn't chosen. Or PM plays ElevenLabs' recording of it, which it fetches without the key and
  only from ElevenLabs' own two addresses (`speech/recording.rs`).
- **How a sentence is said is never part of what is said.** Only when the voice that reads the answer takes a tone is
  the model asked for one. The word for it leaves the answer as it is written (`speech/tone.rs`), before a screen, the
  store or a voice has it, and is written back in front of a sentence for such a voice alone. What the person's own
  data has in square brackets stays in the answer, a tone's word too, and reaches such a voice in round ones, so
  nothing that was read can give it an order.
- **Where the spoken answers go is a question of its own.** An answer can hold anything PM knows, so the company that
  writes down what the person says isn't thereby the one that reads the answers, nor the other way round. "This
  computer" reads them until the person chooses a company by name, after a question that says what they can hold
  (`speech/choice.rs`, and a stored word PM doesn't know is "This computer"). Then each sentence goes out as it is
  said, the bar names the company for as long as it speaks, and it is asked before each one whether it is still
  their choice (`speech/online_voice.rs`). Nothing falls back from this computer to a company, or to another one:
  without a voice PM stays silent, and the answer is on the page to read. Health figures are in such an answer
  only with the person's yes to that company (I-51).
- **A model rewrites what was said only when the person turned that on**, on each computer anew, and only what goes
  into a text box. The words are in the box first, as they were spoken; the sign names whoever reads them for it
  before they are sent, the tidy text takes their place, and one press brings them back (`speech/tidy.rs`, I-41).
- **A meeting's recording is the exception to the last points, and says so.** It goes on when the person leaves the
  tab, so its sign is in the title bar of every window, on the lock screen too, with the time and Stop
  (`RecordingSign.tsx`), and in the window's name in the taskbar; closing the window to the tray minimises it
  instead (`tray.rs`). Who wants one gets a pill above the other windows too, with the time, a wave that moves
  when PM hears something, and Stop, and the last words if they ask for them (`pill.rs`, `PillRoot.tsx`). It is
  one more sign and never the only one: hiding it changes nothing about the recording, and the sign in the title
  bar stays. It ends after 15 minutes without speech, after 8 hours, and when the vault is closed. What
  the computer plays counts too: a video, or anything else with speech in it, is somebody speaking, and Stop is
  what ends that. Sound without words, such as music that was left playing, ends it as well, but only when for
  those 15 minutes the microphone alone heard nobody and no words came although PM had listened to all there was.
  Words that are behind, that never came, or that a company writes down minutes later, decide nothing. Its
  sound is on the disk until the document is there, encrypted under a key of its own that only the vault has
  (`speech/tape.rs`), then deleted, unless the person ticked "Keep the sound" before it began
  (`speech/recorder.rs`). The key goes first, so a file the disk won't let go of can't be read.
- **What the computer plays is heard for a meeting, and for nothing else.** In an online call the others are in
  there. A switch beside Record says so and can be turned off before each one; it is on, because a call without the
  others is half a meeting. PM takes all of it, music and other programs too, while that recording runs: on a Mac
  what goes to any output, on Windows and Linux only what goes to the one the system uses. A call on another one
  is missing there. The page says whether PM hears any, and what to do while it hears none
  (`speech/system_sound.rs`). It goes into the same sound as the microphone's and is kept or deleted with it.
  `SystemSound::open` has one caller, `commands/meetings.rs`, held by the same test. No text box and no mod gets it.
- **In a meeting PM tells voices apart, and knows nobody by theirs.** A meeting's document has "You" and "Others", or Speaker 1,
  Speaker 2 and so on, when the switch beside Record is on. During a call that is only which side was louder. For the
  rest a model listens to the whole recording once more after it ended, always on this computer, also when a company
  wrote the words down (`speech/speakers.rs`, `sidecar/pm_speakers.py`, in the document engine's sandbox). What it
  makes of a voice stays in that engine's memory and goes when the meeting is written down: PM keeps no voice, no
  number for one, and can't tell that two meetings had the same person. A name is in the document only when the
  person saved it there. PM offers those on the calendar event and what was said ("I'm Sam"), works that out on the
  page without any model, and shows why (`lib/speakers.ts`, `people/at_meeting.rs`).
- **One voice PM can know: the person's own, once they have read six sentences for it and for as long as they want
  it.** Off until then. With "Leave out what others say" on, each passage for a text box or a talk is compared with it
  on this computer, in PM's own process (`speech/whose.rs`, the crate `voiceprint/`), whoever writes the words down.
  - *It proves nothing.* A recording of the person passes, and so does a good copy of their voice. So it unlocks
    nothing, and nothing is ever allowed, or taken for theirs for good, because of it. With it on, a yes that is said
    in a talk changes nothing either: the button does.
  - *Nothing is in the box before it is judged.* What is being said is beside it (`Event::Saying`), and goes in once
    its passage is over and compared. A passage that couldn't be compared stays out, and says so.
  - *It hides nothing.* What it left out is beside the box, with the words, until the person puts it back or away,
    also over the next turns of a talk. A passage too short to tell, or one PM isn't sure of, is written down. After a
    minute of nobody but others the microphone closes.
  - *It fails closed.* Without the model or without what was learned PM says so and the microphone doesn't open. The
    model's hash is checked before it is first used; if it is wrong, nothing that was heard is written down. An
    unreadable `voice.json` leaves the check on while there is a voice to check against. Nothing turns it off but the
    person: with the speech engine and its models removed in Storage, PM listens to nobody. With the app lock on PM
    asks first whether it is them, also before it learns a voice or forgets one (`identity::What::Voice`).
  - *It learns from one person, once.* Six sentences that sound like one voice, within five minutes of that question,
    each on a press of its own, in the window that asked. Locking PM or leaving that window ends it.
  - *What is kept is numbers, never sound*, and never of anybody else: those of a passage are wiped once it is
    judged. They are one file on this computer, encrypted with a key that only the keychain has, a new one for each
    learning (`voice_profile.rs`). Forgetting deletes the key first. They are in no backup, export, log or error, and
    no page, mod, app or company gets them. Nothing is learned from what the person says later.
  - *A meeting isn't checked.* It writes down everybody, and its speakers are told apart as above.
- **PM says to tell the others, on the page that records, every time.** It can't check that they were told.
- **No page of PM's can open it either.** The webview refuses microphone, camera and screen to every page and
  every mod's frame (`mods/engine.rs`).

**Why.** A microphone in a room hears everybody in it, and somebody who can't tell whether it is on can't trust
the program that has it. A voice in a room is heard by everybody in it too.

**Co-signers.** `speech/microphone.rs`, `speech/system_sound.rs`, `speech/dictation.rs`, `speech/tidy.rs`, `speech/cloud.rs`, `speech/line.rs`,
`openai_speech.rs`, `elevenlabs_speech.rs`,
`speech/aloud.rs`, `speech/choice.rs`, `speech/loudspeaker.rs`, `speech/reader.rs`, `speech/online_voice.rs`, `lib/talk/`, `components/talk/`,
`speech/recorder.rs`, `speech/tape.rs`, `speech/speakers.rs`, `speech/spread.rs`, `sidecar/pm_speakers.py`, `lib/speakers.ts`,
`speech/whose.rs`, `voice_profile.rs`, `commands/own_voice.rs`, `voiceprint/`, `components/settings/VoiceOwn.tsx`,
`people/at_meeting.rs`, `pill.rs`, `PillRoot.tsx`, `lib/meetingPill.ts`, `commands/voice.rs`, `commands/meetings.rs`, `mods/voice.rs`,
`mods/api/voice_calls.rs`, `mods/engine.rs`, `tray.rs`, `kit/dictation/`, `components/mods/frameVoice.ts`, `lib/dictation/`, `lib/recording.ts`, `components/meetings/`.
Whatever comes to listen for another reason, sends sound to another service, or keeps anything about a voice,
changes this entry on purpose, in the same pull request.

---

### I-49 · A mail password goes only to the servers it was given for, on a line each has proved is its own — **Enforced**

A person can link a mailbox on any mail server, by its name, a user name and a password (#1500). Everywhere else
PM talks to a host that is written in the code. Here it is typed, so:

- **Encrypted, or not at all.** `imap::reach` opens a TLS line and hands nothing back before
  the server showed a certificate for that very name, checked as everywhere in PM. There is no plain line, no
  "upgrade later" and no way to go on past a certificate that doesn't fit: PM says what was wrong and stops, before
  the password. A server is a name, never an address in numbers or `localhost`, since no certificate speaks for
  those. Proton's Bridge makes its own certificate on this computer, so it can't be linked. A server for sending
  is the same (`smtp::open`), but on the two ports where such servers begin in the open (587 and 25,
  `smtp::begins_open`): there PM says hello, asks for the safe line, and stops where it isn't given, or where
  anything was said before it was safe. The user name and the password come after that and never before.
- **The password belongs to one server.** The keychain item (`mail_server_password::<address>`) holds the server's
  name and port beside the password, and `server::read_password` gives it out only for the same ones. The
  database says which server a mailbox is on, so a row that was changed, restored or came with a shared vault can
  name another server and gets no password for it: PM shows Reconnect.
- **And to one server for sending, once the person said so.** Mail goes out by another server than the one it is
  read from. The person sees its name, and turns sending on with a press (`let_server_send`); PM then asks that
  server whether it takes the password, sends nothing, and writes the name and port in the keychain item too.
  `server::to_send` gives the password out only where the row and the keychain item name the same one. A new
  password for the same mailbox keeps it; anything else turns sending off.
- **PM looks for a server without it.** `server::find` takes an address. A provider PM knows is looked up in a list
  in the code. Otherwise PM knocks at `imap.`, `mail.` and the bare name of the address's own domain, with nothing
  but a hello, and asks no directory. For sending (`server::find_sending`) it knocks the same way beside the
  server the mailbox is on, at that one, and at the address's own domain. Linking asks the server the person sees on the screen, with no lock held,
  and saves nothing unless it takes the password and shows an inbox.
- **It never comes back.** It crosses into Rust once, as `app_secret` of `link_server_mail` (turning sending on takes
  the one PM has), is a `Secret` from
  there on, and is in no answer, error or log. An error names the server the person just typed and nothing a
  server said; what a sync says names no server either. Removing the mailbox, or all of PM's data, deletes it.
- **Who has a sign-in of their own is sent there.** An address or a server of Google, Microsoft or Apple is refused
  here, so that nobody types that password into this form.

**Why.** For many people this is the password of the whole mailbox and not one made for an app, and with it the
way to reset every other password they have. A name typed wrong, a hotel's network or a changed row must not be
enough to hand it to somebody.

**Co-signers.** `mail/server.rs`, `mail/imap/mod.rs` (`reach`, `dial`, `with_tls`), `mail/smtp.rs`, `mail/send.rs`,
`commands/mail_server.rs`, `secrets.rs`, `wipe.rs`, `src/components/ServerMailConnection.tsx`,
`src/components/mail/SendingServer.tsx`. The tests in `mail/server_tests.rs` hold a server with a
certificate of its own making against it, and one nobody vouches for; those in `mail/smtp.rs` one that goes on in
the open. A third door for the same password would change this entry on purpose, in the same pull request.

### I-50 · PM's own record stays on the computer, and a report holds nothing of the person's unless they tick it — **Enforced**

PM records what failed in it, what was slow and how each run ended (`own_record.rs`), so that the person can
look at it, and can hand a report to whoever fixes PM.

- **PM sends it nowhere.** There is no upload, no address and no prompt to share. A report leaves as a file or a
  copy the person makes, after the whole text stood on their screen (`commands/own_record.rs`), and what is saved
  is that text. The one other way is a connected app the person ticked it for (I-39, `mods/mcp/report.rs`): off at
  first, with `words` and the assistant's log under a second tick.
- **PM's assistant is told of failures only when somebody asks it why** (#151, `assistant/pm_troubles.rs`). A line in
  the Focus box that asks why something went wrong goes to the assistant's model with the last seven days: what the
  report to send has, and no time of day either. Of `words` it gets only the sentence PM itself wrote, known from the
  list of PM's own messages, with "…" for whatever was filled in (`own_words`), and what PM's own codes mean. An
  error that isn't a message of PM's is left out whole. What the person did and the assistant's log are never in it.
- **An entry has two halves.** `what`, `place` and `screen` are names out of PM's code: a command, a format text as
  it stands in the source, a file and a line, a tab. `words` is what an error said, which can name a file, a
  project or an account. Only a report for the person themselves reads `words`, and the page's half is checked against
  what a name in code can be made of. A mod that isn't Atlas's is only "mod".
- **There are two reports** (Atlas, 31-12-2026; `report::With`). *To send* is what the dialog opens on: anyone can
  send it without a fear of what is in it, so it has no `words`, nothing the person did, nothing of the assistant's
  log, and no time of day, which would tell when somebody is at their computer. *For myself* has what is ticked, and
  the times. The first lines of the text and the name of the file say which one it is. Whatever is added to the
  record goes into the second only, unless it is as harmless as a name in PM's code.
- **PM's `eprintln!` is the one in `lib.rs`.** It puts the format text and the filled-in line in the two halves, so
  every line PM writes to stderr is in the record without being told to be. That makes the first argument public:
  nothing of the person's is ever put together into a literal, which the compiler sees to.
- **It is this computer's.** Three tables (`record_runs`, `record_events`, `record_days`), each row with the
  installation it belongs to, since a store can be shared. No other installation reads or deletes it, and no backup
  or export has it (`backup::strip`). `own-record.json` beside it is there without a store and isn't encrypted, so
  it holds times, PM's version and places in the code, and never what an error said.
- **It is never in the way.** `note` fills a short queue in memory and can't fail; a thread writes it down. Failures
  and slow moments are recorded unless the person turns it off (Atlas, 31-12-2026).
- **What a person does needs their yes** (Atlas, 31-12-2026). `RecordAsk` asks once, no earlier than PM's second
  start, and Settings has it as a switch. Until then, `note` drops every `Kind::is_action`. An entry is the name of
  the command a press led to, or a tab and how long it was in use: never a button's words, a typed key or a number
  that points to something of theirs. It is for the person, and for people who work on PM or a
  mod: only a report for themselves has it.
- **The assistant's log is the one part with the person's own words** (Atlas, 31-12-2026; `own_record/asked.rs`,
  `record_asked` and `record_asked_steps`): a line typed in the Focus box, the model's reply, what PM suggested or
  answered, and the yes, no or change that followed. So it is off until it is turned on in the Developer tab, takes no
  line while developer mode is off, and is in a report only with its own tick, which starts empty. The words never go
  to stderr or into `record_events`. Kept 90 days and at most 2,000 lines, for this installation, in no backup or
  export.

**Why.** An installed PM has no window that shows stderr, so until now a fault was gone the moment it happened. A
record of faults is only worth having if nobody has to wonder where it goes.

**Co-signers.** `own_record/`, `commands/own_record.rs`, `src/components/dev/LogPanels.tsx`, `src/lib/ownRecord.ts`, `src/lib/ipc.ts` (every call goes
through it), `backup/strip.rs`, `wipe.rs`. A new column or kind says in which half it is. The rules on what an
error may hold (I-40, I-47, I-49) are as they were: a password or a mail's text stays out of `words` too. Beside
`assistant/pm_troubles.rs` no model and no mod gets the record; the first that does changes this entry in the same
pull request.

### I-54 · What goes to another device has one id everywhere, and a mark for each change — **Enforced**

A task, a stack, a project, a milestone and a card of the Pinboard each have an id that means the same thing on all
of a person's devices (`sync_ids`), and a time for each of their fields that changed (`sync_marks`). The numbers
PM's own tables use (`tasks.id`) mean nothing outside the store they are in, and never leave it. They are kept whether
two devices are linked or not: a link needs them to be there before it exists.

- **Triggers write the marks of what is done here, and nobody else** (`marks::start`, on every store opened to be
  used). So a write from anywhere is marked, in the same transaction, SQLite's own `ON DELETE SET NULL` included. Don't write either table
  from other code, and don't take `updated_at` for a field's time.
- **Every column is decided about.** A new column of one of those tables goes into `carried` or `stays` in
  `marks/mod.rs`, or a test fails.
- **A renamed project is the same project.** A rename makes a new row and deletes the old one;
  `marks::project_renamed` says so in between. Its tasks didn't move and get no mark.
- **What PM remembers about the person** (`preferences`, kind `memory`) has an id and marks like these. Which chat it
  was said in stays on this device, and whether it goes to another one at all is a decision of its own (I-61).
- **Gone is known, and what it was is not.** What was deleted keeps its id and the time, no name and no text.
- **What PM can't read deletes nothing.** The board is the mod's, and `marks/board.rs` only looks at it. A board
  that doesn't parse, or goes with its mod, says of no card that it is gone.
- **`turn`, never a clock, says what changed since.** It only goes up. A time says which of two changes was the
  later one, and no more. It is never earlier than the one it follows, whatever the clocks say.

**Co-signers.** Anything that should go to another device joins `KINDS`, with an id of its own here, rather than a
second way of noting changes. What a linked device sends is written as I-56 says.

### I-56 · Linked devices: the latest change wins, and nothing somebody wrote is lost — **Enforced**

Two devices of one person, each with a PM and a store of its own, tell each other what changed (`linked/`). Neither is
the main one. Each works alone for as long as it likes, and both are the same again once they have met.

- **Off until the person links a device**, by a code that one shows and the other scans, and six digits that are the
  same on both. Nothing of PM listens for another device before that. The devices that were linked before are told
  the new one's name (`keep::joined`).
- **A phone that is removed on the computer gives back what it has in common with it** (`linked/leave.rs`), at once or
  when it is next online, and is told nothing else. What only the phone has stays, and none of it is ever told to
  anybody as a deletion. A computer never deletes because a phone says so.
- **Straight from one to the other.** What is sent is encrypted for the other device's key alone. Without a direct way
  nothing is sent, unless the person allowed a relay, which then passes on what it can't read.
- **Only what `marks::KINDS` and the Pinboard hold, and the health figures of I-51.** No password, no key, no mail, no
  calendar, no file, no chat and no spend. A new kind is a decision of its own, and changes this entry. The one
  exception is a question to PM's assistant, next point.
- **A phone may ask the computer's own model, if the person chose that on the phone** (`linked/borrow.rs`, off at
  first) and the computer allows it (`link_lends_model`, on the Dev tab). Then a question and what PM adds to it, which
  can be mail or health figures once those were allowed for the assistant on the phone, goes to that computer, encrypted for it
  alone. There the local model answers and nobody else: `linked/lend.rs` asks the server on that computer at the few
  addresses on its list, and refuses a model that hands its questions on to a company. Neither the question nor the
  answer is written down there. When the computer is away the assistant says so, unless the person chose a company to
  answer instead, and each answer says who gave it.
- **A link from the web that the person shared on the phone goes one way, to the computer** (`linked/handed.rs`): the
  address, its title and the person's note. The computer saves it as it saves any link, and the phone keeps it until the
  computer says that it has. Nothing else another app shares goes over.
- **The record of a link names nobody** (`linked/record.rs`). It says when two devices met and parted, and why, for the
  report the person can copy. No address, no name of a device or network and nothing of what was sent is in it, and PM sends
  it nowhere by itself.
- **Field by field, the latest change wins** (`linked/take.rs`), and both pick the same one. Where both changed
  something that somebody wrote and neither knew, the one that lost is kept for 90 days (`sync_clashes`), and a note's
  words as a second note beside it.
- **A change outlives a deletion** that didn't know of it. A project that holds documents is renamed or deleted only on
  the device that has them, since its files say its name.
- **Taking the same twice changes nothing**, and a round counts only once the answer says that it is in the other store.
  So a connection may break off anywhere. A test does that many hundred times and compares the two stores.
- **A store from a backup is another device.** `link_me` and the other `link_` tables are in no copy, so its links
  are made again, and then it is told everything.
- **A newer PM and an older one can talk.** Each says which kinds and fields it takes, gets nothing else, and passes
  over what it doesn't know. `say::VERSION` goes up only when that is not enough.

**Co-signers.** `linked/`, `marks/`, `link/` (the connection), `backup/strip.rs`, `SYNC-SET.md`. A column that names
another row goes into its kind's `names`, or the other device gets this store's own number.

### I-52 · Searching a Google account live only reads, sends a question's naming words, and keeps a title and a link — **Enforced**

An answer can search the person's Google Drive, Gmail and Google Calendar at Google, through Google's MCP servers
(`google_live/`), beside what PM has synced: those the person ticked for that account.

- **Six tools, and all read.** Google's servers also create, send, share and delete. `google_live/mcp.rs` is the only
  code that calls them, and `Tool` is the list of what it may call, each with its fixed address. A test holds the
  names to reading verbs and the addresses to Google's.
- **Off until an account is linked for it**, and then a switch. The sign-in asks for reading what was ticked and no
  more (`Part::scopes`: `drive.readonly`, `gmail.readonly`, `calendar.events.readonly` with
  `calendar.calendarlist.readonly`), through a client of its own in the keychain, and never borrows the sync's.
- **Only words of the question go out**, those that name something (`drive::as_typed`), and the days it names: not the
  question as it was typed, no earlier message but where the question leans on it, no contact's name, nothing of a file
  or a mail. A word can't be an operator of Google's search.
- **Files.** `retrieve_grounding` looks in Drive for an answer that may see the files (`Connected::Read`), without a
  project and without a pinned tag. The look that only decides whether to ask for leave doesn't.
- **Mail and events.** `assistant/for_chat.rs` alone says what to look for (`Found::at_google`), by the same access
  that decides what it reads in PM: for a chat its own yes for mail and for the calendar, never in a project's chat, and
  never for words that go to a web search. A chat that was given mail from Gmail is marked as one told of mail, like any
  other (I-47). What Google gave joins the bundle between the same fences.
- **What is found is that answer's.** It is in no table, no index and no vector store. A file, mail or event PM has
  stays PM's own; any other file gets stand-in ids below zero (`RetrievedChunk::has_row` is false), which are never
  stored or looked up. What stays is a title and a link to Google, which is opened only if it is one
  (`google_live::page_at`, `src/lib/targets.ts`).
- **It takes nothing away.** Offline, refused, too slow or unreadable: the answer is what it was without it.

**Co-signers.** `google_live/`, `commands/google_live.rs`, `google.rs` (`live_scopes`, `live_shares_grant`),
`commands/shared.rs` (`GoogleUse::Live`), `retrieval.rs` (`SOURCE_TYPE_ONLINE`, `Citation::Online`),
`assistant/for_chat.rs`, `assistant/mail_found.rs` (`at_google`, `from_google`), `assistant/cite.rs`
(`Target::Online`), `GoogleLiveSearch.tsx`, `WebSource.tsx`, `MailLinks.tsx`. A tool that writes changes this entry first.

### I-53 · A copy of a cloud file is encrypted, stays on this computer, and is never passed off as the newest — **Held**

PM can keep copies of the files of a Google Drive or OneDrive account, so that they open at once and without the
internet (`file_copies/`). Which ones is the person's choice for each account.

- **`file_copies::allowed` decides, and nothing else.** What an account may keep (`Settings`: nothing, what is
  opened in PM, or everything; the largest size; pictures and videos; what others shared; the room in all) is asked
  there before a file is fetched and again when it is written. Settings that allow less delete what they no longer
  allow at once.
- **Encrypted in every vault.** A file is sealed with a random key of its own before it touches the disk, also when
  the vault isn't encrypted, and its name says nothing. The key is in the store and nowhere else, so deleting the
  row makes the file unreadable even if it can't be deleted; `sweep` takes what no row names. It is sealed in pieces
  while it arrives, so a file of any size never lies in memory as a whole, nor on the disk as it is. It becomes an
  ordinary file only where the person saves it (`store::save_as`).
- **It leaves in a backup when the person wants that, and in nothing else.** The folder is outside the vault, and
  `backup::strip` deletes the rows, since they hold keys. With "Also save PM's copies of cloud files in my backups"
  on (`BACKUP_COPIES_KEY`, off at first) a backup holds the rows and the files, encrypted as they are
  (`backup::pack::link_copies`), and a restored vault's go to this computer's folder (`store::take_in`). An export
  never has them. Disconnecting the account deletes its copies, and "Remove PM data" the folder.
- **The source is asked first.** While it answers, a copy is shown only when the source names the same version.
  When it doesn't answer or the file is gone there, the reader says that this is PM's copy and from when
  (`Instead`). An answer from a model reads it by the same rule.
- **What is saved is the file itself.** The PDF Microsoft makes of slides and of older Office files is kept with the
  file for the reader (`Copy::shown`); the text, and the file the person saves, come from the file.
- **Downloading is never in the way.** One file at a time, in the background, not on battery, and a file that
  can't be kept is left until it changes. A copy that can't be read counts as none.

**Why.** A file that PM can only point to is out of reach without the internet. A copy is worth having only if it
adds no place where the file can be read by others, and no doubt about which version is on the screen.

**Co-signers.** `file_copies/` (`source.rs` knows the providers), `commands/file_copies.rs`, `commands/document_view.rs`, `commands/connectors.rs`
(`fetch_index_only`, `disconnect_drive`), `drive.rs` (`keep_plan`, `download`), `backup/strip.rs`, `wipe.rs`,
`onedrive.rs` (`keep_ext`, `as_pdf`, `download`), `DriveCopies.tsx`. A copy is never written back to the source
(I-43). Another provider's files become another `Source`, with the same `allowed` and the same store.

### I-55 · An edit of a connected document is kept here until it is where it belongs, and no side's words are lost — **Held**

An edit of a document in Google Drive or OneDrive is saved on this computer and then sent there, at once or when the
provider can be reached again. Somebody else may have changed the document meanwhile.

- **Kept first.** `commands::kept_edits::save` checks that the edit can be written into the version it was made on
  (`send::mine`), writes it down in `document_edits`, and only then sends it. The row goes when the document has the
  edit, and only if the person hasn't saved again since (`rev`). One that can't be sent stays, and the reader says
  why and what can be done. While another app has the file open there, it waits (`Why::InUse`). One whose document leaves PM becomes a document of PM's own.
- **A clash is found by comparing, never by a clock.** The version the edit was made on is kept whole with it. What
  both changed since is what differs from that on both sides (`connected_edit::join`), paragraph by paragraph. A
  clock only says which of two changes to the same paragraph came later. The computer's is put right by the
  provider's, and where that leaves a doubt (under two minutes apart, or a clock that was set meanwhile) the
  provider's side stands.
- **The person's choice for the account decides** (`file_copies::BothChanged`): join, the later version, two
  documents, or ask. An answer counts for the clashes it was given to; if they changed, PM asks again.
- **What doesn't stay is kept, whole.** The transaction that lets go of an edit also writes the version that gave way
  to `document_versions`, and only the person deletes it. What a document said before an edit without a
  clash is kept as long as the account's settings say.
- **Both are in every backup,** the edits that wait and the versions that lost, since they may be nowhere else. The
  versions from before an edit aren't: their files stay here.
- **One edit is on its way at a time,** and while a document is open in the editor only the editor sends its edits,
  because the page goes on from what comes back.

**Why.** The person presses Save once. Whether there is internet, and who else was there, must not decide whether
their words survive.

**Co-signers.** `connected_edit/{join,page,send,kept}.rs`, `commands/kept_edits.rs`, `commands/connected_edit.rs`,
`file_copies/mod.rs` (`Settings`), `backup/strip.rs`, `docEditor/{connected,session}.ts`,
`components/docView/DocumentEdits.tsx`, `scripts/check-document-write-fence.mjs`. Another provider becomes another
`send::Place`, with the same rules.

---

### I-62 · A calendar change made without a connection is kept first, and sent only as the person meant it — **Held**

Without a connection the person can add, change, move and delete their own events that have no guests. PM keeps
the change (`calendar_waiting`), shows it, and sends it once the service can be reached
(`commands::calendar_edit::waiting`, on the one path of I-22).

- **Only what emails nobody waits.** An event with guests, or of somebody else's calendar, needs a connection. If
  guests turn up on the service's copy meanwhile, PM asks before it sends (`Why::Guests`).
- **Kept before it is shown.** The change and the row it puts on screen are written in one transaction, and a sync
  lays it over what it brings (`lay_over`). The row goes when the service has the change or the person takes it back.
- **A clash is found by comparing, never by a clock.** The copy the change was made on is kept with it. A field that
  only the person changed is sent; one that both changed is asked about, with both versions on screen, and an answer
  counts only for what was asked (`rev`).
- **Never twice.** A new event has its id from the start, so PM looks for the first try before a second, and one
  change of an event is on its way at a time.
- **An old one asks.** After a day, or out of a backup, PM sends nothing until the person says so.
- **It may be the only copy** of what somebody wrote, so nothing takes it along: signing out of the account leaves it.
### I-63 · A document that stays in step with a file in the cloud is whole without it, and only edits cross — **Held**

A Google Doc or a Word file in Google Drive or OneDrive can become a document of PM's own (`connected_edit/linked`,
`commands::linked_documents`). The file stays where it is. The two are in step: an edit of one goes into the other.

- **It is a document like any other.** Its text and pictures are in the vault, a Rebuild makes it again from its file
  there, and a backup has it. Nothing that happens to the file or the internet takes anything from it: a file that is
  deleted there or a link that is ended leaves it as it is.
- **A disconnected account takes it along only when the person says so.** Every dialog that disconnects asks
  (`PartedDocuments.tsx`), names the documents and keeps them unless told otherwise. They go after the account is out, and
  only those that were shown and that no connected account reaches by then. One that is kept waits with its link: a new
  sign-in begins without the yes to change files there, and the document's page asks for it.
- **What crosses is an edit, never a whole text.** `document_links` keeps the original's page and PM's text from when
  the two were last in step. An edit is the difference to that, on either side, and it changes the same paragraphs on
  the other and nothing else. So what one side can't hold (a comment there, a picture added here) is never a
  deletion on the other. Neither text is made from the other again after the first time.
- **An edit here is one of I-55.** It is written down in `document_edits` first, joined with what was changed there by
  the account's choice, and what doesn't stay is kept. Then what is new there is saved into PM's text, in one
  transaction with the link (`ingest::edit::turned`), and only over the text it was worked out for: what somebody
  typed meanwhile stays, and is the next edit.
- **The person is told before.** PM looks through the file first and says what its documents can't hold
  (`sidecar/pm_edit_holds.py`). A file becomes a document without the question only when the account is set so and
  nothing was found.
- **PM deletes nothing there**, and a picture is fetched only from Google's own addresses, without the sign-in
  (`drive_io::picture`).
- **No model writes into it.** Whatever saves over a document's text may reach a person's file now, so the fence of
  I-43 lists who may.

**Why.** People come to PM with documents that others go on working in. Having a document here must not cut them off
there, and nothing there may be able to take it away.

**Co-signers.** `connected_edit/linked/`, `commands/linked_documents.rs`, `PartedDocuments.tsx`, `ingest/edit/turned.rs`, `docEditor/{bring,
session,shown,turning}.ts`, `scripts/check-document-write-fence.mjs`. What PM's Markdown learns to hold has to be
taught to `linked/crossing.rs` and `linked/markdown.rs` too, both ways.

---

### I-51 · Health data is only read, holds no place, and nobody but the person sees it unless they say so — **Enforced**

PM keeps steps, sleep, workouts, a few body figures and the person's moods (`src-tauri/src/health/`), wherever they
came from, and:

- **One way in.** Every source hands `store::take` a `Batch`: Google Health, an export file, the phone's Health
  Connect. The same batch twice changes nothing, a day's total is replaced and never added to, a record is
  changed only by a newer one, and a source can say that something was deleted. Nothing else writes the three
  tables. Moods from another app have two tables and a way in of their own, `moods::take_in`, which keeps the same
  promises.
- **A mood is also entered in PM itself, and only the person enters one.** `health/diary.rs` writes it, as one more
  source (`SourceKind::Pm`), into the table the imported ones are in, so there is one history and every rule here holds
  for both. It writes no other source's entries, and an import never touches PM's. What can be picked and what the
  five moods are called is in three tables of its own, `mood_groups`, `mood_activities` and `mood_words`. An entry
  holds the id of what was picked and never its name, and what some day has can't be deleted, only hidden, so no
  change to the list changes a day gone by. The day is the one the person's clock showed, kept in words and never
  moved by a time zone. Only the main window writes (`commands/mood_diary.rs`),
  and the window of the daily question, which can answer with one of the five steps for the one day PM asks about
  (`commands/mood_reminder.rs`); no mod, no model and no other app can. That question is a window of PM's own and never
  a notification, whose text the system and other programs could read, and it isn't asked while PM is locked.
- **A file is read here, and only after a look.** `health/files/` reads the exports of Strava, Whoop, Google Fit,
  Fitbit and Daylio on this computer, with no network. It opens the tables it knows by their first lines and nothing else: no
  recording with a route, no journal. Choosing files keeps nothing until the person has seen what is in them. PM
  has no live link to Strava or Whoop, because their rules for apps allow none that keeps what it reads.
- **The file itself is kept only when that is ticked, and never as it is.** Off at first (`health/kept.rs`). A kept
  file lies with the copies of cloud files and is sealed as they are, in every vault, with a key that is in the store
  and nowhere else (I-53). It is whole, so it can hold routes and notes that PM's tables don't: nothing reads it but
  `health/files/`, when the person asks for it again. Every backup has it, since it may be the last one there is
  (`strip::Keeps`), no export does, and it goes when the person deletes it or that service's data.
- **Nothing private that wasn't asked for.** There is no field for a route, a place, a heart trace, a cycle, a
  symptom or a note in the tables for figures, so a source that brings one loses it on the way in. PM asks Google for three permissions, all
  of them read-only (`google::health_scopes`), and a test names them.
- **Moods stay where they are.** An entry of `health/moods.rs` has the person's own word for the mood, the step from
  1 to 5 they said it is, their activities and their note, and when PM first had it beside when it was felt. The
  page that draws the health figures, below, gets them too, with the notes. No other mod and
  no other device does. They are never documents, so no search and no chat finds one. The assistant sees them on a yes
  of their own (`HealthYes::moods`), which only the yes to the figures makes possible and which goes with it. Then
  `assistant/mood_found.rs` tells the same readers the name, the step and the activities, for a question about them in
  Focus and nothing else, and never what the person wrote. The Calendar tab colours its
  days by the average of their moods once that is ticked in it, and gets a day and its average, nothing else
  (`moods::by_day`). They are in every backup and in the export. PM gives no score for how
  steady somebody's mood is, uses no medical words for it and scolds nobody.
- **PM only reads Google Health.** `health/google.rs` talks to one host, `health.googleapis.com`: `GET`s, and
  `dailyRollUp`, a question that needs a body. It signs in under a key of its own
  (`google_oauth_token_health::<address>`), never as a part of "Link everything at once", and the page says what
  PM reads and where it stays right above the button that opens Google's page, as Google's rules for health data
  ask.
- **Figures of two sources are never added up.** A day's figure is one source's and a run that two have is shown
  once (`health/together.rs`). The rows stay apart, so taking one source out leaves what the others said.
- **No figure reaches an error or a log.** What stopped a pass is a `Trouble`, whose words are fixed.
- **Three files hand it on, and a test in `health/mod.rs` counts them.** Nothing in `assistant/`, `llm_gateway/`,
  `mods/` or `mcp` reads `crate::health` but `mods/api/health_calls.rs`, which answers `health.read`, and
  `assistant/health_found.rs` and `assistant/mood_found.rs`, for the moods.
- **One page gets it.** Only a mod Atlas made and signed may ask, it may hold nothing beside it but `storage`,
  `ui.tab` and `trips.read`, below (`package::BESIDE_HEALTH_READ`), and the person grants it. So the page that draws
  the figures has no way to send them on. It is told the kind of source, never the account, and `health.changed` says
  only that something changed.
- **The trips come to the figures, never the figures to the trips.** Travel leaves the days and the main towns of the
  person's trips (`trips.share`), without an exact place and without the days at home, and the page above may read
  them (`trips.read`, `mods/api/trip_calls.rs`) once the person turns that on in it. The two are put together on that
  page and kept nowhere: the health tables have no place still, and what Travel left is one `cache` row of its own, in
  no backup, and gone when `trips.share` is taken away. The assistant reads it only to find which days "how did I
  sleep in Lisbon?" means (`assistant/trip_days.rs`): a model is told the trip's name and days, never which town a day
  was in. A mod that may leave trips can't read health, in any version, so nothing of it gets to Travel, which has an
  AI model and may save files.
- **A model gets it for a question about it, on two yeses.** `assistant/health_yes.rs` keeps them, off at first, for
  each computer (`location/opt_in.rs`): one for the assistant, which covers a model the person runs, and one for
  each company, Ollama's cloud included, by its tag or by what the server says of the model. `HealthYes::narrow`
  takes every other row out of the assistant's list **before** anything is read, and with none left the figures
  aren't read at all and the answer says so. The company that reads an answer aloud needs its yes too
  (`commands/assistant_focus.rs`, `Use`). Only a question typed or said in Focus can ask for them: no chat, no connected
  app, no web search, no daily plan. Such an exchange can't go on in a chat, and the record keeps no answer.
  Letting another reader in is a decision of its own, for each.
- **It goes one way between the person's own devices.** `linked/health.rs` hands a month from the phone that reads
  Health Connect to the computer it is linked with, encrypted for that one (I-56), unless the person turned that off
  on the Dev tab. Nothing goes back, and nothing a file or Google Health brought is sent.

---

### I-57 · What the assistant may read stands on one list, and a text is the person's own only where PM knows it — **Enforced**

- **One list.** `assistant/sources.rs` has an entry for each kind of thing a model is given of the person's: the
  yes it needs (`access::Area`) and the places it may be used in (a question in Focus, the plan for the day, a
  chat, a project's chat, another app). `gather`, `for_chat` and `for_app` read by it, and `sources::only`, the
  last step before a text is made, drops what isn't on it for that place. A kind without an entry doesn't compile.
- **New data is a decision.** A test fails for a database table that says neither which kind reads it nor why the
  assistant has no use for it or mustn't have it. Another test holds what each place read when the list was made:
  a line changed there lets a place see more or less, and is the person's to decide.
- **Who wrote it is data** (`written_by.rs`): the person, an AI, somebody else, or not known. PM's code sets it,
  never a model and never the text. An answer saved from a chat is an AI's, and stays so through an edit, a copy
  and a Rebuild. Every prompt that holds a document's text or its name says when the person didn't write it.
- **Not known is the answer to every doubt.** A missing or unreadable mark never reads as the person's own words. A
  vault file's header can say that a text isn't the person's, and can't say that it is, because any program can
  write one. Nothing sets "the person" yet: a note can be pasted.

**Why.** PM's own AI text, saved and found again, would come back to a model as something the person said. And a
source added by hand in several places is one day added to a place it was never meant for.

**Co-signers.** `assistant/{sources,access,gather,for_chat,for_app,focus}.rs`, `written_by.rs`,
`retrieval::grounding_sources`, `ingest.rs` (the header), `versions::absorb`, `mods/api/search_calls.rs`
(`writtenBy`).

### I-58 · Before PM changes what it stores because something other than the person's hand says so, it asks in one way, and the prompt is PM's own — **Enforced**

(Atlas, 01-01-2027.) Plain text could be misread, and anything can write plain text. So a change is asked about, or
said to be done, in one shape that nothing else has.

- **One component.** `components/assistant/ChangePrompt.tsx`, in the frame of `ChangeFrame.tsx`: under the Focus box, in the
  small briefing window, with the day's plan, in a chat, in Teach and in Settings. It is told apart by its shape
  and its drawer, not by a colour alone, and the frame is used for nothing else. A new place mounts it; it builds no
  yes of its own. A test reads the sources for who can say yes, and another draws the same change in Focus, in
  Teach and in a chat and compares them.
- **PM's words.** What would change, the old side beside the new one, is made by PM from the stored values (I-46). A
  model's or an app's text stands there only as the reason, in quotes and with whose it is, and as plain text.
- **Nothing before the press.** The keyboard is never put on Yes, Enter held down is no answer, and neither is the second
  half of a double click. A screen reader is told when one comes up. In a talk it is read out, and a spoken yes
  presses the same button. Afterwards it stands in the log with its undo.

What changes stored data, and how each asks:

| What | How |
|---|---|
| Whatever the assistant thinks of: tasks, milestones, reminders; a connected app's suggestion | The prompt (`changes::propose`, `left_by_app`) |
| What PM may remember: from another AI's memory, the old profile, and what it isn't sure of in a chat or the Focus box | The prompt (`changes::suggest`, `changes::notice`, `assistant/memories.rs`). `preferences` holds only what the person wrote or said yes to, and a test lists who writes it |
| Something new the person typed about themselves, in Focus as an order to remember, or in a chat or the Focus box where PM is sure of it (I-61) | At once; the prompt says it is saved, with Undo and "That isn't about me", and stands where it was typed and in Teach until the person puts it away, for 14 days at most |
| Something that goes against what PM remembers, from anywhere | The prompt, every time, with the old beside the new. The old one holds until the yes, and is kept with its dates after it |
| "… is done" about a reminder, in Focus | The prompt |
| A line in Focus about the calendar | The same frame, then the Calendar's own editor, which writes (I-22) |
| What the person does in a form, a list or a menu: tasks, the calendar, mail and its rules, tags, projects, people, filing in Review | No prompt: they see what they do |
| A project, a tag, a person or a pile of mail PM proposes in the list that is there for it | That list's own yes, one for each; nothing before it |
| One small change of a task, in the person's own words, after "Don't ask again" (I-46) | At once; the prompt says it is done, with Undo |
| New entries of a document that files itself, changes by an app with a tick (I-39), a mail rule (I-47) | At once, because the person set it up; each in its own list |

**Co-signers.** `assistant/memories_tests.rs`, `components/assistant/{onePrompt,ChangePrompt}.test.tsx`. A new thing that changes stored data
gets a row here.

### I-60 · The person's own places are PM's to keep, and a position of theirs goes to the map alone — **Enforced**

Home, work and the other places the person gave a name are one list in the database, and `your_places.rs` is the only
code that reads or changes it (#1707). No mod, Travel included, keeps the list for PM.

- **The person puts each on it**, in PM's main window. PM says what it found before anything is kept. A mod of Atlas's
  that read somebody's files may offer places (`places.offer`), which opens PM's own window and keeps nothing: the
  person ticks the ones PM should know and names them there, none is ticked for them, and the mod is never told which,
  nor what PM had already. A row that came from elsewhere counts only once they said yes to it (`confirmed`).
- **The town unless they ask for more.** "Keep the exact spot" is on for a home and a place of work, which are no use
  without it, and off for every other, and then PM keeps the middle of the town and drops the rest before it is stored.
  `exact` says which it is, and nothing shows a town or a postcode as if it were the spot.
- **Finding one asks nobody online**: it is looked up in the lists on this computer (I-44).
- **PM's page is told the town and how exact it is, never the position.** One thing gets positions: a mod of Atlas's
  that holds `places.read`, granted by the person (World Map). It can have no internet, no AI and no way to change or
  save anything elsewhere beside it (`BESIDE_PLACES_READ`, held for its later versions too), and while it shows them
  the map is streamed no nearer than a town (I-44).
- **It is one person's.** Every command but the one that asks for the list is the vault owner's, and who joined a
  shared vault is told only that the list isn't theirs: none in Teach, none on a map, and none can be added
  (`owns_vault`, which falls open where no owner is recorded, I-20). That is what PM shows, not encryption: who can
  open the vault holds the key to its store, and SECURITY.md says so.
- **No model is given any of it**, a name neither: the table has no kind in `assistant/sources.rs` (I-57), and the MCP
  server has no tool for it. The assistant may learn names one day, by a yes of its own, and never a position.
- **No error, log line or panic says a name, an address or a position.** The types that hold one can't be printed.

**Why.** The list says where the person sleeps and when nobody is there. It is worth having only if adding to it
tells nobody.

**Co-signers.** `your_places.rs`, `commands/your_places.rs`, `mods/api/own_place_calls.rs`, `OfferPlacesWindow.tsx`, `people/address_text.rs`,
`map_data/geo.rs`, `mods/package.rs`, `scripts/{pack-mod,check-mods}.mjs`, `SYNC-SET.md`. A test reads the source and
fails when another file names the list.

### I-61 · What PM remembers is what the person said of themselves, and they can see it, change it and have it gone — **Enforced**

(Atlas, 01-01-2027.) A memory is one short line in `preferences` that a person can read: a preference, a fact, a
decision or a plan. It carries who said it, from and until when it holds, whom it is about and the message it was
said in. Teach lists all of them. It is never a model's weights, and never an instruction to one.

- **Only the person's own words.** A mail they received, a file, a web page, pasted text and another app's log never
  become a memory, whatever they say. Nothing that reads those may reach `assistant/memories.rs`.
- **The source is a fixed list** (`preferences::SOURCES`): `user`, `chat`, `imported`, `inferred`. One that is missing
  or not on it is refused, by the code and by the table, and the query for a prompt names the sources it trusts
  (`trusted`) rather than those it doesn't.
- **What they typed in Focus is used at once**, in their own words: where a model put it in others, the line itself is
  kept. What was heard and not typed waits for a yes, and silence isn't one.
- **What PM notices by itself is a whole sentence of theirs** (#1715, `assistant/noticed.rs`, `chat_prefs.rs`). Once a
  conversation has been quiet for ten minutes, its new lines are read, each once, and only the person's side. PM's code
  cuts them into sentences, leaves out questions, quotes, code and pasted letters, and numbers the rest. A model only
  says what each number is; it can add no word. It is kept at once only where a second answer agrees, nothing in
  the code finds it doubtful (a story or a joke before it, a plan something follows on, a liking behind a remark,
  which may be irony, an end whose day the sentence doesn't name, a very long message, a colon that hands over), it goes against nothing PM holds, and the model told PM's own control sentences, which are plainly
  no notes, from real ones in that same request. Everything else is asked about or left out. A wrong memory is worse
  than a missed one, so a new rule here may turn a "kept" into an "asked" and never the other way without a trial on
  `noticed_talks.json`.
- **Chats are read by the Background model, the Focus box by the assistant's own only,** because the two may belong to
  different companies. Of Focus PM reads only what it knows was typed: nothing said aloud, and nothing about health
  figures. A chat made from Focus counts as read.
- **Against something PM holds it asks, every time** (`assistant/against.rs`). A model only says which one a line goes
  against; the yes is the person's. Where that can't be asked, PM asks the person. The old one ends the day before
  the new one begins, and an undo gives it its end back.
- **Somebody is a contact, never only a name.** PM's code looks for the name (`people::for_assistant::about_whom`).
  Where two contacts have it, there is no yes before the person says which. The link follows a merge and its undo.
- **Deleting is real.** The memory goes, and with it what the log and the waiting list said of it. No message is read
  twice, so PM doesn't learn it from there again. What the person said no to is kept as a no, which is what keeps it
  away.
- **A memory outlives the chat it was said in**, without the link. PM says how many there are before a chat is
  deleted, and deletes them with it when the person ticks that.

**Co-signers.** `preferences.rs`, `assistant/{memories,against,changes,noticed}.rs`, `chat_prefs.rs`,
`assistant/memories_tests.rs`, which lists who may write the table. A new way in names its source, and adds itself to
both lists.

## 6. Build tooling and dependencies

### I-18 · `scripts/` is zero-dependency, and each exception is a recorded decision — **Enforced**

Every file under `scripts/` imports Node built-ins (`node:*`) and repo-relative paths only. A
third-party package is allowed only as a named exception: an entry in `ALLOWED` in
`scripts/check-script-deps.mjs` giving the file, the specifier and the reason, with the package a
**devDependency** at an **exact** version. `just script-deps` fails on an unlisted import, on an
exception nothing imports any more, and on an exception that has drifted to a range pin or into
`dependencies`.

The exact-version half has one documented escape hatch: an entry may set **`pinExempt`**, whose
value is the written reason the exact-pin rule does not apply to that package. The gate rejects an
exemption with no real reason, so waiving the pin costs the same sentence that adding the package
did. Nothing waives the `devDependency` half.

**Why.** Two reasons, and the first is not a matter of taste. Six of these scripts are PR gates that
run in pr.yml's `hygiene` job, and that job has **no `npm ci` step** — there is no `node_modules` on
that runner. A gate that imported a package would work perfectly on the maintainer's machine and
die only in CI. The second reason is that a build script is the easiest place for a dependency to
arrive unnoticed: nothing about it looks like a product decision. The rule is not "never" — two
exceptions are live and justified (`@huggingface/gguf`, for reading MoE expert counts out of a
binary GGUF header; and `vitest`, the repo's existing test runner, reached by a `scripts/` test the
same way every other test reaches it, and the one entry carrying a `pinExempt` reason) — it is that
adding one means editing a file that states the bar.

**Co-signers.** A PR that adds an import to `scripts/` either keeps it inside `node:*` or adds the
`ALLOWED` entry in the same PR, with the reason written where the next person will read it. A PR
that removes the last use of an allowed package drops its entry too. Loosening the pin is provided
for, but never silently — it takes a `pinExempt` reason in the same entry. Moving the package to
`dependencies` is a change to this invariant and needs its own argument.
