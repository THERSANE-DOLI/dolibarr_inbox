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
 * \file    inbox/class/inboxawayholiday.class.php
 * \ingroup inbox
 * \brief   Approved leave without out of office (1.189.0): the owner of a personal mailbox is told, him only
 */

require_once __DIR__.'/inboxaccount.class.php';
require_once __DIR__.'/inboxcommonaway.class.php';
require_once __DIR__.'/inboxnotification.class.php';

/**
 * The leaves approved in Dolibarr (module Leave requests) against the out of office of the personal mailbox of their
 * user, and the common ones of this mailbox. Two alerts, in the bell:
 * - « missing »: working days of the leave without automatic answer, told 3 times at most;
 * - « stale »: leave cancelled or moved, its out of office still planned.
 *
 * Nothing is ever turned on nor off from here: the owner decides in the section Out of office of his mailbox.
 */
class InboxAwayHoliday
{
	const TYPE = 'away_holiday';

	/** First reminder this number of days before (or at the approval when it is later) */
	const DAYS_BEFORE = 7;
	/** Lines kept after the end of the leave (days) */
	const KEEP_DAYS = 30;

	/** @var DoliDB */
	protected $db;

	/** @var string Result of the scheduled job */
	public $output = '';

	/** @var string */
	public $error = '';

	/** @var array<string,bool> Working days already asked */
	protected $working = array();

	/**
	 * @param DoliDB $db Database handler
	 */
	public function __construct(DoliDB $db)
	{
		$this->db = $db;
	}

	/**
	 * @param string $sql Query ending with a LIMIT
	 * @return object[]
	 */
	protected function rows($sql)
	{
		$rows = $this->db->getRows($sql);

		return is_array($rows) ? $rows : array();
	}

	/**
	 * @param string $day  Day (YYYY-MM-DD)
	 * @param int    $days Days added
	 * @return string
	 */
	protected static function plus($day, $days)
	{
		return gmdate('Y-m-d', (int) strtotime($day.' 12:00:00 UTC') + $days * 86400);
	}

	/**
	 * @param string $day     Day (YYYY-MM-DD)
	 * @param int    $country Country of the user, 0 = the one of the company
	 * @return bool Worked: no week-end nor public holiday, as the module Leave requests counts them
	 */
	protected function isWorking($day, $country)
	{
		require_once DOL_DOCUMENT_ROOT.'/core/lib/date.lib.php';
		$key = $country.'|'.$day;
		if (!isset($this->working[$key])) {
			$ts = (int) strtotime($day.' 00:00:00 UTC');
			$n = num_public_holiday($ts, $ts, $country > 0 ? $country : '', 1);
			$this->working[$key] = !is_numeric($n) || (int) $n === 0;
		}

		return $this->working[$key];
	}

	/**
	 * Personal mailboxes with an owner still there, where an automatic answer is possible
	 *
	 * @param string $where Condition added
	 * @return object[] rowid, entity, fk_user_owner, away_from, away_to, fk_country
	 */
	protected function accounts($where)
	{
		global $conf;

		$p = $this->db->prefix();

		return $this->rows("SELECT c.rowid, c.entity, c.fk_user_owner, c.away_from, c.away_to, u.fk_country FROM ".$p."inbox_account as c INNER JOIN ".$p."user as u ON u.rowid = c.fk_user_owner"
			." WHERE c.entity = ".((int) $conf->entity)." AND c.status = ".InboxAccount::STATUS_ACTIVE." AND c.type = '".InboxAccount::TYPE_PERSONAL."' AND c.sieve_port > 0 AND u.statut = 1"
			." AND ".$where." ORDER BY c.rowid LIMIT 5000");
	}

	/**
	 * Leaves approved and not over of a user. A half day is a day at work: the mails are read
	 *
	 * @param int $fkUser User
	 * @return array<int,array{id:int,from:string,to:string,first:string,last:string}> from, to: as in Dolibarr; first, last: full days only (first > last: none)
	 */
	protected function approved($fkUser)
	{
		require_once DOL_DOCUMENT_ROOT.'/holiday/class/holiday.class.php';
		$out = array();
		foreach ($this->rows("SELECT rowid, date_debut, date_fin, halfday FROM ".$this->db->prefix()."holiday WHERE fk_user = ".((int) $fkUser)." AND statut = ".Holiday::STATUS_APPROVED
			." AND entity IN (".getEntity('holiday').") AND date_fin >= '".$this->db->escape(InboxCommonAway::today())."' ORDER BY date_debut, rowid LIMIT 200") as $r) {
			$from = substr((string) $r->date_debut, 0, 10);
			$to = substr((string) $r->date_fin, 0, 10);
			// halfday: -1 = begins in the afternoon, 1 = ends at noon, 2 = both
			$out[(int) $r->rowid] = array('id' => (int) $r->rowid, 'from' => $from, 'to' => $to,
				'first' => in_array((int) $r->halfday, array(-1, 2), true) ? self::plus($from, 1) : $from,
				'last' => in_array((int) $r->halfday, array(1, 2), true) ? self::plus($to, -1) : $to);
		}

		return $out;
	}

