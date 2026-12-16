<?php
/* Copyright (C) 2026 THERSANE www.thersane.fr
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * \file    inbox/class/inboxlinkevent.class.php
 * \ingroup inbox
 * \brief   A mail linked to a piece by a user, or unlinked, told in the events of this piece (1.182.0)
 */

require_once __DIR__.'/inboxagenda.class.php';
require_once __DIR__.'/inboxelements.class.php';
require_once __DIR__.'/inboxmailref.class.php';

/**
 * The link itself goes when a mail is unlinked: who did it, and when, is nowhere else. Off by default, as the event
 * carries the subject and the sender of the mail, read by who sees the piece without access to the mailbox.
 *
 * Only the gestures « link » and « unlink » of a user (ajax/dolibarr.php), one event per piece whatever the number of
 * mails: never the links that follow a conversation, the ones of a module nor the ones of a creation or of a sending
 * recorded, that have their own event. The triggers INBOX_LINK_CREATE / INBOX_LINK_DELETE are not changed.
 */
class InboxLinkEvent
{
	/** Setting of the instance */
	const SETTING = 'INBOX_LINK_EVENT';

	/** Codes of the events, automatic ones for the agenda (type AC_OTH_AUTO) */
	const LINKED = 'AC_INBOX_LINK';
	const UNLINKED = 'AC_INBOX_UNLINK';

	/** @var DoliDB */
	protected $db;

	/**
	 * @param DoliDB $db Database handler
	 */
	public function __construct(DoliDB $db)
	{
		$this->db = $db;
	}

	/**
	 * @return bool The events are asked, and the agenda is there to keep them
	 */
	public static function enabled()
	{
		return getDolGlobalInt(self::SETTING) === 1 && isModEnabled('agenda');
	}

	/**
	 * Links as they are before a removal, for unlinked()
	 *
	 * @param int[] $ids Links
	 * @return array<int,array{mailref:int,type:string,element:int}> By link, in the order asked
	 */
	public function linksOf(array $ids)
	{
		$ids = array_filter(array_map('intval', $ids));
		if (!$ids || !self::enabled()) {
			return array();
		}
		$rows = $this->db->getRows("SELECT rowid, fk_mailref, element_type, fk_element FROM ".$this->db->prefix()."inbox_link WHERE rowid IN (".implode(',', $ids).") LIMIT ".count($ids));
		$found = array();
		foreach (is_array($rows) ? $rows : array() as $r) {
			$found[(int) $r->rowid] = array('mailref' => (int) $r->fk_mailref, 'type' => (string) $r->element_type, 'element' => (int) $r->fk_element);
		}
		$out = array();
		foreach ($ids as $id) {
			if (isset($found[$id])) {
				$out[$id] = $found[$id];
			}
		}

		return $out;
	}

	/**
	 * A user linked a mail to a piece
	 *
	 * @param User   $user      Author
	 * @param int    $mailrefId Mail linked
	 * @param string $type      Type of the piece
	 * @param int    $elementId Piece
	 * @param int    $others    Other mails linked by the same gesture
	 * @return int Event, 0 when there is none to write, < 0 KO
	 */
	public function linked(User $user, $mailrefId, $type, $elementId, $others = 0)
	{
		return $this->write($user, self::LINKED, array((int) $mailrefId), (string) $type, (int) $elementId, (int) $others);
	}

	/**
	 * A user unlinked mails: one event per piece
	 *
	 * @param User                                                  $user  Author
	 * @param array<int,array{mailref:int,type:string,element:int}> $links Links removed (linksOf())
	 * @return int Events written
	 */
	public function unlinked(User $user, array $links)
	{
		$pieces = array();
		foreach ($links as $l) {
			$pieces[$l['type'].':'.$l['element']][] = $l;
		}
		$n = 0;
		foreach ($pieces as $mails) {
			if ($this->write($user, self::UNLINKED, array_column($mails, 'mailref'), $mails[0]['type'], $mails[0]['element'], count($mails) - 1) > 0) {
				$n++;
			}
		}

		return $n;
	}

