# Inbox application

`index.php` opens the application (right « Use the webmail »): Settings > Mailboxes (right « Manage the mailboxes »),
General, My account.

Cache: the raw mails read in the mailboxes are kept in `documents/inbox/raw/` (30 days by default, purged every night).
This directory can be emptied at any time: a missing mail is read again on the mail server when needed. It holds a
README.txt saying so.

## Entry Inbox of the top menu (1.174.0)

A plain click on the entry Inbox of the top menu of Dolibarr (or on the envelope of the top bar) opens Inbox in a window
of its own, and the next clicks bring that window forward instead of opening another one. Ctrl+click, Shift+click or a
middle click keep the usual behaviour of the browser.

- **Where**: My account > Display > « Open Inbox from the menu of Dolibarr » (`menu_open`):
  - « In the application if it is installed, else in a window of its own » (default): the setting belongs to the user,
    the installation to each browser, so each computer gets what it has;
  - « Always in a window of its own »: a pop-up window of the browser, no tabs, no bookmarks, only a small address
    bar that no page can take away. It keeps its size and place (localStorage `inbox-window:main`), centred the first
    time;
  - « In a tab ».
  On a phone: a tab. Read by the pages of Dolibarr loaded after the change. Under the setting, the state of this
  browser: application installed or not, with « Install » when the browser offers it.
- **Pop-up windows blocked** for the site: a tab, else Inbox in the page. The window is opened during the click of the
  user, which the browsers allow.
- **Pages of Dolibarr from the window of its own** (« Back to Dolibarr », a card): they open in the browser, never over
  Inbox. The installation of the application is offered once there (« Install »), when the browser allows it.

- **Window or tab opened from the menu**: found again by its name and shown as it was left (not loaded again), from any page of
  Dolibarr opened in the same window of tabs.
- **Tab opened another way** (by hand, a bookmark, another window of the browser): the browser never lets a page show a
  tab it did not open. The page says that Inbox is already open; the title of that tab blinks until it is seen.
- **Tab found but not shown**: the browser may refuse to bring it forward without a word (tab in another window of the
  browser, window manager of the system). Still hidden a moment after the click, it is said the same way.
- **Second click within 3 seconds**: the user does not see Inbox come; the page says where it is, whatever the case.
- The dialog offers « Open here » (Inbox in the current page) and « Open another tab ».
- **Installed application** (Chrome, Edge), open or not, setting « In the application… »: the click is left to the
  browser, never a window of its own.
  The pages of Inbox mark in the browser that the application is installed (its window when it runs, the others with
  `getInstalledRelatedApps`, manifest `related_applications`; the mark is taken back after an uninstallation when the
  browser can tell). Turn on « Open supported links » in the settings of the application (menu ⋮ of its window, App
  info, or `chrome://app-settings`): Chrome then brings the open window forward, or launches it (its manifest says
  `launch_handler: focus-existing`). Without it, Inbox opens in a tab, which says once how to turn it on.
- **Tab or window asked while the application is installed**: an empty tab or window is opened, then Inbox is loaded
  in it by script, with `open=tab|window` in the address (taken out at once). Chrome may still send it to the
  application when « Open supported links » is on: a page can neither read nor change that option. The application
  then says once why it came and the two ways out (turn the option off in `chrome://app-settings`, or choose the
  application in My account); the setting page says it too.
- Pop-up windows refused by the browser: Inbox opens in the page, as before.

## Windows of their own (1.148.0)

Ctrl+click (Cmd on a Mac) or middle click opens a browser window of its own, without tabs nor menu, in a browser tab
as in the installed application. A plain click keeps everything in the page.

- **Attachment**: a PDF or a picture shown by the browser; an office document or any file another module can show
  (« Open with… »), shown by the first such viewer. What Inbox alone shows (text, CSV, zip, attached email) stays in
  its preview. The antivirus first: a file not scanned or infected opens in the preview, which says why. The button
  ⧉ of the preview does the same, then closes the preview. Never a download: only the Download button downloads.
- **Writing**: « New mail », « Reply », « Reply all », « Forward » and the other ways to write from the menu ⋯
  (`index.php?window=compose&mode=reply&mail=<row>`). The window holds the writing alone (no rail, never the leader
  tab: it neither synchronises nor refreshes), closes after the sending once its bar is done (« Undo » brings the
  writing back in it), and asks the browser to confirm when it is closed with text not saved.