	/**
	 * Common out of office that answer, or will, on a mailbox: written, or waiting for the scheduled job or for its owner
	 * (protected). One that a server refuses covers nothing
	 *
	 * @param int $accountId Mailbox
	 * @return list<array{from:string,to:string}>
	 */
	protected function commonPeriods($accountId)
	{
		$out = array();
		foreach ((new InboxCommonAway($this->db))->forAccount($accountId) as $x) {
			if ($x['in'] && in_array($x['state'], array(InboxCommonAway::STATE_OK, InboxCommonAway::STATE_PENDING, InboxCommonAway::STATE_PROTECTED), true)) {
				$out[] = array('from' => $x['from'], 'to' => $x['to']);
			}
		}

		return $out;
	}

	/**
	 * @param object $a Mailbox (accounts())
	 * @return array{from:string,to:string}|null Its own out of office, not over
	 */
	protected static function ownPeriod($a)
	{
		$to = substr((string) $a->away_to, 0, 10);

		return $to !== '' && $to >= InboxCommonAway::today() ? array('from' => substr((string) $a->away_from, 0, 10), 'to' => $to) : null;
	}

	/**
	 * Working days of a leave without automatic answer, from today
	 *
	 * @param array<string,mixed>               $h       Leave (approved())
	 * @param list<array{from:string,to:string}> $periods Periods answered
	 * @param int                               $country Country of the user
	 * @return array{0:string,1:string}|null First and last day
	 */
	protected function missing(array $h, array $periods, $country)
	{
		$first = '';
		$last = '';
		$day = max($h['first'], InboxCommonAway::today());
		for ($i = 0; $day <= $h['last'] && $i < 400; $i++, $day = self::plus($day, 1)) {
			foreach ($periods as $x) {
				if ($day >= $x['from'] && $day <= $x['to']) {
					continue 2;
				}
			}
			if ($this->isWorking($day, $country)) {
				$first = $first !== '' ? $first : $day;
				$last = $day;
			}
		}

		return $first !== '' ? array($first, $last) : null;
	}

	/**
	 * Reminder due: 1 a week before, 2 the last working day before, 3 the first day itself
	 *
	 * @param string $first   First day without answer
	 * @param int    $country Country of the user
	 * @return int
	 */
	protected function stepOf($first, $country)
	{
		$today = InboxCommonAway::today();
		if ($today >= $first) {
			return 3;
		}
		$eve = self::plus($first, -1);
		for ($i = 0; $i < 10 && !$this->isWorking($eve, $country); $i++) {
			$eve = self::plus($eve, -1);
		}
		if ($today >= $eve) {
			return 2;
		}

		return $today >= self::plus($first, -self::DAYS_BEFORE) ? 1 : 0;
	}

	/**
	 * @param array{from:string,to:string} $a Period
	 * @param array{from:string,to:string} $b Period
	 * @return bool
	 */
	protected static function overlap(array $a, array $b)
	{
		return $a['from'] <= $b['to'] && $a['to'] >= $b['from'];
	}

	/**
	 * Alerts of a mailbox now
	 *
	 * @param object              $a       Mailbox (accounts())
	 * @param array<int,array>    $leaves  approved()
	 * @param array<int,object>   $tracked Lines of the table, per leave
	 * @return list<array{holiday:int,kind:string,from:string,to:string,first:string,last:string,skip:bool,replaces:array|null}>
	 */
	protected function alerts($a, array $leaves, array $tracked)
	{
		$own = self::ownPeriod($a);
		$periods = $this->commonPeriods((int) $a->rowid);
		$own2 = $own ? array_merge($periods, array($own)) : $periods;
		$out = array();
		$free = $own !== null;
		foreach ($leaves as $h) {
			$free = $free && !self::overlap($own, $h);
			$miss = $this->missing($h, $own2, (int) $a->fk_country);
			if (!$miss) {
				continue;
			}
			// To answer all of it, its own out of office must hold every day the common ones do not
			$need = $this->missing($h, $periods, (int) $a->fk_country);
			$out[] = array('holiday' => $h['id'], 'kind' => 'missing', 'from' => $h['from'], 'to' => $h['to'], 'first' => $miss[0], 'last' => $miss[1],
				'need' => $need ?: $miss, 'skip' => isset($tracked[$h['id']]) && (int) $tracked[$h['id']]->skipped === 1,
				// A mailbox has one out of office of its own: another one, planned for other days, would be lost
				'replaces' => $own && !self::overlap($own, $h) ? $own : null);
		}
		if ($free) {
			// Its own out of office answers for no leave: said only when it was the one of a leave cancelled or moved
			foreach ($tracked as $id => $t) {
				$old = array('from' => substr((string) $t->old_from, 0, 10), 'to' => substr((string) $t->old_to, 0, 10));
				if ($old['to'] !== '' && self::overlap($own, $old)) {
					$out[] = array('holiday' => (int) $id, 'kind' => 'stale', 'from' => $old['from'], 'to' => $old['to'], 'first' => $own['from'], 'last' => $own['to'],
						'need' => array($own['from'], $own['to']), 'skip' => (int) $t->old_skipped === 1, 'replaces' => null);
					break;
				}
			}
		}

		return $out;
	}

