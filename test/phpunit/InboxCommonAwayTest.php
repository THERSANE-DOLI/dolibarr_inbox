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
 * \file    inbox/test/phpunit/InboxCommonAwayTest.php
 * \ingroup inbox
 * \brief   Common out of office (1.187.0): script, mailboxes, states, and real deliveries on the local Dovecot
 */

// From the command line only, never from the web: test/ stays in the Git branches
if (PHP_SAPI !== 'cli') {
	http_response_code(404);
	exit;
}

require_once __DIR__.'/InboxImapTestCase.php';
dol_include_once('/inbox/class/inboxrules.class.php');
dol_include_once('/inbox/class/inboxcommonaway.class.php');

/**
 * The script needs nothing; the server part needs dev/dovecot/run.sh
 */
class InboxCommonAwayTest extends InboxImapTestCase
{
	const EXT = array('fileinto', 'vacation', 'variables', 'date', 'relational', 'include');

	/** @var InboxAccount|null Mailbox whose scripts are removed after the test */
	protected $sieveBox = null;

	/**
	 * @return void
	 */
	protected function tearDown(): void
	{
		if ($this->sieveBox) {
			$this->db->query("UPDATE ".$this->db->prefix()."inbox_account SET protected = 0 WHERE rowid = ".((int) $this->sieveBox->id));
			$this->sieve(function ($s) {
				$s->setActive('');
				foreach ((array) $s->listScripts() as $x) {
					$s->deleteScript($x['name']);
				}
			});
		}
		parent::tearDown();
	}

	/**
	 * @param callable $do Given the session
	 * @return mixed
	 */
	protected function sieve($do)
	{
		$error = '';
		$s = InboxConnectorFactory::forAccount($this->db, $this->sieveBox, $error)->sieveSession($error);
		$this->assertNotNull($s, $error);
		$out = $do($s);
		$s->close();

		return $out;
	}

	/**
	 * @param string $label Name
	 * @param int[]  $ids   Mailboxes
	 * @param array  $more  Other values
	 * @return array<string,mixed>
	 */
	protected static function data($label, array $ids, array $more = array())
	{
		return $more + array('label' => $label, 'from' => InboxCommonAway::today(-1), 'to' => InboxCommonAway::today(3), 'subject' => 'Fermeture', 'text' => 'Nous sommes "fermés" ${env.x}.', 'days' => 1, 'accounts' => $ids);
	}

	/**
	 * @param InboxCommonAway $c  Helper
	 * @param int             $id Common out of office
	 * @param int             $a  Mailbox
	 * @return array<string,mixed>
	 */
	protected function rowOf(InboxCommonAway $c, $id, $a)
	{
		$list = $c->accounts($c->fetch($id));

		return $list[array_search((int) $a, array_column($list, 'id'), true)];
	}

	/**
	 * @return void
	 */
	public function testScript()
	{
		$item = array('id' => 12, 'from' => '2026-12-24', 'to' => '2027-01-02', 'subject' => 'Fermeture', 'text' => 'Bonnes "fêtes" ${x}', 'days' => 2);
		$common = array('items' => array($item, array('id' => 13, 'from' => '2027-08-01', 'to' => '2027-08-15') + $item), 'hash' => 'abc123', 'addresses' => array(self::BOX));
		$away = array('on' => true, 'from' => '2026-12-28', 'to' => '2026-12-30', 'subject' => 'Absence', 'text' => 'Moi', 'days' => 1, 'addr' => array(self::BOX));
		$meta = array('saved' => 1, 'by' => 'x');

		$both = InboxRules::script(array(), $away, array(), 'Trash', self::EXT, '', $meta, null, $common);
		$this->assertSame(3, substr_count($both, 'vacation :days'));
		$this->assertSame(2, substr_count($both, "\r\nelsif allof("), 'one answer only on a mail');
		$this->assertLessThan(strpos($both, 'inbox-common-12'), strpos($both, '"Moi"'), 'the mailbox first');
		$this->assertStringContainsString(':handle "inbox-common-13"', $both);
		$this->assertStringContainsString('"Bonnes \\"fêtes\\" $ {x}"', $both, 'escaped, no variable');
		$this->assertSame(1, substr_count($both, 'set "insubject"'));
		$back = InboxRules::read($both);
		$this->assertSame('abc123', $back['common']);
		$this->assertFalse($back['edited']);
		$this->assertSame('Moi', $back['away']['text'], 'the common one is not read as the one of the mailbox');

		$alone = InboxRules::script(array(), InboxRules::defaultAway(), array(), 'Trash', self::EXT, '', $meta, null, $common);
		$this->assertStringContainsString('if allof(currentdate :value "ge" "date" "2026-12-24"', $alone);
		$this->assertFalse(InboxRules::read($alone)['away']['on']);

		// Without the dates it would answer at once
		$this->assertStringNotContainsString('inbox-common', InboxRules::script(array(), $away, array(), 'Trash', array('vacation'), '', $meta, null, $common));
		// Nothing common: same script as before
		$none = InboxRules::script(array(), $away, array(), 'Trash', self::EXT, '', $meta);
		$this->assertSame('', InboxRules::read($none)['common']);
		$this->assertSame($none, InboxRules::script(array(), $away, array(), 'Trash', self::EXT, '', $meta, null, array('items' => array(), 'hash' => '', 'addresses' => array())));
	}

