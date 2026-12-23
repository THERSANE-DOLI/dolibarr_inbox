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
 * \file    inbox/class/inboxcommonaway.class.php
 * \ingroup inbox
 * \brief   Common out of office (1.187.0): written once, answered by several mailboxes
 */

require_once __DIR__.'/inboxaccount.class.php';
require_once __DIR__.'/inboxaccess.class.php';
require_once __DIR__.'/inboxactionlog.class.php';
require_once __DIR__.'/inboxawaymessage.class.php';

/**
 * The common out of office lives in the database; InboxRules writes it in the Sieve script of each mailbox, after the
 * out of office of the mailbox itself, which answers first and is never changed. Same path as the blocked senders: a
 * fingerprint and a state per mailbox, the scheduled job writes what is missing.
 *
 * « written » of a mailbox is what its server holds, not what was asked: after « turn off », a mailbox whose server
 * did not answer is still shown as answering.
 */
class InboxCommonAway
{
	const STATUS_DRAFT = 0;
	const STATUS_ON = 1;
	const STATUS_OFF = 2;

	/** Mailbox in, taken out by the managers of the common out of office, taken out by a manager of the mailbox */
	const LINK_IN = 1;
	const LINK_REMOVED = 0;
	const LINK_LEFT = 9;

	const STATE_OK = 'ok';
	const STATE_PENDING = 'pending';
	const STATE_FOREIGN = 'foreign';
	const STATE_NOSIEVE = 'nosieve';
	/** The server does not read the dates: it would answer at once, not from the first day */
	const STATE_NODATE = 'nodate';
	const STATE_PROTECTED = 'protected';
	const STATE_ERROR = 'error';

	/** A mailbox where the writing failed is tried again after this time (s) */
	const RETRY_SECONDS = 3600;
	/** The banner tells a planned one this number of days before */
	const BANNER_DAYS = 7;
	const MAX_ACCOUNTS = 1000;

	/** Languages of a message (1.188.0), each named in its own language: the sender must find his */
	const LANGUAGES = array('fr' => 'Français', 'en' => 'English', 'de' => 'Deutsch', 'it' => 'Italiano', 'es' => 'Español', 'nl' => 'Nederlands', 'pt' => 'Português',
		'pl' => 'Polski', 'cs' => 'Čeština', 'da' => 'Dansk', 'sv' => 'Svenska', 'fi' => 'Suomi', 'hu' => 'Magyar', 'ro' => 'Română', 'tr' => 'Türkçe', 'el' => 'Ελληνικά',
		'uk' => 'Українська', 'ja' => '日本語', 'zh' => '中文');
	/** Other languages under the first one */
	const MAX_TEXTS = 4;
	/** Between two languages in the answer (the same in js/inbox-commonaway.js, for the check before turning on) */
	const TEXT_SEPARATOR = "\n\n----------\n\n";

	/** @var DoliDB */
	protected $db;

	/** @var string Message for the user, translated */
	public $error = '';

	/**
	 * @param DoliDB $db Database handler
	 */
	public function __construct(DoliDB $db)
	{
		$this->db = $db;
	}

	/**
	 * @param User $user User
	 * @return bool Right « manage the common out of office »; it gives no access to the mails
	 */
	public static function isManager(User $user)
	{
		return (bool) $user->hasRight('inbox', 'commonaway', 'write');
	}

	/**
	 * The languages of a message in one text, one under the other: Sieve cannot tell the language of a sender. With one
	 * language, the text as it is
	 *
	 * @param string                                $lang  Language of the first text
	 * @param string                                $text  First text
	 * @param list<array{lang:string,text:string}> $texts The others
	 * @return string
	 */
	public static function fullText($lang, $text, array $texts)
	{
		$parts = array();
		foreach (array_merge(array(array('lang' => $lang, 'text' => $text)), $texts) as $x) {
			if (trim((string) $x['text']) !== '') {
				$parts[] = array(self::LANGUAGES[$x['lang']] ?? '', trim((string) $x['text']));
			}
		}
		if (count($parts) < 2) {
			return $parts && $texts ? $parts[0][1] : (string) $text;
		}

		return implode(self::TEXT_SEPARATOR, array_map(function ($x) {
			return ($x[0] !== '' ? $x[0]."\n\n" : '').$x[1];
		}, $parts));
	}

	/**
	 * fullText() of a message with its layout (1.190.0), its variables still in it
	 *
	 * @param string                                $lang  Language of the first text
	 * @param string                                $text  First text (HTML)
	 * @param list<array{lang:string,text:string}> $texts The others
	 * @return string
	 */
	public static function fullHtml($lang, $text, array $texts)
	{
		return InboxAwayMessage::join(array_map(function ($x) {
			return array('name' => self::LANGUAGES[$x['lang']] ?? '', 'text' => (string) $x['text']);
		}, array_merge(array(array('lang' => $lang, 'text' => $text)), $texts)));
	}

	/**
	 * @param object $r Row of a common out of office
	 * @return array{lang:string,texts:list<array{lang:string,text:string}>} Empty before the activation of 1.188.0
	 */
	protected static function textsOf($r)
	{
		$texts = array();
		foreach ((array) json_decode((string) ($r->translations ?? ''), true) as $x) {
			if (is_array($x) && isset(self::LANGUAGES[(string) ($x['lang'] ?? '')])) {
				$texts[] = array('lang' => (string) $x['lang'], 'text' => (string) ($x['text'] ?? ''));
			}
		}

		return array('lang' => (string) ($r->lang ?? ''), 'texts' => $texts);
	}

