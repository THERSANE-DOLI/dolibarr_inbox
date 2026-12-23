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
 * \file    inbox/test/phpunit/InboxAwayHolidayTest.php
 * \ingroup inbox
 * \brief   Approved leaves without out of office (1.189.0). No mail server needed
 */

// From the command line only, never from the web: test/ stays in the Git branches
if (PHP_SAPI !== 'cli') {
	http_response_code(404);
	exit;
}

dol_include_once('/inbox/class/inboxawayholiday.class.php');
require_once DOL_DOCUMENT_ROOT.'/holiday/class/holiday.class.php';

/**
 * Every day is worked: the result does not depend on the public holidays around the day of the test
 */
class InboxAwayHolidayEveryDay extends InboxAwayHoliday
{
	/**
	 * @param string $day     Day
	 * @param int    $country Country
	 * @return bool
	 */
	protected function isWorking($day, $country)
	{
		return true;
	}
}

/**
 * Dates counted from today
 */
class InboxAwayHolidayTest extends InboxTestCase
{
	/** @var User */
	protected $owner;

	/** @var InboxAccount */
	protected $box;

	/** @var array<string,mixed> Setup before the test */
	protected $before = array();

	/**
	 * @return void
	 */
	protected function setUp(): void
	{
		global $conf;

		parent::setUp();
		foreach (array('SATURDAY', 'SUNDAY') as $d) {
			$k = 'MAIN_NON_WORKING_DAYS_INCLUDE_'.$d;
			$this->before[$k] = $conf->global->$k ?? null;
			$conf->global->$k = 1;
		}
		$this->before['holiday'] = $conf->modules['holiday'] ?? null;
		$conf->modules['holiday'] = 'holiday';
		$this->owner = $this->user('leave');
		$this->box = $this->box(true, array('status' => InboxAccount::STATUS_ACTIVE));
		$this->sql("type = 'personal', sieve_port = 14190, fk_user_owner = ".((int) $this->owner->id));
	}

	/**
	 * @return void
	 */
	protected function tearDown(): void
	{
		global $conf;

		foreach ($this->before as $k => $v) {
			if ($k === 'holiday') {
				if ($v === null) {
					unset($conf->modules['holiday']);
				}
			} elseif ($v === null) {
				unset($conf->global->$k);
			} else {
				$conf->global->$k = $v;
			}
		}
		parent::tearDown();
	}

	/**
	 * @param string $set Columns of the mailbox
	 * @return void
	 */
	protected function sql($set)
	{
		$this->assertNotFalse($this->db->query("UPDATE ".$this->db->prefix()."inbox_account SET ".$set." WHERE rowid = ".((int) $this->box->id)));
		$this->box->fetch((int) $this->box->id);
	}

	/**
	 * @param int|null $from Days from today, null = none
	 * @param int      $to   Days from today
	 * @return void
	 */
	protected function away($from, $to = 0)
	{
		$this->sql($from === null ? 'away_from = NULL, away_to = NULL' : "away_from = '".InboxCommonAway::today($from)."', away_to = '".InboxCommonAway::today($to)."'");
	}

	/**
	 * @param int $from    Days from today
	 * @param int $to      Days from today
	 * @param int $status  Status
	 * @param int $halfday Half days
	 * @return int
	 */
	protected function leave($from, $to, $status = Holiday::STATUS_APPROVED, $halfday = 0)
	{
		static $n = 0;
		$p = $this->db->prefix();
		$this->assertNotFalse($this->db->query("INSERT INTO ".$p."holiday (ref, entity, fk_user, fk_type, date_create, description, date_debut, date_fin, halfday, statut, fk_validator) VALUES ('ZzH".(++$n)."', 1, ".((int) $this->owner->id).", 1,"
			." '".$this->db->idate(dol_now())."', '', '".InboxCommonAway::today($from)."', '".InboxCommonAway::today($to)."', ".((int) $halfday).", ".((int) $status).", 1)"), (string) $this->db->lasterror());

		return (int) $this->db->last_insert_id($p.'holiday');
	}