	/**
	 * The event on the piece (and its thirdparty), named after the first mail
	 *
	 * @param User   $user      Author
	 * @param string $code      LINKED or UNLINKED
	 * @param int[]  $mailrefs  Mails
	 * @param string $type      Type of the piece
	 * @param int    $elementId Piece
	 * @param int    $others    Other mails of the same gesture
	 * @return int Event, 0 when there is none to write, < 0 KO
	 */
	protected function write(User $user, $code, array $mailrefs, $type, $elementId, $others)
	{
		global $langs;

		// An event of the agenda has no events of its own
		if (!self::enabled() || $type === 'action' || !InboxElements::enabled($type)) {
			return 0;
		}
		foreach ($mailrefs as $mailrefId) {
			if ($this->isProtected($mailrefId)) {
				return 0;
			}
		}
		$mail = $this->db->getRow("SELECT message_id, subject, from_email, date_mail FROM ".$this->db->prefix()."inbox_mailref WHERE rowid = ".((int) $mailrefs[0]));
		if (!is_object($mail)) {
			return 0;
		}
		require_once DOL_DOCUMENT_ROOT.'/comm/action/class/actioncomm.class.php';
		$langs->load('inbox@inbox');
		$note = array();
		if ((string) $mail->from_email !== '') {
			$note[] = $langs->transnoentities('InboxEventLinkFrom', (string) $mail->from_email);
		}
		if ($mail->date_mail) {
			$note[] = $langs->transnoentities('InboxEventLinkDate', dol_print_date($this->db->jdate($mail->date_mail), 'dayhour'));
		}
		if ($others > 0) {
			$note[] = $langs->transnoentities($others === 1 ? 'InboxEventLinkOther' : 'InboxEventLinkOthers', $others);
		}
		// In the note, never in email_msgid: an event with the Message-ID of a mail says that this mail left from here
		// (InboxBounce::sentHere()), that is false for a mail received. A mail without Message-ID has a key of inbox only
		if (strpos((string) $mail->message_id, 'fp:') !== 0) {
			$note[] = $langs->transnoentities('InboxEventLinkMessageId', (string) $mail->message_id);
		}

		$event = new ActionComm($this->db);
		$event->type_code = 'AC_OTH_AUTO';
		$event->code = $code;
		$event->label = InboxAgenda::field($langs->transnoentities($code === self::LINKED ? 'InboxEventMailLinked' : 'InboxEventMailUnlinked', (string) $mail->subject));
		$event->note_private = InboxAgenda::note(implode("\n", $note));
		$event->datep = dol_now();
		$event->datef = dol_now();
		$event->percentage = -1;
		$event->userownerid = (int) $user->id;
		$event->socid = (new InboxElements($this->db))->socOf($type, $elementId);
		if ($type === 'contact') {
			$event->contact_id = $elementId;
		} elseif ($type !== 'societe') {
			$event->elementtype = InboxElements::types()[$type]['element'] ?? $type;
			$event->fk_element = $elementId;
			if ($type === 'project') {
				// The tab of a project reads its events by this field
				$event->fk_project = $elementId;
			}
		}
		$id = $event->create($user);
		if ($id <= 0) {
			dol_syslog(__METHOD__.' '.$type.' '.$elementId.' '.$event->error, LOG_WARNING);
			return -1;
		}

		return (int) $id;
	}

	/**
	 * A copy of the mail is in a mailbox protected with its content (1.89.0): nothing of it is kept in Dolibarr
	 *
	 * @param int $mailrefId Mail
	 * @return bool
	 */
	protected function isProtected($mailrefId)
	{
		$p = $this->db->prefix();
		$accounts = array_column((new InboxMailRef($this->db))->copies((int) $mailrefId), 'account');
		$last = $this->db->getRow("SELECT last_account FROM ".$p."inbox_mailref WHERE rowid = ".((int) $mailrefId));
		if (is_object($last)) {
			$accounts[] = (int) $last->last_account;
		}
		$accounts = array_unique(array_filter(array_map('intval', $accounts)));

		return $accounts && is_object($this->db->getRow("SELECT rowid FROM ".$p."inbox_account WHERE rowid IN (".implode(',', $accounts).") AND protected = 1 AND protect_level = 'content'"));
	}
}
