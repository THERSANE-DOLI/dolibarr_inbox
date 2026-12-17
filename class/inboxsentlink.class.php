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
 * \file    inbox/class/inboxsentlink.class.php
 * \ingroup inbox
 * \brief   A mail sent by Dolibarr from a piece (invoice, proposal, ticket...) is linked to this piece (1.183.0)
 */

require_once __DIR__.'/inboxelements.class.php';
require_once __DIR__.'/inboxlink.class.php';
require_once __DIR__.'/inboxmailref.class.php';

/**
 * Never a guess: Dolibarr itself says which piece the mail is sent from, and only the mails whose copy is in the Sent
 * folder of a mailbox (InboxDolibarrSent) are linked. Two sources, that complete each other:
 *
 * - the track id of the mail (« pro12 », « tic42 »), for the sendings without a trigger: answers and notifications of
 *   the tickets, reminders of the scheduled jobs;
 * - the trigger *_SENTBYMAIL, called after the sending with the piece itself: every card, and each piece of a mass
 *   sending, where a mail for several pieces has the track id of its thirdparty only.
 *
 * The answers of the correspondent follow by the conversation (InboxThreadLink::followNew()), as for a link made by hand.
 */
class InboxSentLink
{
	/** Origin of the links made by a sending of Dolibarr */
	const ORIGIN = 'dolibarr';

	/** Prefix of the track ids of the core => type of piece (the mass sending of the core shortens the supplier ones, and
	 * writes the name of the class for the types it has no prefix for: « expedition12 ») */
	const TRACKS = array('thi' => 'societe', 'ctc' => 'contact', 'pro' => 'propal', 'ord' => 'commande', 'inv' => 'facture', 'shi' => 'shipping', 'int' => 'fichinter',
		'proj' => 'project', 'tic' => 'ticket', 'spro' => 'supplier_proposal', 'spr' => 'supplier_proposal', 'sord' => 'order_supplier', 'sor' => 'order_supplier',
		'sinv' => 'invoice_supplier', 'sin' => 'invoice_supplier',
		'expedition' => 'shipping', 'fichinter' => 'fichinter', 'societe' => 'societe', 'projet' => 'project', 'ticket' => 'ticket');

	/** @var DoliDB */
	protected $db;

	/** @var array<string,array{account:int,subject:string,from:string,track:string}> Mails of this request whose copy is in Sent, by Message-ID */
	protected static $kept = array();

	/** @var array<string,string> Track id => Message-ID of the last mail of this request sent with it, when its copy is in Sent */
	protected static $tracks = array();

	/**
	 * @param DoliDB $db Database handler
	 */
	public function __construct(DoliDB $db)
	{
		$this->db = $db;
	}

	/**
	 * Forget the mails of the request (tests)
	 *
	 * @return void
	 */
	public static function reset()
	{
		self::$kept = array();
		self::$tracks = array();
	}

	/**
	 * A mail leaves: the previous one with the same track id is no longer the one a trigger speaks of, even when no
	 * copy of this one is kept
	 *
	 * @param CMailFile $mail Mail sent
	 * @return void
	 */
	public static function begin($mail)
	{
		unset(self::$tracks[(string) $mail->trackid]);
	}

	/**
	 * Type and record of a track id
	 *
	 * @param string $trackid Track id (« inv12 »)
	 * @return array{type:string,id:int}|null Null for what is not a piece of inbox (user, mass emailing...)
	 */
	public static function pieceOf($trackid)
	{
		if (!preg_match('/^([a-z]+)([1-9][0-9]*)$/', (string) $trackid, $m) || !isset(self::TRACKS[$m[1]])) {
			return null;
		}

		return array('type' => self::TRACKS[$m[1]], 'id' => (int) $m[2]);
	}

	/**
	 * The copy of a mail is in Sent: linked to the piece of its track id
	 *
	 * @param CMailFile $mail      Mail sent
	 * @param int       $accountId Mailbox that keeps the copy
	 * @return int Link, 0 when there is none to make (or not yet: the trigger says), < 0 KO
	 */
	public function kept($mail, $accountId)
	{
		$messageId = self::key((string) $mail->msgid);
		if ($messageId === '') {
			return 0;
		}
		self::$kept[$messageId] = array('account' => (int) $accountId, 'subject' => (string) $mail->subject, 'from' => InboxDolibarrSent::fromAddress((string) $mail->addr_from),
			'track' => (string) $mail->trackid);
		self::$tracks[(string) $mail->trackid] = $messageId;
		$piece = self::pieceOf((string) $mail->trackid);
		if ($piece === null) {
			return 0;
		}
		// The reminder of the supplier invoices of the core says « inv » too, with the id of a supplier invoice: without the
		// trigger of the card, the customer invoice is linked only when the mail is sent to its thirdparty
		if ($piece['type'] === 'facture' && !$this->sentToThirdparty($mail, $piece['id'])) {
			return 0;
		}

		return $this->link($messageId, $piece['type'], $piece['id']);
	}