	/**
	 * What is refused, the overlap, the mailboxes that cannot answer, the way out of a manager
	 *
	 * @return void
	 */
	public function testChecks()
	{
		$a = $this->ready();
		$c = new InboxCommonAway($this->db);
		$ids = array((int) $a->id);
		$this->assertSame(-1, $c->save($this->admin, 0, self::data('', $ids), false), 'no name');
		$this->assertSame(-1, $c->save($this->admin, 0, self::data('ZzAway', $ids, array('to' => '2020-01-01', 'from' => '2019-12-01')), true), 'over');
		$this->assertSame(-1, $c->save($this->admin, 0, self::data('ZzAway', $ids, array('text' => ' ')), true), 'no text');
		$this->assertSame(-1, $c->save($this->admin, 0, self::data('ZzAway', array(999999999)), true), 'unknown mailbox');
		$this->assertSame(-1, $c->save($this->admin, 0, self::data('ZzAway', $ids, array('from' => '2026-02-31')), true), 'not a date');
		$this->assertSame(-4, $c->save($this->admin, 999999999, self::data('ZzAway', $ids), false));

		// A draft may be half filled, and writes nothing
		$id = $c->save($this->admin, 0, self::data('ZzAway one', $ids, array('text' => '', 'from' => '', 'to' => '')), false);
		$this->assertGreaterThan(0, $id, $c->error);
		$this->assertSame('draft', $c->fetch($id)['phase']);
		$this->assertSame('', $c->forScript($a->id, $ids)['hash']);
		$this->assertSame($id, $c->save($this->admin, $id, self::data('ZzAway one', $ids), true), $c->error);
		$this->assertSame('running', $c->fetch($id)['phase']);
		$this->assertSame('pending', $this->rowOf($c, $id, $a->id)['state']);
		$this->assertSame(1, count($c->forScript($a->id, $ids)['items']));

		// Same dates, same mailbox
		$this->assertSame(-1, $c->save($this->admin, 0, self::data('ZzAway two', $ids), true));
		$this->assertStringContainsString('ZzAway one', $c->error);
		$later = $c->save($this->admin, 0, self::data('ZzAway two', $ids, array('from' => InboxCommonAway::today(10), 'to' => InboxCommonAway::today(12))), true);
		$this->assertGreaterThan(0, $later, $c->error);
		$this->assertSame(2, count($c->forScript($a->id, $ids)['items']));
		$this->assertSame(-1, $c->delete($id), 'turned on: not deleted');

		// Out by a manager of the mailbox: the others cannot put it back
		$this->assertSame(1, $c->setOut($this->admin, $a, $id, true));
		$this->assertTrue($this->rowOf($c, $id, $a->id)['left']);
		$this->assertSame(-1, $c->save($this->admin, $id, self::data('ZzAway one', $ids), true), 'no mailbox left');
		$this->assertSame(-4, $c->setOut($this->admin, $a, $id, true), 'already out');
		$this->assertSame(1, $c->setOut($this->admin, $a, $id, false));
		$this->assertTrue($this->rowOf($c, $id, $a->id)['in']);
		// Taken out by the managers: not put back from the mailbox
		$this->db->query("UPDATE ".$this->db->prefix()."inbox_common_away_account SET status = 0 WHERE fk_common_away = ".$id);
		$this->assertSame(-4, $c->setOut($this->admin, $a, $id, false));

		// Known obstacles
		$p = $this->db->prefix();
		$this->db->query("UPDATE ".$p."inbox_account SET sieve_port = 0 WHERE rowid = ".((int) $a->id));
		$this->assertSame('nosieve', $this->rowOf($c, $id, $a->id)['blocked']);
		$this->db->query("UPDATE ".$p."inbox_account SET sieve_port = 14190, server_info = '".$this->db->escape(json_encode(array('sieve' => array('extensions' => array('vacation'))))) ."' WHERE rowid = ".((int) $a->id));
		$this->assertSame('nodate', $this->rowOf($c, $id, $a->id)['blocked']);
		$this->db->query("UPDATE ".$p."inbox_account SET protected = 1 WHERE rowid = ".((int) $a->id));
		$this->assertSame('nodate', $this->rowOf($c, $id, $a->id)['blocked'], 'the protection hides no other obstacle');
		$this->db->query("UPDATE ".$p."inbox_account SET server_info = NULL WHERE rowid = ".((int) $a->id));
		$this->assertSame('', $this->rowOf($c, $id, $a->id)['blocked'], 'protected: written by one of its managers');
		$this->assertTrue($this->rowOf($c, $id, $a->id)['protected']);

		$this->assertSame(1, $c->turnOff($this->admin, $later));
		$this->assertSame(1, $c->delete($later), 'no server holds it');
	}