- **⧉ of a writing**: the writing in progress moves to a window of its own, with its recipients, its text and its
  attachments (same writing on the server). The page and the window talk through a `BroadcastChannel`: nothing of the
  mail is written in the browser. Without an answer of the window in 8 seconds, the writing stays in the page.
- Size and place of the last window of each kind kept by the browser (localStorage `inbox-window:compose`); centred
  the first time. A window blocked by the browser is said (allow the pop-up windows for the site); the attachment
  then opens in the preview, the writing in the page. On a phone: as a click.

## Windows snapped to the edges (1.151.0)

The windows of the page (preview of an attachment, source of an email, window of a module, writing) move by their
title bar as before, and now snap to the edges of the screen, as in Windows or Ubuntu:

- dragged against the **left** or **right** edge: the half of the screen, whole height (over the rail);
- dragged against the **top** edge: the whole screen, the rail kept seen (same as the Maximize button and a double click
  on the bar);
- a translucent zone shows where the window goes before the release; brought back to the middle, nothing changes.

A snapped or maximized window stays movable and resizable: dragged by its bar, it takes back its size of before under
the pointer; resized by an edge, it keeps the size given. The Maximize button becomes « Restore the size ». The size
kept for the next window of the same kind is the one of before the snapping. A writing maximized from the row at the
bottom right goes back to it. On a phone and in a window of its own, nothing changes (whole screen).

## Several entities (multicompany)

- The mailboxes belong to one entity: Inbox shows the mailboxes of the entity the user is on in Dolibarr, and every
  call checks the rights in that entity. The same address may be a mailbox in two entities, each with its accesses.
- The entity is the one of the session of Dolibarr. Chosen again in another tab while Inbox is open, the mailboxes
  shown are no longer the ones of the session: Inbox notices it at its next call, reads and writes nothing more, stops
  its quick refresh, and asks to be reloaded (dialog that cannot be closed). After the reload, the mailboxes of the new
  entity are shown; to go back, choose the previous entity in Dolibarr and reload.
- The tabs of two entities never share their coordination (channel, leader tab, what the browser keeps).
- The personal settings of a user (display, sorting...) are common to all the entities.

## Buttons of « Create from this mail » (1.161.0)

The dialog « Create » of the Dolibarr panel shows its buttons in titled groups: Contacts, Sales, Purchases, Follow-up,
Others. Other modules may add their own buttons (another way to create a proposal, for example) and take away buttons,
mailbox by mailbox. Settings > the mailbox > Reception > « Buttons of Create » lists the buttons of the mailbox: shown,
or removed with the name of the module that removed it. The administrator of inbox may keep a removed button in a
mailbox (« Keep this button »), or let the removal apply again; each change is written in the journal of the mailbox.

## Attachments of Outlook in rich text (winmail.dat, 1.180.0)

Outlook and Exchange set to « Rich text » send the attachments packed in one file, `winmail.dat` (TNEF), that no other
mail program opens. Inbox takes the files out and shows them in place of it, each one marked « from winmail.dat ».

- They are attachments of a mail from outside like any other: antivirus, warnings (program, double extension, hidden
  character), preview rules, Download and the record into Dolibarr. Nothing in the container is trusted more.
- Only the files and the HTML body are read: the sender, subject and dates written inside the container are ignored,
  the mail keeps its own headers.
- The text part of such a mail shows « [cid:image003.png@...] » where the logos of the signature were: when the mail
  has no HTML part of its own, the HTML body of the container is shown instead, cleaned as any HTML body (scripts,
  remote pictures, links). Its pictures are hidden from the attachments, as the pictures of any body.
- A `winmail.dat` holding no file (body in rich text only) stays as it is.

## Unread only, from the order of the list (1.184.0)

The menu of the order of the list (the words of the order above the list, « Newest first » or the order chosen, and
the menu ⋯ of the list) ends with « Unread only »: one click shows only the unread emails, another click shows them
all again.

- It is the filter « Unread » of the search panel: its pill is shown in the search field, its cross takes it off, and
  it stays on from one folder to the other, as the other filters of the search.
- Not offered in the view Unread, which holds the unread emails only.