	/**
	 * @return string[] Details of the notifications in the bell
	 */
	protected function bell()
	{
		$out = array();
		foreach ((new InboxNotification($this->db))->listFor($this->owner)['items'] as $n) {
			if ($n['type'] === InboxAwayHoliday::TYPE) {
				$out[] = $n['detail'];
			}
		}

		return $out;
	}

	/**
	 * @param string $kind missing or stale
	 * @param int    $from Days from today
	 * @param int    $to   Days from today
	 * @return string
	 */
	protected static function detail($kind, $from, $to)
	{
		return $kind.' '.InboxCommonAway::today($from).' '.InboxCommonAway::today($to);
	}

	/**
	 * Access of the owner to his mailbox: what the bell says of it is hidden without
	 *
	 * @return InboxAwayHoliday
	 */
	protected function helper()
	{
		(new InboxAccess($this->db))->grant($this->admin, (int) $this->box->id, (int) $this->owner->id, 0, InboxAccess::LEVEL_MANAGE);
		InboxAccess::clearCache();

		return new InboxAwayHolidayEveryDay($this->db);
	}

	/**
	 * Approved only, soon only, three reminders at most, one line in the bell
	 *
	 * @return void
	 */
	public function testReminders()
	{
		$h = $this->helper();
		$uid = (int) $this->owner->id;
		$waiting = $this->leave(2, 5, Holiday::STATUS_VALIDATED);
		$this->assertSame(0, $h->checkUser($uid), 'not approved');
		$this->db->query("DELETE FROM ".$this->db->prefix()."holiday WHERE rowid = ".$waiting);

		$id = $this->leave(20, 25);
		$this->assertSame(0, $h->checkUser($uid), 'too early');
		$this->assertCount(1, $h->forOwner($this->owner, $this->box), 'seen in the mailbox already');
		$this->assertSame(array(), $h->forOwner($this->admin, $this->box), 'the leave is told to the owner only');

		// The days go by: the leave comes nearer, its dates being the same for the table
		$move = function ($from, $to) use ($id) {
			$p = $this->db->prefix();
			$set = array("'".InboxCommonAway::today($from)."'", "'".InboxCommonAway::today($to)."'");
			$this->db->query("UPDATE ".$p."holiday SET date_debut = ".$set[0].", date_fin = ".$set[1]." WHERE rowid = ".$id);
			$this->db->query("UPDATE ".$p."inbox_away_holiday SET date_from = ".$set[0].", date_to = ".$set[1]." WHERE fk_holiday = ".$id);
		};
		foreach (array(array(7, 1), array(5, 0), array(1, 1), array(1, 0), array(0, 1), array(-1, 0)) as $x) {
			$move($x[0], $x[0] + 5);
			$this->assertSame($x[1], $h->checkUser($uid), 'leave in '.$x[0].' day(s)');
			$this->assertCount(1, $this->bell(), 'one line only');
		}
		$this->assertSame(array(self::detail('missing', 0, 5)), $this->bell());

		// Answered: out of the bell; turned off by its owner: nothing said at once
		$this->away(-1, 4);
		$h->checkAccounts(array((int) $this->box->id));
		$this->assertSame(array(), $this->bell());
		$this->away(null);
		$h->checkAccounts(array((int) $this->box->id));
		$this->assertSame(array(), $this->bell());
	}