	/**
	 * Several languages in one answer (1.188.0)
	 *
	 * @return void
	 */
	public function testLanguages()
	{
		$en = array('lang' => 'en', 'text' => "Closed.\n");
		$this->assertSame(" Fermé. ", InboxCommonAway::fullText('fr', ' Fermé. ', array()), 'one language: as typed, without its name');
		$this->assertSame("Français\n\nFermé.\n\n----------\n\nEnglish\n\nClosed.", InboxCommonAway::fullText('fr', "Fermé.\n", array($en)));
		$this->assertSame('Fermé.', InboxCommonAway::fullText('fr', 'Fermé.', array(array('lang' => 'en', 'text' => ' '))));

		$a = $this->ready();
		$ids = array((int) $a->id);
		$c = new InboxCommonAway($this->db);
		$id = $c->save($this->admin, 0, self::data('ZzAway', $ids, array('text' => 'Fermé.', 'lang' => 'fr')), true);
		$this->assertGreaterThan(0, $id, $c->error);
		$before = $c->forScript($a->id, $ids);
		$this->assertSame('Fermé.', $before['items'][0]['text']);
		$this->assertSame($id, $c->save($this->admin, $id, self::data('ZzAway', $ids, array('text' => 'Fermé.', 'lang' => 'fr', 'texts' => array($en, array('lang' => 'xx', 'text' => 'no')))), true), $c->error);
		$after = $c->forScript($a->id, $ids);
		$this->assertStringContainsString("English\n\nClosed.", $after['items'][0]['text']);
		$this->assertNotSame($before['hash'], $after['hash'], 'to be written again');
		$this->assertSame(array($en), $c->fetch($id)['texts'], 'unknown language dropped');
		$this->assertSame('fr', $c->fetch($id)['lang']);
		$this->assertSame($after['items'][0]['text'], $c->forAccount($a->id)[0]['full']);

		$this->assertSame(-1, $c->save($this->admin, $id, self::data('ZzAway', $ids, array('lang' => 'en', 'texts' => array($en))), true), 'twice');
		$this->assertStringContainsString('English', $c->error);
		$this->assertSame(-1, $c->save($this->admin, $id, self::data('ZzAway', $ids, array('lang' => 'fr', 'texts' => array(array('lang' => 'de', 'text' => ' ')))), true), 'empty');
		$this->assertStringContainsString('Deutsch', $c->error);
		$this->assertSame(array($en), $c->fetch($id)['texts'], 'refused: nothing changed');
	}

	/**
	 * Protected mailbox (1.188.0): never by the scheduled job, written and taken off in the session of a manager who
	 * unlocked it, not by a colleague of a lower level. The folders come from the server when nothing is in the index
	 *
	 * @return void
	 */
	public function testProtected()
	{
		require_once __DIR__.'/../../class/inboxprotect.class.php';
		$p = $this->db->prefix();
		$a = $this->ready();
		$this->sieveBox = $a;
		$c = new InboxCommonAway($this->db);
		$r = new InboxRules($this->db);
		$access = new InboxAccess($this->db);
		$reader = $this->user('reader');
		$access->grant($this->admin, $a->id, $reader->id, 0, InboxAccess::LEVEL_SEND);
		$access->grant($this->admin, $a->id, $this->admin->id, 0, InboxAccess::LEVEL_MANAGE);
		InboxAccess::clearCache();
		$rules = $r->cleanRules($a, array(array('name' => 'ZzDel', 'on' => 1, 'conds' => array(array('f' => 'from', 'op' => 'contains', 'v' => 'zz')), 'acts' => array(array('a' => 'delete')))));
		$this->assertNotNull($r->save($this->admin, $a, $rules, InboxRules::defaultAway(), false), $r->errorCode.' '.$r->error);
		$trash = function ($text) {
			return preg_match('/# rule: ZzDel.*?(fileinto[^;]*;)/s', $text, $m) ? $m[1] : '';
		};
		$wantedTrash = $trash((string) $r->scriptText($a, 'inbox'));
		$this->assertNotSame('', $wantedTrash);

		foreach (array('password', 'content') as $level) {
			InboxProtect::lockAll();
			$this->db->query("UPDATE ".$p."inbox_account SET protected = 1, protect_level = '".$level."', imap_password = NULL WHERE rowid = ".((int) $a->id));
			if ($level === 'content') {
				$this->db->query("UPDATE ".$p."inbox_folder SET status = 0 WHERE fk_account = ".((int) $a->id));
			}
			$id = $c->save($this->admin, 0, self::data('ZzAway '.$level, array((int) $a->id)), true);
			$this->assertGreaterThan(0, $id, $c->error);
			$c->applyAll(microtime(true) + 30);
			$this->assertSame('protected', $this->rowOf($c, $id, $a->id)['state']);
			$this->assertSame(0, $c->applyAll(microtime(true) + 30, $this->admin), 'locked: nothing tried');

			InboxProtect::unlock((int) $a->id, array('imap' => self::BOX_PASSWORD));
			$this->assertSame(0, $c->applyAll(microtime(true) + 30, $reader), 'not a manager of the mailbox');
			$c->apply($this->again($a), $reader);
			$this->assertSame('protected', $this->rowOf($c, $id, $a->id)['state']);
			$this->assertSame(1, $c->applyAll(microtime(true) + 30, $this->admin), 'at once, whatever the last try');
			$this->assertSame('ok', $this->rowOf($c, $id, $a->id)['state'], $level.' '.$this->rowOf($c, $id, $a->id)['error']);
			$text = (string) (new InboxRules($this->db))->scriptText($this->again($a), 'inbox');
			$this->assertStringContainsString('inbox-common-'.$id, $text);
			$this->assertSame($wantedTrash, $trash($text), $level.': the rule deletes in the same folder');
			$this->assertSame(0, $c->applyAll(microtime(true) + 30, $this->admin), 'nothing more to do');

			// Turned off while locked: answers still, said so, until a manager comes back
			InboxProtect::lockAll();
			$this->assertSame(1, $c->turnOff($this->admin, $id));
			$c->applyAll(microtime(true) + 30);
			$this->assertTrue($this->rowOf($c, $id, $a->id)['still']);
			InboxProtect::unlock((int) $a->id, array('imap' => self::BOX_PASSWORD));
			$this->assertSame(1, $c->applyAll(microtime(true) + 30, $this->admin));
			$this->assertFalse($this->rowOf($c, $id, $a->id)['still']);
			$this->assertStringNotContainsString('inbox-common-', (string) (new InboxRules($this->db))->scriptText($this->again($a), 'inbox'));
		}
		InboxProtect::lockAll();
		$this->db->query("UPDATE ".$p."inbox_account SET protected = 0, imap_password = '".$this->db->escape($a->imap_password)."' WHERE rowid = ".((int) $a->id));
	}