	/**
	 * @return string Language of the user, when a message may be written in it
	 */
	public static function defaultLang()
	{
		global $langs;

		$lang = substr((string) $langs->getDefaultLang(), 0, 2);

		return isset(self::LANGUAGES[$lang]) ? $lang : 'en';
	}

	/**
	 * @param int $days Days added
	 * @return string Today for the server (YYYY-MM-DD)
	 */
	public static function today($days = 0)
	{
		return dol_print_date(dol_now() + $days * 86400, '%Y-%m-%d', 'tzserver');
	}

	/**
	 * @param string $key  Key
	 * @param string $arg  Argument
	 * @param string $arg2 Argument
	 * @param int    $code Returned
	 * @return int
	 */
	protected function fail($key, $arg = '', $arg2 = '', $code = -1)
	{
		global $langs;

		$this->error = $langs->transnoentities($key, $arg, $arg2);

		return $code;
	}

	/**
	 * Rows of a query; none when the tables are missing (files updated, module not activated again yet)
	 *
	 * @param string $sql Query ending with a LIMIT
	 * @return object[]
	 */
	protected function rows($sql)
	{
		$rows = $this->db->getRows($sql);

		return is_array($rows) ? $rows : array();
	}

	// ---------- What the script of a mailbox must hold ----------

	/**
	 * @param int      $accountId Mailbox
	 * @param string[] $addresses Addresses of the mailbox (the answer is sent for these only)
	 * @return array{items:list<array<string,mixed>>,hash:string,addresses:string[]} hash '' when there is nothing to write
	 */
	public function forScript($accountId, array $addresses)
	{
		$p = $this->db->prefix();
		// Kept one more day: the day of the mail server may end after the one of Dolibarr
		$rows = $this->rows("SELECT a.* FROM ".$p."inbox_common_away as a"
			." INNER JOIN ".$p."inbox_common_away_account as l ON l.fk_common_away = a.rowid"
			." WHERE l.fk_account = ".((int) $accountId)." AND l.status = ".self::LINK_IN." AND a.status = ".self::STATUS_ON
			." AND a.date_to >= '".$this->db->escape(self::today(-1))."' ORDER BY a.date_from, a.rowid LIMIT 50");
		$items = array();
		$account = null;
		foreach ($rows as $r) {
			$t = self::textsOf($r);
			if (!empty($r->is_html)) {
				if (!$account) {
					$account = new InboxAccount($this->db);
					$account->fetch((int) $accountId);
				}
				// Filled for this mailbox: its signature changed is another fingerprint, so written again
				$html = (new InboxAwayMessage($this->db))->render($account, self::fullHtml($t['lang'], (string) $r->message, $t['texts']))['html'];
				$items[] = array('id' => (int) $r->rowid, 'from' => substr((string) $r->date_from, 0, 10), 'to' => substr((string) $r->date_to, 0, 10),
					'subject' => (string) $r->subject, 'text' => '', 'days' => (int) $r->days, 'mime' => InboxAwayMessage::mime($html));
				continue;
			}
			$items[] = array('id' => (int) $r->rowid, 'from' => substr((string) $r->date_from, 0, 10), 'to' => substr((string) $r->date_to, 0, 10),
				'subject' => (string) $r->subject, 'text' => self::fullText($t['lang'], (string) $r->message, $t['texts']), 'days' => (int) $r->days);
		}

		return array('items' => $items, 'hash' => $items ? sha1((string) json_encode(array($items, $addresses))) : '', 'addresses' => $addresses);
	}

	/**
	 * State of a mailbox after a writing (or a try)
	 *
	 * @param int         $accountId Mailbox
	 * @param string      $hash      What had to be written ('' = nothing)
	 * @param string      $state     STATE_*
	 * @param string      $error     Message
	 * @param int[]|null  $written   Common out of office held by the script now, null when unknown (nothing changed)
	 * @return void
	 */
	public function saveState($accountId, $hash, $state, $error = '', $written = null)
	{
		$p = $this->db->prefix();
		// Nothing to write and nothing held: done, even when its server does not answer (it would be tried for ever)
		$done = $hash === '' && ($state === self::STATE_OK
			|| !is_object($this->db->getRow("SELECT rowid FROM ".$p."inbox_common_away_account WHERE fk_account = ".((int) $accountId)." AND written = 1")));
		if ($done) {
			$error = '';
		}
		$this->db->query("UPDATE ".$p."inbox_account SET common_away_hash = ".($hash !== '' ? "'".$this->db->escape($hash)."'" : 'NULL').","
			." common_away_state = ".($done ? 'NULL' : "'".$this->db->escape($state)."'").","
			." common_away_error = ".($error !== '' ? "'".$this->db->escape(dol_trunc($error, 250, 'right', 'UTF-8', 1))."'" : 'NULL').","
			." common_away_date = '".$this->db->idate(dol_now())."' WHERE rowid = ".((int) $accountId));
		if ($written === null) {
			return;
		}
		$ids = implode(',', array_map('intval', $written));
		$this->db->query("UPDATE ".$p."inbox_common_away_account SET written = 0 WHERE fk_account = ".((int) $accountId)." AND written = 1".($ids !== '' ? " AND fk_common_away NOT IN (".$ids.")" : ''));
		if ($ids !== '') {
			$this->db->query("UPDATE ".$p."inbox_common_away_account SET written = 1 WHERE fk_account = ".((int) $accountId)." AND fk_common_away IN (".$ids.")");
		}
	}