	/**
	 * @param int $accountId Mailbox
	 * @return array<int,object> Lines of the table, per leave
	 */
	protected function tracked($accountId)
	{
		$out = array();
		foreach ($this->rows("SELECT rowid, fk_holiday, date_from, date_to, old_from, old_to, step, skipped, old_told, old_skipped, fk_notification FROM ".$this->db->prefix()."inbox_away_holiday"
			." WHERE fk_account = ".((int) $accountId)." ORDER BY rowid DESC LIMIT 1000") as $r) {
			$out[(int) $r->fk_holiday] = $r;
		}

		return $out;
	}

	/**
	 * The leaves of a mailbox compared again: lines followed, notifications made, or removed once there is nothing to do
	 *
	 * @param object $a    Mailbox (accounts())
	 * @param bool   $tell Notifications may be made (false: only removed)
	 * @return int Notifications made
	 */
	protected function check($a, $tell)
	{
		$p = $this->db->prefix();
		$id = (int) $a->rowid;
		$q = function ($v) {
			return $v === '' ? 'NULL' : "'".$this->db->escape($v)."'";
		};
		$leaves = $this->approved((int) $a->fk_user_owner);
		$tracked = $this->tracked($id);
		$today = InboxCommonAway::today();
		foreach ($leaves as $h) {
			$t = $tracked[$h['id']] ?? null;
			if (!$t) {
				$this->db->query("INSERT INTO ".$p."inbox_away_holiday (entity, fk_holiday, fk_account, fk_user, date_from, date_to) VALUES (".((int) $a->entity).", ".$h['id'].", ".$id.", ".((int) $a->fk_user_owner).", ".$q($h['from']).", ".$q($h['to']).")");
			} elseif (substr((string) $t->date_from, 0, 10) !== $h['from'] || substr((string) $t->date_to, 0, 10) !== $h['to']) {
				// Moved, or approved again: told again for its new days
				$this->db->query("UPDATE ".$p."inbox_away_holiday SET ".((string) $t->date_from !== '' ? "old_from = date_from, old_to = date_to, old_told = 0, old_skipped = 0, " : '')
					."date_from = ".$q($h['from']).", date_to = ".$q($h['to']).", step = 0 WHERE rowid = ".((int) $t->rowid));
			}
		}
		foreach ($tracked as $hid => $t) {
			$to = substr((string) $t->date_to, 0, 10);
			if (!isset($leaves[$hid]) && $to !== '' && $to >= $today) {
				// Approved before, no more: cancelled, removed, back to draft
				$this->db->query("UPDATE ".$p."inbox_away_holiday SET old_from = date_from, old_to = date_to, old_told = 0, old_skipped = 0, date_from = NULL, date_to = NULL, step = 0 WHERE rowid = ".((int) $t->rowid));
			}
		}
		$tracked = $this->tracked($id);
		$alerts = array();
		foreach ($this->alerts($a, $leaves, $tracked) as $x) {
			// One line of the bell per leave; « missing » first
			if (!$x['skip'] && !isset($alerts[$x['holiday']])) {
				$alerts[$x['holiday']] = $x;
			}
		}
		$n = 0;
		$notify = new InboxNotification($this->db);
		foreach ($tracked as $hid => $t) {
			$x = $alerts[$hid] ?? null;
			$step = $x && $x['kind'] === 'missing' ? $this->stepOf($x['first'], (int) $a->fk_country) : 0;
			$due = $x && ($x['kind'] === 'missing' ? $step > (int) $t->step : (int) $t->old_told === 0);
			if ((!$x || ($due && $tell)) && (int) $t->fk_notification > 0) {
				// Nothing to do any more, or the next reminder takes its place: never two for the same leave
				$notify->remove((int) $a->fk_user_owner, (int) $t->fk_notification);
				$this->db->query("UPDATE ".$p."inbox_away_holiday SET fk_notification = NULL WHERE rowid = ".((int) $t->rowid));
			}
			if (!$due || !$tell) {
				continue;
			}
			$new = $notify->add((int) $a->fk_user_owner, self::TYPE, array('account' => $id, 'url' => '#/settings/accounts/'.$id.'/away',
				// Two leaves told in the same pass are two lines
				'merge' => false, 'payload' => array('subject' => '', 'text' => '', 'detail' => $x['kind'].' '.$x['first'].' '.$x['last'])));
			if ($new > 0) {
				$this->db->query("UPDATE ".$p."inbox_away_holiday SET fk_notification = ".$new.", ".($x['kind'] === 'missing' ? 'step = '.$step : 'old_told = 1')." WHERE rowid = ".((int) $t->rowid));
				$n++;
			}
		}

		return $n;
	}