	/**
	 * The owner of a personal mailbox is told once
	 *
	 * @return void
	 */
	public function testOwnerTold()
	{
		$a = $this->ready();
		$p = $this->db->prefix();
		$owner = $this->user('owner');
		$this->db->query("UPDATE ".$p."inbox_account SET type = 'personal', fk_user_owner = ".((int) $owner->id)." WHERE rowid = ".((int) $a->id));
		$c = new InboxCommonAway($this->db);
		$id = $c->save($this->admin, 0, self::data('ZzAway', array((int) $a->id)), true);
		$this->assertGreaterThan(0, $id, $c->error);
		$count = function () use ($p, $owner) {
			return (int) $this->db->getRow("SELECT COUNT(*) as n FROM ".$p."inbox_notification WHERE type = 'common_away' AND fk_user = ".((int) $owner->id))->n;
		};
		$this->assertSame(1, $count());
		$this->db->query("UPDATE ".$p."inbox_notification SET date_creation = '2026-01-01 00:00:00' WHERE fk_user = ".((int) $owner->id));
		$c->save($this->admin, $id, self::data('ZzAway', array((int) $a->id), array('text' => 'autre')), true);
		$this->assertSame(1, $count(), 'not again when the text changes');
		$this->assertFalse(InboxCommonAway::isManager($owner));
		// The mailbox deleted leaves nothing behind
		$b = $this->again($a);
		$b->status = InboxAccount::STATUS_DISABLED;
		$this->assertGreaterThan(0, $b->delete($this->admin), (string) $b->error);
		$this->assertSame(0, (int) $this->db->getRow("SELECT COUNT(*) as n FROM ".$p."inbox_common_away_account WHERE fk_common_away = ".$id)->n);
	}