	/**
	 * @param int $accountId Mailbox
	 * @return bool Something is written, or was tried, on this mailbox
	 */
	public function isTracked($accountId)
	{
		$row = $this->db->getRow("SELECT common_away_state FROM ".$this->db->prefix()."inbox_account WHERE rowid = ".((int) $accountId));

		return is_object($row) && (string) $row->common_away_state !== '';
	}

	/**
	 * Mailboxes to write again at the next pass
	 *
	 * @param int[] $accountIds Mailboxes
	 * @return void
	 */
	public function setPending(array $accountIds)
	{
		$ids = implode(',', array_filter(array_map('intval', $accountIds)));
		if ($ids !== '') {
			$this->db->query("UPDATE ".$this->db->prefix()."inbox_account SET common_away_state = '".self::STATE_PENDING."', common_away_error = NULL WHERE rowid IN (".$ids.")");
		}
	}

	/**
	 * Password of a protected mailbox at hand: in the session of one of its managers who unlocked it (1.188.0), never
	 * in a scheduled job
	 *
	 * @param InboxAccount $account Mailbox
	 * @param User|null    $user    User of this session, null for a scheduled job
	 * @return bool
	 */
	protected function canOpen(InboxAccount $account, $user)
	{
		if (!$account->isProtected()) {
			return true;
		}
		if (!$user) {
			return false;
		}
		require_once __DIR__.'/inboxprotect.class.php';

		return InboxProtect::isUnlocked((int) $account->id) && (new InboxAccess($this->db))->check($user, (int) $account->id, InboxAccess::LEVEL_MANAGE);
	}

	/**
	 * Write the script of one mailbox now
	 *
	 * @param InboxAccount $account Mailbox
	 * @param User|null    $user    User of this session (protected mailboxes), null for a scheduled job
	 * @return void The state is in the database
	 */
	public function apply(InboxAccount $account, $user = null)
	{
		require_once __DIR__.'/inboxrules.class.php';
		if (!$this->canOpen($account, $user)) {
			// Its password is not on the server: written when one of its managers unlocks it
			$rules = new InboxRules($this->db);
			$this->saveState((int) $account->id, $this->forScript((int) $account->id, $rules->addressesOf($account))['hash'], self::STATE_PROTECTED);
			return;
		}
		(new InboxRules($this->db))->applyBlocked($account);
	}

	/**
	 * Scheduled job: the mailboxes whose script is not what it must be (not written yet, address changed, period over),
	 * and again after an hour those where it failed
	 *
	 * @param float     $deadline Microtime not to go beyond
	 * @param User|null $user     Only the protected mailboxes this user has unlocked in this session, and manages (1.188.0)
	 * @return int Mailboxes tried
	 */
	public function applyAll($deadline, $user = null)
	{
		global $conf;

		require_once __DIR__.'/inboxrules.class.php';
		$p = $this->db->prefix();
		$rows = $this->rows("SELECT c.rowid, c.common_away_hash, c.common_away_state, c.common_away_date FROM ".$p."inbox_account as c WHERE c.entity = ".((int) $conf->entity)
			." AND c.status = ".InboxAccount::STATUS_ACTIVE.($user ? " AND c.protected = 1" : '')." AND (c.common_away_state IS NOT NULL OR EXISTS (SELECT l.rowid FROM ".$p."inbox_common_away_account as l"
			." INNER JOIN ".$p."inbox_common_away as a ON a.rowid = l.fk_common_away WHERE l.fk_account = c.rowid AND l.status = ".self::LINK_IN
			." AND a.status = ".self::STATUS_ON." AND a.date_to >= '".$this->db->escape(self::today(-1))."')) ORDER BY c.common_away_date, c.rowid LIMIT ".self::MAX_ACCOUNTS);
		$done = 0;
		$rules = new InboxRules($this->db);
		foreach ($rows as $r) {
			if (microtime(true) > $deadline) {
				break;
			}
			$account = new InboxAccount($this->db);
			if ($account->fetch((int) $r->rowid) <= 0 || ($user && !$this->canOpen($account, $user))) {
				continue;
			}
			$state = (string) $r->common_away_state;
			$same = (string) $r->common_away_hash === $this->forScript((int) $account->id, $rules->addressesOf($account))['hash'];
			if ($same && $state === self::STATE_OK) {
				continue;
			}
			if ($same && $state !== '' && $state !== self::STATE_PENDING && !($user && $state === self::STATE_PROTECTED) && (int) $this->db->jdate($r->common_away_date) > dol_now() - self::RETRY_SECONDS) {
				continue;
			}
			$this->apply($account, $user);
			$done++;
		}

		return $done;
	}

	// ---------- Reading ----------

	/**
	 * @param object $r Row
	 * @return array<string,mixed>
	 */
	protected static function shape($r)
	{
		$from = substr((string) $r->date_from, 0, 10);
		$to = substr((string) $r->date_to, 0, 10);
		$today = self::today();
		$phase = 'draft';
		if ((int) $r->status === self::STATUS_OFF) {
			$phase = 'off';
		} elseif ((int) $r->status === self::STATUS_ON) {
			$phase = $to < $today ? 'over' : ($from > $today ? 'planned' : 'running');
		}

		$t = self::textsOf($r);

		return array('id' => (int) $r->rowid, 'label' => (string) $r->label, 'from' => $from, 'to' => $to, 'subject' => (string) $r->subject, 'text' => (string) $r->message,
			'lang' => $t['lang'], 'texts' => $t['texts'], 'html' => (int) ($r->is_html ?? 0),
			'full' => empty($r->is_html) ? self::fullText($t['lang'], (string) $r->message, $t['texts']) : self::fullHtml($t['lang'], (string) $r->message, $t['texts']),
			'days' => (int) $r->days, 'status' => (int) $r->status, 'phase' => $phase);
	}

