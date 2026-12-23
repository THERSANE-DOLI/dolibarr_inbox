# Leaves without out of office

Since 1.189.0, when the module Leave requests of Dolibarr is enabled, Inbox compares the approved leaves of each user
with the automatic answers of his personal mailbox, and tells him in the bell what is missing. Nothing is ever turned
on or off by itself.

## What is told

| Alert | When |
|---|---|
| Leave without automatic answer | A working day of an approved leave is answered neither by the out of office of the mailbox nor by a [common out of office](common-out-of-office.md). Only the days left are told |
| Leave cancelled or moved | The out of office of the mailbox still answers at the dates of a leave that is no longer approved there |

Three reminders at most for a leave: a week before (or at the approval, when it comes later), the last working day
before, and the first morning. A new one takes the place of the previous one, and it leaves the bell once the answer is
planned.

Week-ends and public holidays are not told, they are counted as in Leave requests. A half day is a day at work: a leave
of half a day tells nothing. A common out of office that a mail server refuses does not count as an answer.

## Who is told

- The owner of a personal mailbox, active and with Sieve. Never the other managers of the mailbox, nor the administrators:
  a leave is private.
- Only for leaves **approved**. A request waiting for its approval tells nothing.

## What he can do

The notification opens the section « Out of office » of the mailbox:

- « Prepare the answer » fills in the dates, and a message when there is none. He reads it, then turns it on.
- « Not needed for this leave » stops the reminders of this leave.
- « Turn the answer off » or « Keep it », for a leave cancelled.

The out of office must be set from Inbox to be seen: one set in another tool on the mail server is not known, use « Not
needed ».

## How it runs

A leave approved, changed or cancelled is compared at once. The scheduled job « Inbox: approved leaves without out of
office » makes the other reminders early in the morning: it needs the scheduled jobs of Dolibarr. Leaves imported or
changed directly in the database are seen by this job only.