	/**
	 * Trigger *_SENTBYMAIL: the piece itself, for the mail of this request it was sent with
	 *
	 * @param object $object Piece sent
	 * @return int Link, 0 when the mail has no copy in a mailbox, < 0 KO
	 */
	public function sentByMail($object)
	{
		$id = (int) ($object->id ?? 0);
		$type = self::typeOf($object);
		if ($id <= 0 || $type === '') {
			return 0;
		}
		// Never the property email_msgid: on a ticket, it may be the mail the ticket was made from
		$messageId = self::key((string) ($object->context['email_msgid'] ?? ''));
		if ($messageId === '') {
			// The mass sending of the core gives no Message-ID to its triggers: the mail of this request with the track id
			// of this piece, or of its thirdparty (one mail for several pieces)
			$soc = (int) ($object->socid ?? ($object->fk_soc ?? 0));
			foreach (self::$tracks as $track => $sent) {
				if (self::pieceOf($track) === array('type' => $type, 'id' => $id) || ($soc > 0 && $track === 'thi'.$soc)) {
					$messageId = $sent;
				}
			}
		}

		return isset(self::$kept[$messageId]) ? $this->link($messageId, $type, $id) : 0;
	}

	/**
	 * Type of piece of inbox of an object of Dolibarr, of the core or declared by a module
	 *
	 * @param object $object Object
	 * @return string '' when it is not one
	 */
	protected static function typeOf($object)
	{
		$element = (string) ($object->element ?? '');
		if ($element === '') {
			return '';
		}
		if (isset(InboxElements::TYPES[$element])) {
			return $element;
		}
		foreach (InboxElements::types() as $type => $def) {
			if (in_array((string) ($def['element'] ?? ''), array($element, $element.'@'.(string) ($object->module ?? '')), true)) {
				return (string) $type;
			}
		}

		return '';
	}

	/**
	 * The mail is linked to the piece: one that exists in this entity, and that the user who sends may read (a track id
	 * may come from the form of the sending)
	 *
	 * @param string $messageId Message-ID, key of self::$kept
	 * @param string $type      Type of piece
	 * @param int    $id        Record
	 * @return int Link, 0 when refused, < 0 KO
	 */
	protected function link($messageId, $type, $id)
	{
		global $user;

		if (!InboxElements::enabled($type) || !$this->exists($type, $id)) {
			return 0;
		}
		if ($user instanceof User && (int) $user->id > 0 && !InboxElements::canRead($user, $type, $id)) {
			return 0;
		}
		$sent = self::$kept[$messageId];
		$refs = new InboxMailRef($this->db);
		$mailref = $refs->fetchOrCreateByMessageId($messageId, array('subject' => $sent['subject'], 'from_email' => $sent['from'], 'date_mail' => dol_now(), 'origin' => self::ORIGIN,
			'last_account' => $sent['account']));
		if ($mailref <= 0) {
			dol_syslog(__METHOD__.' '.$refs->error, LOG_WARNING);
			return -1;
		}
		// Without user: the copy is not in the index yet, the rights on the piece are checked above
		$links = new InboxLink($this->db);
		$link = $links->link($mailref, $type, $id, null, self::ORIGIN);
		if ($link < 0) {
			dol_syslog(__METHOD__.' '.$type.' '.$id.' '.$links->error, LOG_WARNING);
		}

		return $link;
	}

	/**
	 * @param string $type Type of piece
	 * @param int    $id   Record
	 * @return bool The record exists in this entity
	 */
	protected function exists($type, $id)
	{
		$def = InboxElements::types()[$type];

		return is_object($this->db->getRow("SELECT ".($def['key'] ?? 'rowid')." FROM ".$this->db->prefix().$def['table']." WHERE ".($def['key'] ?? 'rowid')." = ".((int) $id)
			." AND entity IN (".getEntity($def['entity']).")"));
	}

	/**
	 * A recipient of the mail is the thirdparty of a customer invoice, or one of its contacts
	 *
	 * @param CMailFile $mail Mail sent
	 * @param int       $id   Customer invoice
	 * @return bool
	 */
	protected function sentToThirdparty($mail, $id)
	{
		$in = array();
		if (preg_match_all('/[^\s<>,;"]+@[^\s<>,;"]+/', strtolower((string) $mail->addr_to.','.(string) $mail->addr_cc), $m)) {
			foreach (array_unique($m[0]) as $email) {
				$in[] = "'".$this->db->escape($email)."'";
			}
		}
		if (!$in) {
			return false;
		}
		$p = $this->db->prefix();
		$in = implode(',', $in);

		return is_object($this->db->getRow("SELECT f.rowid FROM ".$p."facture as f INNER JOIN ".$p."societe as s ON s.rowid = f.fk_soc WHERE f.rowid = ".((int) $id)
			." AND (LOWER(s.email) IN (".$in.") OR EXISTS (SELECT 1 FROM ".$p."socpeople as c WHERE c.fk_soc = f.fk_soc AND LOWER(c.email) IN (".$in.")))"));
	}

	/**
	 * @param string $messageId Message-ID of CMailFile or of a trigger
	 * @return string Without < >
	 */
	protected static function key($messageId)
	{
		return trim($messageId, " \t\r\n<>");
	}
}