	/**
	 * @param int $limit  Lines
	 * @param int $offset First line
	 * @return list<array<string,mixed>> With the number of mailboxes, ready, and still answering while they should not
	 */
	public function fetchAll($limit, $offset = 0)
	{
		global $conf;

		$p = $this->db->prefix();
		$count = function ($where) use ($p) {
			return "(SELECT COUNT(l.rowid) FROM ".$p."inbox_common_away_account as l INNER JOIN ".$p."inbox_account as c ON c.rowid = l.fk_account WHERE l.fk_common_away = a.rowid AND ".$where.")";
		};
		$rows = $this->rows("SELECT a.*, ".$count("l.status = ".self::LINK_IN)." as nb,"
			." ".$count("l.status = ".self::LINK_IN." AND l.written = 1 AND c.common_away_state = '".self::STATE_OK."'")." as nbready, ".$count("l.written = 1")." as nbwritten,"
			." ".$count("l.written = 1 AND l.status <> ".self::LINK_IN)." as nbout"
			." FROM ".$p."inbox_common_away as a WHERE a.entity = ".((int) $conf->entity)." ORDER BY a.date_from DESC, a.rowid DESC LIMIT ".((int) $limit)." OFFSET ".((int) $offset));

		return array_map(function ($r) {
			$x = self::shape($r);
			$x['accounts'] = (int) $r->nb;
			$x['ready'] = (int) $r->nbready;
			$x['still'] = $x['to'] < self::today() ? 0 : ($x['status'] === self::STATUS_ON ? (int) $r->nbout : (int) $r->nbwritten);
			return $x;
		}, $rows);
	}

	/**
	 * @return int
	 */
	public function count()
	{
		global $conf;

		$row = $this->db->getRow("SELECT COUNT(rowid) as n FROM ".$this->db->prefix()."inbox_common_away WHERE entity = ".((int) $conf->entity));

		return is_object($row) ? (int) $row->n : 0;
	}

	/**
	 * @param int $id Common out of office
	 * @return array<string,mixed>|null
	 */
	public function fetch($id)
	{
		global $conf;

		$r = $this->db->getRow("SELECT * FROM ".$this->db->prefix()."inbox_common_away WHERE rowid = ".((int) $id)." AND entity = ".((int) $conf->entity));

		return is_object($r) ? self::shape($r) : null;
	}

	/**
	 * The active mailboxes of the entity: name, address, type, what stops the common out of office there, their own out of
	 * office, and their state in this one. Nothing else of the mailboxes: the user may not have access to them
	 *
	 * @param array<string,mixed>|null $away Common out of office (fetch), null for a new one
	 * @param User|null                $user User who reads: « mine » tells the protected mailboxes he may unlock and write
	 * @return list<array<string,mixed>>
	 */
	public function accounts($away = null, $user = null)
	{
		global $conf;

		$access = new InboxAccess($this->db);

		$p = $this->db->prefix();
		$rows = $this->rows("SELECT c.rowid, c.email, c.label, c.type, c.sieve_port, c.server_info, c.protected, c.away_from, c.away_to, c.common_away_state, c.common_away_error,"
			." l.status as linkstatus, l.written, u.firstname, u.lastname, u.login FROM ".$p."inbox_account as c"
			." LEFT JOIN ".$p."inbox_common_away_account as l ON l.fk_account = c.rowid AND l.fk_common_away = ".($away ? (int) $away['id'] : 0)
			." LEFT JOIN ".$p."user as u ON u.rowid = c.fk_user_owner"
			." WHERE c.entity = ".((int) $conf->entity)." AND c.status = ".InboxAccount::STATUS_ACTIVE." ORDER BY c.label, c.email LIMIT ".self::MAX_ACCOUNTS);
		$out = array();
		foreach ($rows as $r) {
			$link = $r->linkstatus === null ? null : (int) $r->linkstatus;
			$x = array('id' => (int) $r->rowid, 'email' => (string) $r->email, 'label' => (string) $r->label, 'type' => (string) $r->type,
				'owner' => trim($r->firstname.' '.$r->lastname) !== '' ? trim($r->firstname.' '.$r->lastname) : (string) $r->login,
				'blocked' => self::obstacle($r), 'protected' => (int) $r->protected === 1,
				'mine' => (int) $r->protected === 1 && $user && $access->check($user, (int) $r->rowid, InboxAccess::LEVEL_MANAGE), 'in' => $link === self::LINK_IN, 'left' => $link === self::LINK_LEFT, 'state' => '', 'error' => '', 'still' => false,
				'own' => (string) $r->away_to !== '' ? array('from' => substr((string) $r->away_from, 0, 10), 'to' => substr((string) $r->away_to, 0, 10)) : null);
			if ($away && $away['to'] >= self::today()) {
				$wanted = $away['status'] === self::STATUS_ON && $link === self::LINK_IN;
				if ($wanted) {
					$x['state'] = (string) $r->common_away_state !== '' ? (string) $r->common_away_state : self::STATE_PENDING;
					$x['error'] = (string) $r->common_away_error;
				}
				// Its server still holds it: a try to take it out is needed
				$x['still'] = !$wanted && (int) $r->written === 1;
				if ($x['still']) {
					$x['error'] = (string) $r->common_away_error;
				}
			}
			$out[] = $x;
		}

		return $out;
	}

