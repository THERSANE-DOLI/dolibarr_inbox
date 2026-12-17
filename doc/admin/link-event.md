# Events of the links

Version 1.182.0. Off by default.

When a user links an email to a record (invoice, ticket, third party...) or unlinks it, an event is written in the
agenda of this record: « Email linked: ... » or « Email unlinked: ... », in the name of the user. Once an email is
unlinked, this event is the only trace of who did it and when.

## The setting

In the application, Settings > General > Defaults (managers of the mailboxes): « Write an event on the record when a
user links or unlinks an email » (constant `INBOX_LINK_EVENT`, one value per entity). The Events/Agenda module must
be enabled.

It is off by default because the event goes out of the mailbox: it carries the subject, the sender, the date and the
Message-ID of the email, and it is read by everyone who sees the events of the record, even without access to the
mailbox. Turn it on when this is accepted.

## What writes an event

| Gesture | Event |
| --- | --- |
| Link an email, with or without the other emails of its conversation | One, with the number of other emails |
| Unlink an email or a whole conversation | One, with the number of other emails |
| « Undo » after an unlinking | One: the emails are linked again |
| An email already linked to the record | None |
| A new email of the conversation that takes the links of the others | None |
| Detach an email from its conversation, separate conversations | None |
| A record created from an email, an email sent and recorded on a record, an attachment put in its documents | None: not the gesture « Link » |
| A link made by a module, or asked by the page of a module opened in a window of Inbox; an email forgotten after it left the server | None |

Nothing is written for an email that is in a mailbox protected with its content, nor on an event of the agenda.

The event is an automatic one (type `AC_OTH_AUTO`): it is on the record and on its third party, never in
the agenda panel of Inbox. Deleting it does not change the link.

## For the developers

The codes are `AC_INBOX_LINK` and `AC_INBOX_UNLINK` (class `InboxLinkEvent`, called by `ajax/dolibarr.php` only). The
triggers `INBOX_LINK_CREATE` and `INBOX_LINK_DELETE` are called for each link as before, with or without this setting.

The Message-ID is in the note and not in the field `email_msgid` of the event: an event with this field says that the
email left from here, and Inbox relies on it to recognise the delivery reports of emails written in our name by someone
else.