	/**
	 * Its own out of office and the common ones, alone or together; half days; two leaves
	 *
	 * @return void
	 */
	public function testCoverage()
	{
		$h = $this->helper();
		$uid = (int) $this->owner->id;
		$id = $this->leave(2, 9);
		$find = function () use ($h, $id) {
			foreach ($h->forOwner($this->owner, $this->box) as $x) {
				if ($x['holiday'] === $id) {
					return array($x['first'], $x['last'], $x['need'], $x['replaces']);
				}
			}
			return null;
		};
		$d = function ($n) {
			return InboxCommonAway::today($n);
		};
		$this->assertSame(array($d(2), $d(9), array($d(2), $d(9)), null), $find());
		$c = new InboxCommonAway($this->db);
		$data = array('label' => 'ZzAway', 'from' => $d(4), 'to' => $d(9), 'text' => 'x', 'subject' => 'x', 'days' => 1, 'accounts' => array((int) $this->box->id));
		$common = $c->save($this->admin, 0, $data, true);
		$this->assertGreaterThan(0, $common, $c->error);
		$this->assertSame(array($d(2), $d(3), array($d(2), $d(3)), null), $find(), 'the days left only');
		$this->away(2, 3);
		$this->assertNull($find(), 'both together');
		$this->away(null);
		$c->save($this->admin, $common, array('from' => $d(1)) + $data, true);
		$this->assertNull($find(), 'the common one alone');
		$this->assertSame(0, $h->checkUser($uid));
		// Refused by the server: it answers nothing
		$this->sql("common_away_state = 'foreign'");
		$this->assertNotNull($find());
		$this->sql("common_away_state = 'protected'");
		$this->assertNull($find());
		$this->assertSame(1, $c->turnOff($this->admin, $common));
		$this->assertSame(array(), $this->bell(), 'told by the next pass');
		$this->assertSame(1, $h->checkUser($uid));

		// Its out of office planned for other days would be replaced
		$this->away(30, 31);
		$this->assertSame(array('from' => $d(30), 'to' => $d(31)), $find()[3]);
		$this->away(null);

		// Half days are worked
		$p = $this->db->prefix();
		$this->db->query("UPDATE ".$p."holiday SET halfday = 2 WHERE rowid = ".$id);
		$this->assertSame(array($d(3), $d(8)), array_slice($find(), 0, 2));
		$this->db->query("UPDATE ".$p."holiday SET halfday = 1, date_fin = date_debut WHERE rowid = ".$id);
		$this->assertNull($find());
		$this->db->query("UPDATE ".$p."holiday SET halfday = 0, date_fin = '".$d(3)."' WHERE rowid = ".$id);

		// Two leaves in the same pass are two lines
		$this->leave(5, 6);
		$h->checkUser($uid);
		$this->assertEqualsCanonicalizing(array(self::detail('missing', 2, 3), self::detail('missing', 5, 6)), $this->bell());

		// Shared, without Sieve, module disabled: nothing
		foreach (array("type = 'shared'", "type = 'personal', sieve_port = 0") as $set) {
			$this->sql($set);
			$this->assertSame(array(), $h->forOwner($this->owner, $this->box));
		}
	}

	/**
	 * Week-ends and public holidays are not told
	 *
	 * @return void
	 */
	public function testWorkingDays()
	{
		$this->helper();
		$h = new InboxAwayHoliday($this->db);
		$in = function ($day) {
			return (int) round((strtotime($day.' 12:00:00 UTC') - strtotime(InboxCommonAway::today().' 12:00:00 UTC')) / 86400);
		};
		$this->leave($in('2041-12-25'), $in('2041-12-25'));
		$this->assertSame(array(), $h->forOwner($this->owner, $this->box), 'Christmas');
		// A Monday, to the Sunday
		$monday = $in('2041-03-04');
		$this->leave($monday, $monday + 6);
		$x = $h->forOwner($this->owner, $this->box)[0];
		$this->assertSame(array(InboxCommonAway::today($monday), InboxCommonAway::today($monday + 4)), array($x['first'], $x['last']));
		$this->away($monday, $monday + 4);
		$this->assertSame(array(), $h->forOwner($this->owner, $this->box), 'the week-end left alone');
	}