	/**
	 * What is known to stop the common out of office on a mailbox, before any try. Not its protection: a manager writes it
	 *
	 * @param object $r Row (sieve_port, server_info)
	 * @return string '' or a STATE_*
	 */
	protected static function obstacle($r)
	{
		if ((int) $r->sieve_port <= 0) {
			return self::STATE_NOSIEVE;
		}
		// Extensions seen by the last test of the connection
		$info = json_decode((string) $r->server_info, true);
		$ext = is_array($info) && !empty($info['sieve']['extensions']) ? array_map('strtolower', (array) $info['sieve']['extensions']) : array();
		if ($ext && !in_array('vacation', $ext, true)) {
			return self::STATE_NOSIEVE;
		}

		return $ext && (!in_array('date', $ext, true) || !in_array('relational', $ext, true)) ? self::STATE_NODATE : '';
	}

	/**
	 * Common out of office of a mailbox (its tab Out of office): the ones not over, turned on or still answering
	 *
	 * @param int $accountId Mailbox
	 * @return list<array<string,mixed>>
	 */
	public function forAccount($accountId)
	{
		$p = $this->db->prefix();
		$rows = $this->rows("SELECT a.*, l.status as linkstatus, l.written, c.common_away_state"
			." FROM ".$p."inbox_common_away as a INNER JOIN ".$p."inbox_common_away_account as l ON l.fk_common_away = a.rowid INNER JOIN ".$p."inbox_account as c ON c.rowid = l.fk_account"
			." WHERE l.fk_account = ".((int) $accountId)." AND a.date_to >= '".$this->db->escape(self::today())."'"
			." AND (l.written = 1 OR (a.status = ".self::STATUS_ON." AND l.status IN (".self::LINK_IN.", ".self::LINK_LEFT."))) ORDER BY a.date_from, a.rowid LIMIT 50");

		$account = new InboxAccount($this->db);
		$account->fetch((int) $accountId);

		return array_map(function ($r) use ($account) {
			$x = self::shape($r);
			if ($x['html']) {
				// As this mailbox sends it
				$x['full'] = (new InboxAwayMessage($this->db))->render($account, $x['full'])['html'];
			}
			$wanted = $x['status'] === self::STATUS_ON && (int) $r->linkstatus === self::LINK_IN;
			$x['in'] = (int) $r->linkstatus === self::LINK_IN;
			$x['state'] = $wanted ? ((string) $r->common_away_state !== '' ? (string) $r->common_away_state : self::STATE_PENDING) : '';
			$x['still'] = !$wanted && (int) $r->written === 1;
			return $x;
		}, $rows);
	}

	/**
	 * For the banner: what the servers of these mailboxes hold, running or in the next days
	 *
	 * @param int[] $accountIds Mailboxes the user reads
	 * @return array<int,list<array{id:int,label:string,from:string,to:string}>> Per mailbox
	 */
	public function banner(array $accountIds)
	{
		$ids = implode(',', array_filter(array_map('intval', $accountIds)));
		if ($ids === '') {
			return array();
		}
		$p = $this->db->prefix();
		$out = array();
		foreach ($this->rows("SELECT l.fk_account, a.rowid, a.label, a.date_from, a.date_to FROM ".$p."inbox_common_away as a INNER JOIN ".$p."inbox_common_away_account as l ON l.fk_common_away = a.rowid"
			." WHERE l.fk_account IN (".$ids.") AND l.written = 1 AND a.date_to >= '".$this->db->escape(self::today())."' AND a.date_from <= '".$this->db->escape(self::today(self::BANNER_DAYS))."'"
			." ORDER BY a.date_from, a.rowid LIMIT 5000") as $r) {
			$out[(int) $r->fk_account][] = array('id' => (int) $r->rowid, 'label' => (string) $r->label, 'from' => substr((string) $r->date_from, 0, 10), 'to' => substr((string) $r->date_to, 0, 10));
		}

		return $out;
	}

	// ---------- Writing ----------