	/**
	 * Written by the scheduled job, kept by the rules and the out of office saved, back after an undo, taken off
	 *
	 * @return void
	 */
	public function testServer()
	{
		$a = $this->ready();
		$this->sieveBox = $a;
		$c = new InboxCommonAway($this->db);
		$r = new InboxRules($this->db);
		$rules = $r->cleanRules($a, array(array('name' => 'ZzRule', 'on' => 1, 'conds' => array(array('f' => 'from', 'op' => 'contains', 'v' => 'zz')), 'acts' => array(array('a' => 'read')))));
		$away = $r->cleanAway($a, array('on' => 1, 'from' => '2099-01-01', 'to' => '2099-01-05', 'subject' => 'Absence', 'text' => 'Moi', 'addr' => array(self::BOX)));
		$this->assertNotNull($r->save($this->admin, $a, $rules, $away, false), $r->errorCode.' '.$r->error);

		$id = $c->save($this->admin, 0, self::data('ZzAway', array((int) $a->id)), true);
		$this->assertGreaterThan(0, $id, $c->error);
		$this->assertGreaterThan(0, $c->applyAll(microtime(true) + 30));
		$this->assertSame('ok', $this->rowOf($c, $id, $a->id)['state'], $this->rowOf($c, $id, $a->id)['error']);
		$held = function () use ($r, $a) {
			return strpos((string) $r->scriptText($a, 'inbox'), 'inbox-common-') !== false;
		};
		$this->assertTrue($held());
		$st = $r->load($a);
		$this->assertSame('ok', $st['state'], 'not seen as changed outside inbox');
		$this->assertSame($rules, $st['rules']);
		$this->assertSame($away, $st['away'], 'its own out of office untouched');
		$this->assertArrayHasKey((int) $a->id, $c->banner(array((int) $a->id)));
		$this->assertSame(0, $c->applyAll(microtime(true) + 30), 'nothing more to do');

		// Saving the rules keeps it; the previous version, from before, gets it back
		$this->assertNotNull($r->save($this->admin, $a, array(), $away, false), $r->error);
		$this->assertTrue($held());
		$this->sieve(function ($s) use ($rules, $away) {
			$s->putScript('inbox-prev', InboxRules::script($rules, $away, array(), 'Trash', $s->extensions, '', array('saved' => 1, 'by' => 'x')));
		});
		$this->assertSame($rules, $r->undo($this->admin, $a)['rules']);
		$this->assertTrue($held(), 'written again after the undo');

		// Its server cannot be reached: said to answer still
		$p = $this->db->prefix();
		$this->db->query("UPDATE ".$p."inbox_account SET sieve_port = 1 WHERE rowid = ".((int) $a->id));
		$this->assertSame(1, $c->turnOff($this->admin, $id));
		$c->applyAll(microtime(true) + 30);
		$this->assertTrue($this->rowOf($c, $id, $a->id)['still']);
		$this->assertSame(1, $c->fetchAll(10)[array_search($id, array_column($c->fetchAll(10), 'id'), true)]['still']);
		$this->assertSame(-1, $c->delete($id), 'a server still holds it');
		$this->assertSame(0, $c->applyAll(microtime(true) + 30), 'not tried again before an hour');
		$this->db->query("UPDATE ".$p."inbox_account SET sieve_port = ".self::SIEVE_PORT.", common_away_date = '2026-01-01 00:00:00' WHERE rowid = ".((int) $a->id));
		$this->assertSame(1, $c->applyAll(microtime(true) + 30));
		$this->assertFalse($this->rowOf($c, $id, $a->id)['still']);
		$this->assertFalse($held());
		$this->assertSame($rules, $r->load($a)['rules']);
		$this->assertSame($away, $r->load($a)['away']);
		$this->assertFalse($c->isTracked($a->id));
		$this->assertSame(array(), $c->banner(array((int) $a->id)));
		$this->assertSame(1, $c->delete($id), $c->error);

		// Never written, then turned off: not tried for ever
		$this->db->query("UPDATE ".$p."inbox_account SET sieve_port = 1 WHERE rowid = ".((int) $a->id));
		$id = $c->save($this->admin, 0, self::data('ZzAway', array((int) $a->id)), true);
		$c->apply($a = $this->again($a));
		$this->assertSame('error', $this->rowOf($c, $id, $a->id)['state']);
		$c->turnOff($this->admin, $id);
		$c->apply($a);
		$this->assertFalse($c->isTracked($a->id));
	}

	/**
	 * @param InboxAccount $a Mailbox
	 * @return InboxAccount Read again
	 */
	protected function again(InboxAccount $a)
	{
		$b = new InboxAccount($this->db);
		$b->fetch($a->id);

		return $b;
	}

	/**
	 * Never over a script of another tool; never beside a script that answers by itself
	 *
	 * @return void
	 */
	public function testForeign()
	{
		$a = $this->ready();
		$this->sieveBox = $a;
		$c = new InboxCommonAway($this->db);
		$r = new InboxRules($this->db);
		$old = "require \"vacation\";\r\nvacation \"ancien\";\r\n";
		$this->sieve(function ($s) use ($old) {
			$s->putScript('zzancien', $old);
			$s->setActive('zzancien');
		});
		$id = $c->save($this->admin, 0, self::data('ZzAway', array((int) $a->id)), true);
		$c->apply($a);
		$this->assertSame('foreign', $this->rowOf($c, $id, $a->id)['state']);
		// The user keeps it under the rules of inbox: it answers by itself
		$this->assertNotNull($r->save($this->admin, $a, array(), InboxRules::defaultAway(), false), $r->error);
		$this->assertSame('foreign', $this->rowOf($c, $id, $a->id)['state']);
		$this->assertStringNotContainsString('inbox-common-', (string) $r->scriptText($a, 'inbox'));
		// It no longer answers
		$this->sieve(function ($s) {
			$s->putScript('zzancien', "# vacation removed\r\nkeep;\r\n");
		});
		$c->apply($a);
		$this->assertSame('ok', $this->rowOf($c, $id, $a->id)['state']);

		// Changed outside inbox: left as it is
		$this->sieve(function ($s) {
			$s->putScript('inbox', $s->getScript('inbox')."# by hand\r\n");
		});
		$c->turnOff($this->admin, $id);
		$c->apply($a);
		$this->assertStringContainsString('# by hand', (string) $r->scriptText($a, 'inbox'));
		$this->assertTrue($this->rowOf($c, $id, $a->id)['still'], 'its server still answers');
	}

	/**
	 * A writer waits for the other one, and gives up without writing
	 *
	 * @return void
	 */
	public function testLock()
	{
		$a = $this->ready();
		$this->sieveBox = $a;
		$r = new InboxRules($this->db);
		$p = $this->db->prefix();
		$this->db->query("UPDATE ".$p."inbox_account SET rules_lock = '".$this->db->idate(dol_now())."' WHERE rowid = ".((int) $a->id));
		$this->assertNull($r->save($this->admin, $a, array(), InboxRules::defaultAway(), false));
		$this->assertSame('busy', $r->errorCode);
		// Left by a request that died
		$this->db->query("UPDATE ".$p."inbox_account SET rules_lock = '".$this->db->idate(dol_now() - 600)."' WHERE rowid = ".((int) $a->id));
		$this->assertNotNull($r->save($this->admin, $a, array(), InboxRules::defaultAway(), false), $r->error);
		$this->assertNull($this->db->getRow("SELECT rules_lock FROM ".$p."inbox_account WHERE rowid = ".((int) $a->id))->rules_lock, 'given back');
	}

