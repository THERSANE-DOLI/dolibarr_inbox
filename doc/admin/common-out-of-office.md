# Common out of office

Since 1.187.0, one automatic answer can be written once for several mailboxes: yearly closing, long weekend,
stocktaking. For the leave of one person, the section « Out of office » of the mailbox is enough.

## Who

The right « Manage the common out of office » opens Settings > Common out of office. It is given to nobody by default.
It allows writing this answer on any active mailbox of the entity, and shows the name and the address of all of them. It
gives no access to their mails, rules, settings or own out of office.

A manager of a mailbox needs no right to take it out: section « Out of office » of the mailbox, « Take this mailbox
out ». Only a manager of the mailbox can put it back. The owner of a personal mailbox is told in the bell when it is
put in.

## One for next year

« Duplicate », at the top of a common out of office, opens a new one with its message and its mailboxes, without dates.
Nothing is saved nor turned on before the new dates are given and checked.

## Several languages

« Add a language » writes the message in up to five languages (since 1.188.0). They are sent in the same mail, one under
the other, each under its own name (Français, English...). A mail server cannot tell the language of a sender, so none is
chosen for them. The subject is the same for all: write it short, or in two languages.

## Message, variables and signature

Since 1.190.0 the message has a layout, here and in the out of office of a mailbox. It is sent as HTML and as text.

- « Signature of the mailbox » puts `__INBOX_SIGNATURE__`: each mailbox sends the signature of its default identity. In
  several languages, it is put once, at the end. A mailbox without signature sends the message without it.
- Variables of the identity, of the company and of the other modules can be used. Those of a user, of a customer, and the
  date of the day are refused: the mail server answers alone, with a text prepared beforehand.
- In a signature, the variables of a user are left empty. The check before turning on names these mailboxes.
- A signature changed is written again by the scheduled job « Synchronisation ». Those who already had the answer do not
  get it twice.
- Subject left empty: « Re: » and the subject of the mail received. Filled in: the subject received is added after it.
- The message made for a mailbox is limited to 500 KB, its pictures and those of the signature included.

The check shows the message as each mailbox picked sends it, its signature included, even for a mailbox the user cannot
read: anyone it writes to sees this signature.

A message written before 1.190.0 is sent as a plain text until it is saved again.

## How it answers

The answer is written in the Sieve script of each mailbox, after its own out of office:

- the out of office of the mailbox answers first, and is never changed; the common one answers the other days;
- never to the mailing lists, automatic mails, noreply addresses and blocked senders;
- correcting the message does not send it again to those who already had it;
- the count « one answer per sender » is kept by each mailbox: someone who writes to three mailboxes gets three answers;
- the first and the last day are those of the mail server, a few hours apart when it is in another time zone.

Two common out of office may be planned, not at the same dates on the same mailbox.

## States of a mailbox

When turned on, the page writes the mailboxes one by one. The scheduled job « Synchronisation » writes those that are
left when the page is closed, and tries the failures again every hour.

| State | Meaning |
|---|---|
| Ready | The server holds the answer and will send it on the dates |
| Waiting | To be written by the scheduled job |
| Script of another tool | The active script was not written by Inbox, was changed outside Inbox, or already answers by itself: left as it is. Decide in the rules of the mailbox |
| Impossible | No Sieve on the server, or no automatic answer (`vacation`) |
| Dates not supported | The server lacks `date` or `relational`: it would answer at once, so nothing is written |
| Protected | The password of the mailbox is not on the server: see below |
| Failed | The server did not answer or refused, its message is shown |
| Still answers | Turned off or taken out, but the server could not be reached: it answers until it is written, or until the last day |

## Protected mailboxes

The scheduled job cannot open them. Since 1.188.0 the answer is written, and taken off, when a user of level « Manage »
has the mailbox unlocked in Inbox: at once if the page is open (within 10 minutes), else the next time he opens it. Until
then the mailbox is shown as « Protected », or as « Still answers » after it is turned off.

Plan it early enough for one of the managers of each protected mailbox to open Inbox before the first day.

Everything is written in the journal of each mailbox.