	/**
	 * @return bool The module Leave requests is there, and the table of this alert too (module activated again)
	 */
	public function isReady()
	{
		return isModEnabled('holiday') && (bool) $this->db->DDLDescTable($this->db->prefix().'inbox_away_holiday');
	}

	/**
	 * A leave of this user changed (trigger), told at once when it begins soon
	 *
	 * @param int $fkUser User of the leave
	 * @return int Notifications made
	 */
	public function checkUser($fkUser)
	{
		$n = 0;
		if ((int) $fkUser > 0 && $this->isReady()) {
			foreach ($this->accounts('c.fk_user_owner = '.((int) $fkUser)) as $a) {
				$n += $this->check($a, true);
			}
		}

		return $n;
	}

	/**
	 * The out of office of these mailboxes changed: what is answered now leaves the bell. Nothing new told: who turns his
	 * answer off knows it; the scheduled job tells it the next morning
	 *
	 * @param int[] $accountIds Mailboxes
	 * @return void
	 */
	public function checkAccounts(array $accountIds)
	{
		$ids = implode(',', array_filter(array_map('intval', $accountIds)));
		if ($ids === '' || !$this->isReady()) {
			return;
		}
		foreach ($this->accounts('c.rowid IN ('.$ids.')') as $a) {
			$this->check($a, false);
		}
	}

	/**
	 * Scheduled job, once a day early in the morning
	 *
	 * @return int 0 if OK
	 */
	public function cronRun()
	{
		$this->output = 'module Leave requests disabled';
		if (!$this->isReady()) {
			return 0;
		}
		$n = 0;
		$accounts = $this->accounts('1 = 1');
		foreach ($accounts as $a) {
			$n += $this->check($a, true);
		}
		$this->db->query("DELETE FROM ".$this->db->prefix()."inbox_away_holiday WHERE COALESCE(date_to, old_to) < '".$this->db->escape(InboxCommonAway::today(-self::KEEP_DAYS))."'");
		$this->output = count($accounts).' personal mailbox(es), '.$n.' reminder(s)';

		return 0;
	}

	/**
	 * For the section Out of office of a mailbox: the alerts, for its owner only (the leaves of a user are not told to
	 * the other managers of his mailbox)
	 *
	 * @param User         $user    User who reads
	 * @param InboxAccount $account Mailbox
	 * @return list<array<string,mixed>>
	 */
	public function forOwner(User $user, InboxAccount $account)
	{
		if ((int) $account->fk_user_owner !== (int) $user->id || !$this->isReady()) {
			return array();
		}
		$rows = $this->accounts('c.rowid = '.((int) $account->id).' AND c.fk_user_owner = '.((int) $user->id));

		return $rows ? $this->alerts($rows[0], $this->approved((int) $user->id), $this->tracked((int) $account->id)) : array();
	}

	/**
	 * « Not needed for this leave », and its undo; for a leave cancelled, « keep this answer »
	 *
	 * @param User         $user    Owner
	 * @param InboxAccount $account Mailbox
	 * @param int          $holiday Leave
	 * @param string       $kind    missing or stale
	 * @param bool         $skip    Skip, or tell again
	 * @return bool false when it is no alert of this user on this mailbox
	 */
	public function skip(User $user, InboxAccount $account, $holiday, $kind, $skip)
	{
		$found = false;
		foreach ($this->forOwner($user, $account) as $x) {
			$found = $found || ($x['holiday'] === (int) $holiday && $x['kind'] === $kind);
		}
		if (!$found) {
			return false;
		}
		// Its line is made when the scheduled job did not run since the approval
		$this->checkAccounts(array((int) $account->id));
		$this->db->query("UPDATE ".$this->db->prefix()."inbox_away_holiday SET ".($kind === 'stale' ? 'old_skipped' : 'skipped')." = ".($skip ? 1 : 0)
			." WHERE fk_account = ".((int) $account->id)." AND fk_holiday = ".((int) $holiday));
		$this->checkAccounts(array((int) $account->id));

		return true;
	}
}