	/**
	 * Real mails delivered with the script run, the answers read in Mailpit
	 *
	 * @return void
	 */
	public function testDelivery()
	{
		$a = $this->ready();
		$this->sieveBox = $a;
		$tool = dirname(__DIR__, 2).'/dev/dovecot/deliver.sh';
		if (!is_file($tool) || !@file_get_contents('http://127.0.0.1:18025/api/v1/info')) {
			$this->markTestSkipped('Mailpit not running (dev/dovecot/run.sh)');
		}
		$run = uniqid('zz');
		$send = function ($who) use ($tool, $run) {
			$from = $run.$who.'@example.invalid';
			$mail = "From: ".$from."\r\nTo: ".self::BOX."\r\nSubject: Devis\r\nMessage-ID: <".uniqid('del').self::MARK.">\r\n\r\nBonjour\r\n";
			$h = popen('sh '.escapeshellarg($tool).' '.escapeshellarg(self::BOX).' '.escapeshellarg($from).' 2>/dev/null', 'w');
			fwrite($h, $mail);
			$this->assertSame(0, pclose($h), 'delivered');
			usleep(500000);
			$found = json_decode((string) file_get_contents('http://127.0.0.1:18025/api/v1/search?query='.urlencode('to:"'.$from.'"')), true);
			return array_column((array) $found['messages'], 'Subject');
		};
		$c = new InboxCommonAway($this->db);
		$r = new InboxRules($this->db);
		$id = $c->save($this->admin, 0, self::data('ZzAway', array((int) $a->id)), true);
		$c->apply($a);
		$this->assertSame(array('Fermeture : Devis'), $send('a'));
		$this->assertCount(1, $send('a'), 'one answer per sender');
		$c->save($this->admin, $id, self::data('ZzAway', array((int) $a->id), array('text' => 'Corrigé')), true);
		$c->apply($a);
		$this->assertCount(1, $send('a'), 'a text corrected is not sent again');
		// Both cover today: the one of the mailbox answers, alone
		$own = $r->cleanAway($a, array('on' => 1, 'from' => InboxCommonAway::today(-1), 'to' => InboxCommonAway::today(1), 'subject' => 'Absence', 'text' => 'Moi', 'addr' => array(self::BOX)));
		$this->assertNotNull($r->save($this->admin, $a, array(), $own, false), $r->error);
		$this->assertSame(array('Absence : Devis'), $send('b'));
		// Turned off: nobody answers
		$this->assertNotNull($r->save($this->admin, $a, array(), InboxRules::defaultAway(), false), $r->error);
		$c->turnOff($this->admin, $id);
		$c->apply($a);
		$this->assertSame(array(), $send('c'));
	}

	/**
	 * @param InboxAccount $a         Mailbox
	 * @param string       $signature Signature of its default identity
	 * @return InboxIdentity
	 */
	protected function signed(InboxAccount $a, $signature)
	{
		$i = new InboxIdentity($this->db);
		$i->fk_account = (int) $a->id;
		$i->email = self::BOX;
		$i->name = 'Équipe <R&D>';
		$i->signature = $signature;
		$i->is_default = 1;
		$i->status = 1;
		$this->assertGreaterThan(0, $i->create($this->admin), $i->error);

		return $i;
	}