	/**
	 * Create or change; one already turned on stays on, its mailboxes are to be written again
	 *
	 * @param User                $user User
	 * @param int                 $id   0 = new
	 * @param array<string,mixed> $data label, from, to, subject, text, html (texts with their layout), lang, texts (other languages), days, accounts (ids)
	 * @param bool                $on   Turn it on
	 * @return int Id, < 0 if KO ($this->error)
	 */
	public function save(User $user, $id, array $data, $on)
	{
		global $conf;

		$away = null;
		if ($id > 0) {
			$away = $this->fetch($id);
			if (!$away) {
				return $this->fail('InboxCommonAwayNotFound', '', '', -4);
			}
		}
		$line = function ($v, $len) {
			return mb_substr(trim(preg_replace('/[\x00-\x1F\x7F]/', ' ', (string) $v)), 0, $len, 'UTF-8');
		};
		$date = function ($v) {
			return preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', (string) $v, $m) && checkdate((int) $m[2], (int) $m[3], (int) $m[1]) ? (string) $v : '';
		};
		$label = $line($data['label'] ?? '', 128);
		$from = $date($data['from'] ?? '');
		$to = $date($data['to'] ?? '');
		$subject = $line($data['subject'] ?? '', 200);
		$html = !empty($data['html']);
		$tooBig = false;
		$body = function ($v) use ($html, &$tooBig) {
			if (!$html) {
				return mb_substr(str_replace("\r\n", "\n", (string) $v), 0, 5000, 'UTF-8');
			}
			$clean = InboxAwayMessage::clean($v);
			$tooBig = $tooBig || ($clean === '' && mb_strlen((string) $v, 'UTF-8') > InboxAwayMessage::MAX_HTML);
			return $clean;
		};
		$isEmpty = function ($v) use ($html) {
			return $html ? InboxAwayMessage::isEmpty($v) : trim($v) === '';
		};
		$text = $body($data['text'] ?? '');
		$days = max(1, min(30, (int) ($data['days'] ?? 1)));
		$lang = isset(self::LANGUAGES[(string) ($data['lang'] ?? '')]) ? (string) $data['lang'] : self::defaultLang();
		$texts = array();
		foreach (array_slice(array_values((array) ($data['texts'] ?? array())), 0, self::MAX_TEXTS) as $x) {
			if (is_array($x) && isset(self::LANGUAGES[(string) ($x['lang'] ?? '')])) {
				$texts[] = array('lang' => (string) $x['lang'], 'text' => $body($x['text'] ?? ''));
			}
		}
		// One turned on is never left half filled
		$on = $on || ($away && $away['status'] === self::STATUS_ON);
		if ($label === '') {
			return $this->fail('InboxCommonAwayNoLabel');
		}
		if (($from !== '' && $to !== '' && $to < $from) || ($on && ($from === '' || $to === ''))) {
			return $this->fail('InboxAwayBadDates');
		}
		if ($on && $to < self::today()) {
			return $this->fail('InboxCommonAwayPast');
		}
		if ($tooBig) {
			return $this->fail('InboxAwayTooBig');
		}
		if ($on && $isEmpty($text)) {
			return $this->fail('InboxAwayNoText');
		}
		$refused = $on && $html ? InboxAwayMessage::refused($text.' '.implode(' ', array_column($texts, 'text'))) : array();
		if ($refused) {
			return $this->fail('InboxAwayBadVars', '__'.implode('__, __', $refused).'__');
		}
		$seen = array($lang => 1);
		foreach ($texts as $x) {
			if (isset($seen[$x['lang']])) {
				return $this->fail('InboxCommonAwaySameLang', self::LANGUAGES[$x['lang']]);
			}
			$seen[$x['lang']] = 1;
			if ($on && $isEmpty($x['text'])) {
				return $this->fail('InboxCommonAwayNoTextLang', self::LANGUAGES[$x['lang']]);
			}
		}
		// Only mailboxes of the entity it can be written on; one already in stays (its server may be fixed), one that left
		// is never put back by the others
		$wanted = array_flip(array_map('intval', (array) ($data['accounts'] ?? array())));
		$ids = array();
		$known = array();
		foreach ($this->accounts($away) as $a) {
			$known[$a['id']] = $a;
			if (isset($wanted[$a['id']]) && !$a['left'] && ($a['blocked'] === '' || $a['in'])) {
				$ids[] = $a['id'];
			}
		}
		if ($on && !$ids) {
			return $this->fail('InboxCommonAwayNoAccount');
		}
		if ($on) {
			$other = $this->overlap($id, $from, $to, $ids);
			if ($other) {
				return $this->fail('InboxCommonAwayOverlap', (string) $other->label, (string) ($other->boxlabel !== null && $other->boxlabel !== '' ? $other->boxlabel : $other->email));
			}
		}

		$p = $this->db->prefix();
		$q = function ($v) {
			return $v === '' ? 'NULL' : "'".$this->db->escape($v)."'";
		};
		$translations = $texts ? (string) json_encode($texts, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE) : '';
		$status = $on ? self::STATUS_ON : ($away ? $away['status'] : self::STATUS_DRAFT);
		$this->db->begin();
		if ($away) {
			$ok = $this->db->query("UPDATE ".$p."inbox_common_away SET label = ".$q($label).", date_from = ".$q($from).", date_to = ".$q($to).", subject = ".$q($subject).", message = ".$q($text).", is_html = ".($html ? 1 : 0).", lang = ".$q($lang).", translations = ".$q($translations).","
				." days = ".$days.", status = ".$status.", fk_user_modif = ".((int) $user->id)." WHERE rowid = ".((int) $id));
		} else {
			$ok = $this->db->query("INSERT INTO ".$p."inbox_common_away (entity, label, date_from, date_to, subject, message, is_html, lang, translations, days, status, date_creation, fk_user_creat) VALUES ("
				.((int) $conf->entity).", ".$q($label).", ".$q($from).", ".$q($to).", ".$q($subject).", ".$q($text).", ".($html ? 1 : 0).", ".$q($lang).", ".$q($translations).", ".$days.", ".$status.", '".$this->db->idate(dol_now())."', ".((int) $user->id).")");
			$id = $ok ? (int) $this->db->last_insert_id($p.'inbox_common_away') : 0;
		}
		$old = array();
		foreach ($this->rows("SELECT fk_account, status FROM ".$p."inbox_common_away_account WHERE fk_common_away = ".((int) $id)." LIMIT 5000") as $r) {
			$old[(int) $r->fk_account] = (int) $r->status;
		}
		foreach ($ids as $a) {
			if (!isset($old[$a])) {
				$ok = $ok && $this->db->query("INSERT INTO ".$p."inbox_common_away_account (fk_common_away, fk_account, status) VALUES (".((int) $id).", ".$a.", ".self::LINK_IN.")");
			} elseif ($old[$a] !== self::LINK_IN) {
				$ok = $ok && $this->db->query("UPDATE ".$p."inbox_common_away_account SET status = ".self::LINK_IN." WHERE fk_common_away = ".((int) $id)." AND fk_account = ".$a);
			}
		}
		$removed = array_keys(array_filter($old, function ($s, $a) use ($ids) {
			return $s === self::LINK_IN && !in_array($a, $ids, true);
		}, ARRAY_FILTER_USE_BOTH));
		if ($removed) {
			$ok = $ok && $this->db->query("UPDATE ".$p."inbox_common_away_account SET status = ".self::LINK_REMOVED." WHERE fk_common_away = ".((int) $id)." AND fk_account IN (".implode(',', $removed).")");
		}
		if (!$ok) {
			$this->error = $this->db->lasterror();
			$this->db->rollback();
			return -2;
		}
		if ($status === self::STATUS_ON) {
			$this->setPending(array_merge($ids, $removed));
		}
		$this->db->commit();

		if ($status === self::STATUS_ON) {
			foreach ($ids as $a) {
				$this->log($user, $a, $label.', '.$from.' > '.$to);
			}
			foreach ($removed as $a) {
				$this->log($user, $a, $label.', off');
			}
			$this->notifyOwners($user, (int) $id, $label, $ids);
			$this->holidays(array_merge($ids, $removed));
		}

		return (int) $id;
	}