	/**
	 * « Not needed » and its undo; leave cancelled or moved with its answer left; never for an answer of another reason
	 *
	 * @return void
	 */
	public function testSkipAndStale()
	{
		$h = $this->helper();
		$uid = (int) $this->owner->id;
		$p = $this->db->prefix();
		$id = $this->leave(3, 6);
		$this->assertFalse($h->skip($this->admin, $this->box, $id, 'missing', true), 'the owner only');
		$this->assertFalse($h->skip($this->owner, $this->box, 999999999, 'missing', true));
		$this->assertSame(1, $h->checkUser($uid));
		$this->assertTrue($h->skip($this->owner, $this->box, $id, 'missing', true));
		$this->assertSame(array(), $this->bell());
		$this->assertTrue($h->forOwner($this->owner, $this->box)[0]['skip']);
		$this->assertTrue($h->skip($this->owner, $this->box, $id, 'missing', false));
		$this->assertFalse($h->forOwner($this->owner, $this->box)[0]['skip']);

		// Planned, then the leave is cancelled
		$this->away(3, 6);
		$this->assertSame(0, $h->checkUser($uid));
		$this->db->query("UPDATE ".$p."holiday SET statut = ".Holiday::STATUS_CANCELED." WHERE rowid = ".$id);
		$this->assertSame(1, $h->checkUser($uid));
		$this->assertSame(0, $h->checkUser($uid), 'told once');
		$this->assertSame(array(self::detail('stale', 3, 6)), $this->bell());
		$this->assertSame('stale', $h->forOwner($this->owner, $this->box)[0]['kind']);
		$this->away(null);
		$h->checkAccounts(array((int) $this->box->id));
		$this->assertSame(array(), $this->bell(), 'turned off: nothing left to say');

		// Out of office of another reason: not the business of the leaves
		$this->away(10, 12);
		$this->assertSame(0, $h->checkUser($uid));
		$this->assertSame(array(), $h->forOwner($this->owner, $this->box));

		// Approved again at other days: its answer is late
		$this->away(3, 6);
		$this->db->query("UPDATE ".$p."holiday SET statut = ".Holiday::STATUS_APPROVED.", date_debut = '".InboxCommonAway::today(12)."', date_fin = '".InboxCommonAway::today(14)."' WHERE rowid = ".$id);
		$this->assertSame(array('missing', 'stale'), array_column($h->forOwner($this->owner, $this->box), 'kind'));

		// Its mailbox or its user removed: nothing kept
		$this->box->status = InboxAccount::STATUS_DISABLED;
		$this->assertGreaterThan(0, $this->box->delete($this->admin), (string) $this->box->error);
		$this->assertSame(0, (int) $this->db->getRow("SELECT COUNT(*) as n FROM ".$p."inbox_away_holiday WHERE fk_user = ".$uid)->n);
	}

	/**
	 * The trigger of the leaves, and the job
	 *
	 * @return void
	 */
	public function testTriggerAndJob()
	{
		global $conf, $langs;

		require_once __DIR__.'/../../core/triggers/interface_95_modInbox_InboxTriggers.class.php';
		$this->helper();
		$o = new Holiday($this->db);
		$this->assertGreaterThan(0, $o->fetch($this->leave(1, 12)));
		$this->assertSame(0, (new InterfaceInboxTriggers($this->db))->runTrigger('HOLIDAY_APPROVE', $o, $this->admin, $langs, $conf));
		$this->assertCount(1, $this->bell());
		$this->assertStringStartsWith('missing ', $this->bell()[0]);
		$n = (new InboxNotification($this->db))->listFor($this->owner)['items'][0];
		$this->assertStringNotContainsString('InboxNotif', InboxNotification::textOf($n, $langs));
		$h = new InboxAwayHoliday($this->db);
		$this->assertSame(0, $h->cronRun());
		$this->assertCount(1, $this->bell(), 'not told again');
		// Old lines go
		$p = $this->db->prefix();
		$this->db->query("UPDATE ".$p."holiday SET date_debut = '2020-01-01', date_fin = '2020-01-02' WHERE rowid = ".((int) $o->id));
		$this->db->query("UPDATE ".$p."inbox_away_holiday SET date_from = '2020-01-01', date_to = '2020-01-02' WHERE fk_holiday = ".((int) $o->id));
		$h->cronRun();
		$this->assertSame(0, (int) $this->db->getRow("SELECT COUNT(*) as n FROM ".$p."inbox_away_holiday WHERE fk_holiday = ".((int) $o->id))->n);
		$this->assertSame(array(), $this->bell());
	}
}