	/**
	 * Message with its layout (1.190.0): variables, signature, languages, always the same bytes
	 *
	 * @return void
	 */
	public function testMessage()
	{
		global $user, $langs;

		$a = $this->ready();
		$this->db->query("DELETE FROM ".$this->db->prefix()."inbox_identity WHERE fk_account = ".((int) $a->id));
		$m = new InboxAwayMessage($this->db);
		$html = '<p>Fermé "Noël" ${env.x}, __INBOX_IDENTITY_NAME__</p><p>__INBOX_SIGNATURE__</p>';
		$this->assertFalse($m->render($a, $html)['signature']);
		$this->assertStringNotContainsString('__', $m->render($a, $html)['html'], 'no signature: nothing in its place');

		$this->signed($a, '<table><tr><td>__MYCOMPANY_NAME__ __INBOX_IDENTITY_EMAIL__ [__USER_LASTNAME__][__ZZ_NOTHING__]</td></tr></table>');
		$keep = array($user, $langs);
		$r = $m->render($a, $html);
		$this->assertSame($keep, array($user, $langs), 'user and language given back');
		$this->assertTrue($r['signature']);
		$this->assertStringContainsString('Équipe &lt;R&amp;D&gt;', $r['html']);
		$this->assertStringContainsString('<div class="inbox-signature"><table', $r['html'], 'not inside a paragraph');
		$this->assertStringContainsString(self::BOX.' [][]', $r['html'], 'nothing of a user, nothing unknown');
		$this->assertSame(array('USER_LASTNAME', 'ZZ_NOTHING'), $r['lost']);
		$this->assertStringContainsString(getDolGlobalString('MAIN_INFO_SOCIETE_NOM'), html_entity_decode($r['html']));

		$this->assertSame(array(), InboxAwayMessage::refused($html));
		$this->assertSame(array('USER_LASTNAME', 'THIRDPARTY_NAME', 'DAY', 'ZZ'), InboxAwayMessage::refused('__USER_LASTNAME__ __THIRDPARTY_NAME__ __DAY__ __ZZ__ __MYCOMPANY_NAME__'));
		$this->assertTrue(InboxAwayMessage::isEmpty('<p>&nbsp;</p><p>__INBOX_SIGNATURE__</p>'));
		$this->assertSame('', InboxAwayMessage::clean(str_repeat('x', InboxAwayMessage::MAX_HTML + 1)));
		$this->assertStringNotContainsString('script', InboxAwayMessage::clean('<p onclick="x()">a</p><script>x()</script>'));

		// Same bytes each time; nothing for Sieve to replace; the pictures inside
		$pic = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
		$with = $r['html'].'<img src="data:image/png;base64,'.$pic.'"><img src="data:image/png;base64,'.$pic.'">';
		$mime = InboxAwayMessage::mime($with);
		$this->assertSame($mime, InboxAwayMessage::mime($with));
		$this->assertStringNotContainsString('${', $mime);
		$this->assertSame(1, substr_count($mime, 'Content-ID:'), 'the same picture once');
		$this->assertLessThanOrEqual(120, max(array_map('strlen', explode("\r\n", $mime))));

		$full = InboxCommonAway::fullHtml('fr', '<p>Fermé</p><p>__INBOX_SIGNATURE__</p>', array(array('lang' => 'en', 'text' => '<p>Closed __INBOX_SIGNATURE__</p>'), array('lang' => 'de', 'text' => '<p></p>')));
		$this->assertSame(1, substr_count($full, '__INBOX_SIGNATURE__'), 'signed once');
		$this->assertStringEndsWith('<p>__INBOX_SIGNATURE__</p>', $full);
		$this->assertStringContainsString('English', $full);
		$this->assertStringNotContainsString('Deutsch', $full);
	}

	/**
	 * No subject: « Re: »; a plain text of before keeps its script
	 *
	 * @return void
	 */
	public function testScriptMessage()
	{
		$meta = array('saved' => 1, 'by' => 'x');
		$away = array('on' => true, 'from' => '2026-12-28', 'to' => '2026-12-30', 'subject' => 'Absence', 'text' => 'Moi', 'days' => 1, 'addr' => array(self::BOX));
		$plain = InboxRules::script(array(), $away, array(), 'Trash', self::EXT, '', $meta);
		$this->assertStringContainsString("# Out of office\r\nif header :matches \"subject\" \"*\" { set \"insubject\" \"\${1}\"; }\r\nif allof(", $plain);
		$this->assertStringContainsString("{\r\n\tvacation :days 1 :addresses \"".self::BOX."\" :subject \"Absence : \${insubject}\" \"Moi\";\r\n}", $plain);
		$this->assertStringNotContainsString('resubject', $plain);
		$this->assertSame('', InboxRules::read($plain)['own']);

		$re = InboxRules::script(array(), array('subject' => '') + $away, array(), 'Trash', self::EXT, '', $meta);
		$this->assertStringContainsString(':subject "Re: ${resubject}"', $re);
		$this->assertStringNotContainsString(':subject', InboxRules::script(array(), array('subject' => '') + $away, array(), 'Trash', array('vacation'), '', $meta), 'the server writes it');

		$own = array('hash' => sha1('x'), 'mime' => 'Content-Type: text/plain');
		$html = InboxRules::script(array(), array('html' => 1, 'text' => '<p>__INBOX_SIGNATURE__</p>') + $away, array(), 'Trash', self::EXT, '', $meta + array('own' => $own));
		$this->assertStringContainsString(':handle "inbox-away-2026-12-28"', $html);
		$this->assertStringContainsString(':mime "Content-Type: text/plain"', $html);
		$back = InboxRules::read($html);
		$this->assertSame(sha1('x'), $back['own']);
		$this->assertFalse($back['edited']);
		$this->assertSame('<p>__INBOX_SIGNATURE__</p>', $back['away']['text'], 'the message typed is kept, not the one filled');
	}