	/**
	 * The message as one of the mailboxes sends it, and the mailboxes to look at before it is turned on
	 *
	 * @param int                 $accountId Mailbox of the preview, 0 = the first one of $ids that can be shown
	 * @param array<string,mixed> $data      text, lang, texts (HTML)
	 * @param int[]               $ids       Mailboxes picked
	 * @return array<string,mixed>|null InboxAwayMessage::preview(), with account, nosign, lostsign, big (ids of mailboxes); null without mailbox
	 */
	public function preview($accountId, array $data, array $ids)
	{
		global $conf;

		$texts = array_filter(array_slice(array_values((array) ($data['texts'] ?? array())), 0, self::MAX_TEXTS), 'is_array');
		$html = InboxAwayMessage::clean(self::fullHtml((string) ($data['lang'] ?? ''), (string) ($data['text'] ?? ''), array_map(function ($x) {
			return array('lang' => (string) ($x['lang'] ?? ''), 'text' => (string) ($x['text'] ?? ''));
		}, $texts)));
		$signs = strpos($html, '__'.InboxAwayMessage::SIGNATURE.'__') !== false;
		$message = new InboxAwayMessage($this->db);
		$out = null;
		$look = array('nosign' => array(), 'lostsign' => array(), 'big' => array());
		foreach (array_slice(array_unique(array_filter(array_map('intval', array_merge(array($accountId), $ids)))), 0, self::MAX_ACCOUNTS) as $id) {
			$account = new InboxAccount($this->db);
			if ($account->fetch($id) <= 0 || (int) $account->entity !== (int) $conf->entity || (int) $account->status !== InboxAccount::STATUS_ACTIVE) {
				continue;
			}
			if ($out === null) {
				$out = $message->preview($account, $html) + array('account' => $id);
			}
			if (!in_array($id, $ids, true)) {
				continue;
			}
			$r = $message->render($account, $html);
			if ($signs && !$r['signature']) {
				$look['nosign'][] = $id;
			}
			if ($r['lost']) {
				$look['lostsign'][] = $id;
			}
			if (strlen(InboxAwayMessage::mime($r['html'])) > InboxAwayMessage::MAX_MIME) {
				$look['big'][] = $id;
			}
		}

		return $out === null ? null : $out + $look;
	}

	/**
	 * Another common out of office turned on, on one of these mailboxes, at the same dates
	 *
	 * @param int    $id   This one
	 * @param string $from First day
	 * @param string $to   Last day
	 * @param int[]  $ids  Mailboxes
	 * @return object|null label, boxlabel, email
	 */
	protected function overlap($id, $from, $to, array $ids)
	{
		$p = $this->db->prefix();
		$row = $this->db->getRow("SELECT a.label, c.label as boxlabel, c.email FROM ".$p."inbox_common_away as a INNER JOIN ".$p."inbox_common_away_account as l ON l.fk_common_away = a.rowid"
			." INNER JOIN ".$p."inbox_account as c ON c.rowid = l.fk_account WHERE a.rowid <> ".((int) $id)." AND a.status = ".self::STATUS_ON." AND l.status = ".self::LINK_IN
			." AND l.fk_account IN (".implode(',', array_map('intval', $ids)).") AND a.date_from <= '".$this->db->escape($to)."' AND a.date_to >= '".$this->db->escape($from)."' ORDER BY a.date_from");

		return is_object($row) ? $row : null;
	}

	/**
	 * Turn it off everywhere: the mailboxes are to be written again (apply), each one answers until it is done
	 *
	 * @param User $user User
	 * @param int  $id   Common out of office
	 * @return int 1 if OK, < 0 if KO
	 */
	public function turnOff(User $user, $id)
	{
		$away = $this->fetch($id);
		if (!$away) {
			return $this->fail('InboxCommonAwayNotFound', '', '', -4);
		}
		if ($away['status'] !== self::STATUS_ON) {
			return 1;
		}
		$p = $this->db->prefix();
		if (!$this->db->query("UPDATE ".$p."inbox_common_away SET status = ".self::STATUS_OFF.", fk_user_modif = ".((int) $user->id)." WHERE rowid = ".((int) $id))) {
			$this->error = $this->db->lasterror();
			return -2;
		}
		$ids = array();
		foreach ($this->rows("SELECT fk_account FROM ".$p."inbox_common_away_account WHERE fk_common_away = ".((int) $id)." AND (status = ".self::LINK_IN." OR written = 1) LIMIT 5000") as $r) {
			$ids[] = (int) $r->fk_account;
			$this->log($user, (int) $r->fk_account, $away['label'].', off');
		}
		$this->setPending($ids);
		$this->holidays($ids);

		return 1;
	}