	/**
	 * Layout and signature delivered for real, the signature changed since, the one of the mailbox and the common one
	 *
	 * @return void
	 */
	public function testDeliveryHtml()
	{
		$a = $this->ready();
		$this->sieveBox = $a;
		$tool = dirname(__DIR__, 2).'/dev/dovecot/deliver.sh';
		if (!is_file($tool) || !@file_get_contents('http://127.0.0.1:18025/api/v1/info')) {
			$this->markTestSkipped('Mailpit not running (dev/dovecot/run.sh)');
		}
		$this->db->query("DELETE FROM ".$this->db->prefix()."inbox_identity WHERE fk_account = ".((int) $a->id));
		$identity = $this->signed($a, '<b>Signature une</b>');
		$run = uniqid('zh');
		$send = function ($who, $subject) use ($tool, $run) {
			$from = $run.$who.'@example.invalid';
			$h = popen('sh '.escapeshellarg($tool).' '.escapeshellarg(self::BOX).' '.escapeshellarg($from).' 2>/dev/null', 'w');
			fwrite($h, "From: ".$from."\r\nTo: ".self::BOX."\r\nSubject: ".$subject."\r\nMessage-ID: <".uniqid('del').self::MARK.">\r\n\r\nBonjour\r\n");
			$this->assertSame(0, pclose($h), 'delivered');
			usleep(500000);
			$found = json_decode((string) file_get_contents('http://127.0.0.1:18025/api/v1/search?query='.urlencode('to:"'.$from.'"')), true);
			return array_map(function ($m) {
				return json_decode((string) file_get_contents('http://127.0.0.1:18025/api/v1/message/'.$m['ID']), true);
			}, (array) $found['messages']);
		};
		$c = new InboxCommonAway($this->db);
		$r = new InboxRules($this->db);
		$ids = array((int) $a->id);
		$more = array('html' => 1, 'subject' => '', 'text' => '<p>Nous sommes <b>"fermés"</b> ${env.x}</p><p>__INBOX_SIGNATURE__</p>');
		$this->assertSame(-1, $c->save($this->admin, 0, self::data('ZzAway', $ids, array('text' => '<p>__USER_LASTNAME__</p>') + $more), true));
		$this->assertStringContainsString('__USER_LASTNAME__', $c->error);
		$this->assertSame(-1, $c->save($this->admin, 0, self::data('ZzAway', $ids, array('text' => '<p>__INBOX_SIGNATURE__</p>') + $more), true), 'a signature is not a message');
		$id = $c->save($this->admin, 0, self::data('ZzAway', $ids, $more), true);
		$this->assertGreaterThan(0, $id, $c->error);
		$c->apply($a);
		$this->assertSame('ok', $this->rowOf($c, $id, $a->id)['state'], $this->rowOf($c, $id, $a->id)['error']);
		$got = $send('a', 'RE: Devis é');
		$this->assertCount(1, $got);
		$this->assertSame('Re: Devis é', $got[0]['Subject']);
		$this->assertStringContainsString('<b>"fermés"</b> ${env.x}', $got[0]['HTML']);
		$this->assertStringContainsString('Signature une', $got[0]['HTML']);
		$this->assertStringContainsString('Nous sommes "fermés" ${env.x}', $got[0]['Text']);
		$this->assertStringContainsString('Signature une', $got[0]['Text']);
		$this->assertStringContainsString('Signature une', $c->forAccount($a->id)[0]['full']);
		$this->assertSame(0, $c->applyAll(microtime(true) + 30), 'nothing more to do');

		// Signature changed: written once more, not sent again to those who had the answer
		$identity->signature = '<b>Signature deux</b>';
		$this->assertGreaterThan(0, $identity->update($this->admin));
		$r->identityChanged($a);
		$this->assertSame(1, $c->applyAll(microtime(true) + 30));
		$this->assertSame(0, $c->applyAll(microtime(true) + 30));
		$this->assertCount(1, $send('a', 'Devis'));
		$this->assertStringContainsString('Signature deux', $send('b', 'Devis')[0]['HTML']);
		$this->assertSame(1, $c->turnOff($this->admin, $id));
		$c->apply($a);

		// The one of the mailbox alone: same thing, without anything common
		$typed = array('on' => 1, 'from' => InboxCommonAway::today(-1), 'to' => InboxCommonAway::today(1), 'addr' => array(self::BOX)) + $more;
		$this->assertNull($r->cleanAway($a, array('text' => '<p>__USER_LASTNAME__</p>') + $typed));
		$this->assertSame('away_vars', $r->errorCode);
		$own = $r->cleanAway($a, $typed);
		$this->assertNotNull($r->save($this->admin, $a, array(), $own, false), $r->error);
		$this->assertStringContainsString('Signature deux', $send('c', 'Devis')[0]['HTML']);
		$this->assertSame(0, $c->applyAll(microtime(true) + 30));
		$identity->signature = '<b>Signature trois</b>';
		$identity->update($this->admin);
		$r->identityChanged($a);
		$this->assertSame(1, $c->applyAll(microtime(true) + 30));
		$this->assertSame(0, $c->applyAll(microtime(true) + 30));
		$this->assertCount(1, $send('c', 'Devis'));
		$this->assertStringContainsString('Signature trois', $send('d', 'Devis')[0]['HTML']);
		$this->assertSame($own, $r->load($a)['away'], 'the message typed is unchanged');

		// Mailboxes to look at before it is turned on
		$look = $c->preview(0, $more, $ids);
		$this->assertSame((int) $a->id, $look['account']);
		$this->assertSame(array(), $look['nosign']);
		$this->assertStringContainsString('Signature trois', $look['html']);
		$this->assertContains('INBOX_SIGNATURE', $look['keys']);
		$this->assertNotContains('USER_LASTNAME', $look['keys']);
		$identity->signature = '__USER_LASTNAME__';
		$identity->update($this->admin);
		$this->assertSame($ids, $c->preview(0, $more, $ids)['lostsign']);
		$this->assertNull($c->preview(999999999, $more, array()));
	}
}