	/**
	 * Remove a draft, or one that no server holds any more
	 *
	 * @param int $id Common out of office
	 * @return int 1 if OK, < 0 if KO
	 */
	public function delete($id)
	{
		$away = $this->fetch($id);
		if (!$away) {
			return $this->fail('InboxCommonAwayNotFound', '', '', -4);
		}
		$p = $this->db->prefix();
		$held = $this->db->getRow("SELECT rowid FROM ".$p."inbox_common_away_account WHERE fk_common_away = ".((int) $id)." AND written = 1");
		if ($away['to'] >= self::today() && ($away['status'] === self::STATUS_ON || is_object($held))) {
			return $this->fail('InboxCommonAwayDeleteOn');
		}
		$this->db->begin();
		if (!$this->db->query("DELETE FROM ".$p."inbox_common_away_account WHERE fk_common_away = ".((int) $id)) || !$this->db->query("DELETE FROM ".$p."inbox_common_away WHERE rowid = ".((int) $id))) {
			$this->error = $this->db->lasterror();
			$this->db->rollback();
			return -2;
		}
		$this->db->commit();

		return 1;
	}

	/**
	 * A manager of a mailbox takes it out of a common out of office, or puts it back
	 *
	 * @param User         $user    User (level manage on the mailbox, checked by the caller)
	 * @param InboxAccount $account Mailbox
	 * @param int          $id      Common out of office
	 * @param bool         $out     Take out
	 * @return int 1 if OK, < 0 if KO
	 */
	public function setOut(User $user, InboxAccount $account, $id, $out)
	{
		$away = $this->fetch($id);
		$p = $this->db->prefix();
		$link = $away ? $this->db->getRow("SELECT status FROM ".$p."inbox_common_away_account WHERE fk_common_away = ".((int) $id)." AND fk_account = ".((int) $account->id)) : null;
		// Only out of « in », only back from « out »: one removed by its managers is not put back from here
		if (!is_object($link) || (int) $link->status !== ($out ? self::LINK_IN : self::LINK_LEFT)) {
			return $this->fail('InboxCommonAwayNotFound', '', '', -4);
		}
		if (!$out && $away['status'] === self::STATUS_ON) {
			$other = $this->overlap($id, $away['from'], $away['to'], array((int) $account->id));
			if ($other) {
				return $this->fail('InboxCommonAwayOverlap', (string) $other->label, (string) ($other->boxlabel ?: $other->email));
			}
		}
		if (!$this->db->query("UPDATE ".$p."inbox_common_away_account SET status = ".($out ? self::LINK_LEFT : self::LINK_IN).", fk_user_out = ".($out ? (int) $user->id : 'NULL').","
			." date_out = ".($out ? "'".$this->db->idate(dol_now())."'" : 'NULL')." WHERE fk_common_away = ".((int) $id)." AND fk_account = ".((int) $account->id))) {
			$this->error = $this->db->lasterror();
			return -2;
		}
		$this->setPending(array((int) $account->id));
		$this->log($user, (int) $account->id, $away['label'].($out ? ', out' : ', in'));
		$this->holidays(array((int) $account->id));

		return 1;
	}

	/**
	 * The approved leaves these mailboxes answer now leave the bell of their owner (1.189.0)
	 *
	 * @param int[] $accountIds Mailboxes
	 * @return void
	 */
	protected function holidays(array $accountIds)
	{
		require_once __DIR__.'/inboxawayholiday.class.php';
		(new InboxAwayHoliday($this->db))->checkAccounts($accountIds);
	}

	/**
	 * @param User   $user      Author
	 * @param int    $accountId Mailbox
	 * @param string $detail    Detail
	 * @return void
	 */
	protected function log(User $user, $accountId, $detail)
	{
		InboxActionLog::add($this->db, $user, (int) $accountId, 'common_away', array((object) array('message_id' => '', 'subject' => '')), '', '', 0, $detail);
	}

	/**
	 * The owner of a personal mailbox is told once that it will answer, with the link to take it out
	 *
	 * @param User   $user  Author
	 * @param int    $id    Common out of office
	 * @param string $label Its name
	 * @param int[]  $ids   Mailboxes
	 * @return void
	 */
	protected function notifyOwners(User $user, $id, $label, array $ids)
	{
		require_once __DIR__.'/inboxnotification.class.php';
		$p = $this->db->prefix();
		$notify = new InboxNotification($this->db);
		foreach ($this->rows("SELECT c.rowid, c.fk_user_owner FROM ".$p."inbox_account as c INNER JOIN ".$p."inbox_common_away_account as l ON l.fk_account = c.rowid AND l.fk_common_away = ".((int) $id)
			." WHERE c.rowid IN (".implode(',', array_map('intval', $ids)).") AND c.type = '".InboxAccount::TYPE_PERSONAL."' AND c.fk_user_owner > 0 AND l.date_notified IS NULL LIMIT ".self::MAX_ACCOUNTS) as $r) {
			if ((int) $r->fk_user_owner !== (int) $user->id) {
				$notify->add((int) $r->fk_user_owner, 'common_away', array('account' => (int) $r->rowid, 'actor' => (int) $user->id,
					'url' => '#/settings/accounts/'.((int) $r->rowid).'/away', 'payload' => array('subject' => $label, 'text' => '')));
			}
			$this->db->query("UPDATE ".$p."inbox_common_away_account SET date_notified = '".$this->db->idate(dol_now())."' WHERE fk_common_away = ".((int) $id)." AND fk_account = ".((int) $r->rowid));
		}
	}
}
