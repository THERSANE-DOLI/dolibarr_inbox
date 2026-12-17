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
 * \file    inbox/test/phpunit/InboxLinkEventTest.php
 * \ingroup inbox
 * \brief   1.182.0: an email linked or unlinked by a user, told in the events of the piece when the setting asks it
 */

// From the command line only, never from the web: test/ stays in the Git branches
if (PHP_SAPI !== 'cli') {
	http_response_code(404);
	exit;
}

require_once __DIR__.'/InboxTestCase.php';
dol_include_once('/inbox/class/inboxaccess.class.php');
dol_include_once('/inbox/class/inboxlink.class.php');
dol_include_once('/inbox/class/inboxlinkevent.class.php');
dol_include_once('/inbox/class/inboxthreadlink.class.php');
dol_include_once('/inbox/class/inboxbounce.class.php');

/**
 * Mails of the tests: Message-ID of the test domain (removed by InboxTestCase::cleanup()); thirdparties inboxtest_*,
 * invoices and projects ZzLinkEvent*
 */
class InboxLinkEventTest extends InboxTestCase
{
	/** @var InboxAccount */
	protected $a;

	/** @var int */
	protected $folder = 0;

	/** @var int */
	protected $soc = 0;

	/** @var array<string,mixed> Settings before the test */
	protected $saved = array();

	/**
	 * @return void
	 */
	protected function setUp(): void
	{
		global $conf, $langs;

		parent::setUp();
		self::clean($this->db);
		$this->saved = array(InboxLinkEvent::SETTING => $conf->global->{InboxLinkEvent::SETTING} ?? null);
		$conf->global->{InboxLinkEvent::SETTING} = 1;
		$langs->load('inbox@inbox');
		$p = $this->db->prefix();
		$this->a = $this->box(true, array('status' => InboxAccount::STATUS_ACTIVE));
		(new InboxAccess($this->db))->grant($this->admin, $this->a->id, $this->admin->id, 0, 'manage');
		$this->sql("INSERT INTO ".$p."inbox_folder (fk_account, path, name, delimiter, role, status) VALUES (".((int) $this->a->id).", 'INBOX', 'INBOX', '.', 'inbox', 1)");
		$this->folder = (int) $this->db->last_insert_id($p.'inbox_folder');
		$this->sql("INSERT INTO ".$p."societe (nom, entity, status, client, datec) VALUES ('inboxtest_linkevent', 1, 1, 1, '".$this->db->idate(dol_now())."')");
		$this->soc = (int) $this->db->last_insert_id($p.'societe');
	}

	/**
	 * @return void
	 */
	protected function tearDown(): void
	{
		global $conf;

		foreach ($this->saved as $k => $v) {
			if ($v === null) {
				unset($conf->global->$k);
			} else {
				$conf->global->$k = $v;
			}
		}
		self::clean($this->db);
		parent::tearDown();
	}

	/**
	 * @param DoliDB $db Database
	 * @return void
	 */
	protected static function clean($db)
	{
		$p = $db->prefix();
		$ids = array();
		$rows = $db->getRows("SELECT id FROM ".$p."actioncomm WHERE code IN ('AC_INBOX_LINK', 'AC_INBOX_UNLINK') AND note LIKE '%inbox-test.invalid%' LIMIT 1000");
		foreach (is_array($rows) ? $rows : array() as $r) {
			$ids[] = (int) $r->id;
		}
		if ($ids) {
			$db->query("DELETE FROM ".$p."actioncomm_resources WHERE fk_actioncomm IN (".implode(',', $ids).")");
			$db->query("DELETE FROM ".$p."actioncomm WHERE id IN (".implode(',', $ids).")");
		}
		$db->query("DELETE FROM ".$p."facture WHERE ref LIKE 'ZzLinkEvent%'");
		$db->query("DELETE FROM ".$p."projet WHERE ref LIKE 'ZzLinkEvent%'");
	}

	/**
	 * @param string $sql Query
	 * @return void
	 */
	protected function sql($sql)
	{
		$this->assertTrue((bool) $this->db->query($sql), (string) $this->db->lasterror());
	}

	/**
	 * @param string $mid     Message-ID
	 * @param string $thread  Conversation
	 * @param string $subject Subject
	 * @return object          Row of the index
	 */
	protected function mail($mid, $thread = 'zzle', $subject = 'ZzLinkEvent quotation')
	{
		$p = $this->db->prefix();
		$this->sql("INSERT INTO ".$p."inbox_mail (fk_account, fk_folder, remote_id, sort_key, message_id, date_mail, from_email, subject, size, thread_key, date_index) VALUES ("
			.((int) $this->a->id).", ".$this->folder.", '".$this->db->escape($mid)."', 1, '".$this->db->escape($mid)."', '2026-11-02 10:00:00', 'client@acme.inbox-test.invalid', '".$this->db->escape($subject)."', 10,"
			." '".$this->db->escape($thread)."', '".$this->db->idate(dol_now())."')");

		return $this->db->getRow("SELECT * FROM ".$p."inbox_mail WHERE rowid = ".((int) $this->db->last_insert_id($p.'inbox_mail')));
	}

	/**
	 * @return int Customer invoice
	 */
	protected function invoice()
	{
		$p = $this->db->prefix();
		$this->sql("INSERT INTO ".$p."facture (ref, entity, fk_soc, type, datec, datef) VALUES ('ZzLinkEvent1', 1, ".$this->soc.", 0, '".$this->db->idate(dol_now())."', '".$this->db->idate(dol_now())."')");

		return (int) $this->db->last_insert_id($p.'facture');
	}

	/**
	 * @return object[] Events of the links of the tests, in their order
	 */
	protected function events()
	{
		$p = $this->db->prefix();
		$rows = $this->db->getRows("SELECT a.id, a.code, a.label, a.note, a.percent, a.fk_soc, a.fk_contact, a.fk_project, a.fk_element, a.elementtype, a.email_msgid, a.fk_user_action, c.code as type_code"
			." FROM ".$p."actioncomm as a LEFT JOIN ".$p."c_actioncomm as c ON c.id = a.fk_action"
			." WHERE a.code IN ('AC_INBOX_LINK', 'AC_INBOX_UNLINK') AND a.note LIKE '%inbox-test.invalid%' ORDER BY a.id LIMIT 100");

		return is_array($rows) ? $rows : array();
	}

	/**
	 * An invoice: linked with its conversation, then unlinked. One event each time, on the invoice and its thirdparty, the
	 * mail named in the note, never in the field that says « this mail left from here »
	 *
	 * @return void
	 */
	public function testLinkAndUnlinkConversation()
	{
		$row = $this->mail('a1@zz.inbox-test.invalid');
		$this->mail('a2@zz.inbox-test.invalid');
		$this->mail('a3@zz.inbox-test.invalid');
		$invoice = $this->invoice();
		$refs = new InboxMailRef($this->db);
		$linker = new InboxLink($this->db);
		$event = new InboxLinkEvent($this->db);

		$ref = $refs->fetchOrCreate($row, $this->admin);
		$this->assertGreaterThan(0, $linker->link($ref, 'facture', $invoice, $this->admin), $linker->error);
		$this->assertTrue($linker->created);
		$others = (new InboxThreadLink($this->db))->linkThread($this->admin, $row, 'facture', $invoice);
		$this->assertSame(2, $others);
		$this->assertCount(0, $this->events(), 'the links of the conversation write nothing by themselves');
		$this->assertGreaterThan(0, $event->linked($this->admin, $ref, 'facture', $invoice, $others));

		$e = $this->events();
		$this->assertCount(1, $e);
		$this->assertSame(array('AC_INBOX_LINK', 'AC_OTH_AUTO', '-1', (string) $this->soc, (string) $invoice, 'invoice', (string) $this->admin->id),
			array((string) $e[0]->code, (string) $e[0]->type_code, (string) (int) $e[0]->percent, (string) $e[0]->fk_soc, (string) $e[0]->fk_element, (string) $e[0]->elementtype, (string) $e[0]->fk_user_action));
		$this->assertStringContainsString('ZzLinkEvent quotation', (string) $e[0]->label);
		$this->assertStringContainsString('client@acme.inbox-test.invalid', (string) $e[0]->note);
		$this->assertStringContainsString('a1@zz.inbox-test.invalid', (string) $e[0]->note);
		$this->assertSame('', (string) $e[0]->email_msgid);
		$this->assertFalse((new InboxBounce($this->db))->sentHere('a1@zz.inbox-test.invalid'), 'a mail received, linked, never becomes a mail sent from here');

		// Already linked: said by the link itself, nothing to tell
		$linker->link($ref, 'facture', $invoice, $this->admin);
		$this->assertFalse($linker->created);

		$rows = $this->db->getRows("SELECT rowid FROM ".$this->db->prefix()."inbox_link WHERE element_type = 'facture' AND fk_element = ".$invoice." ORDER BY rowid LIMIT 10");
		$ids = array_map(function ($r) {
			return (int) $r->rowid;
		}, $rows);
		$this->assertCount(3, $ids);
		$before = $event->linksOf($ids);
		$this->assertSame($ids, array_keys($before));
		foreach ($ids as $id) {
			$this->assertSame(1, $linker->unlink($id, $this->admin), $linker->error);
		}
		$this->assertSame(1, $event->unlinked($this->admin, $before));
		$e = $this->events();
		$this->assertCount(2, $e);
		$this->assertSame('AC_INBOX_UNLINK', (string) $e[1]->code);
		$this->assertSame((string) $invoice, (string) $e[1]->fk_element);
	}

	/**
	 * Each type of piece where its card reads its events: thirdparty, contact, project; never an event on an event
	 *
	 * @return void
	 */
	public function testWhereTheEventIs()
	{
		$p = $this->db->prefix();
		$ref = (new InboxMailRef($this->db))->fetchOrCreate($this->mail('b1@zz.inbox-test.invalid'), $this->admin);
		$event = new InboxLinkEvent($this->db);

		$this->assertGreaterThan(0, $event->linked($this->admin, $ref, 'societe', $this->soc));
		$this->sql("INSERT INTO ".$p."socpeople (lastname, entity, fk_soc, fk_user_creat, datec) VALUES ('inboxtest_linkevent', 1, ".$this->soc.", ".((int) $this->admin->id).", '".$this->db->idate(dol_now())."')");
		$contact = (int) $this->db->last_insert_id($p.'socpeople');
		$this->assertGreaterThan(0, $event->linked($this->admin, $ref, 'contact', $contact));
		$e = $this->events();
		$this->assertSame(array((string) $this->soc, '', '0'), array((string) $e[0]->fk_soc, (string) $e[0]->elementtype, (string) (int) $e[0]->fk_element));
		$this->assertSame(array((string) $this->soc, (string) $contact), array((string) $e[1]->fk_soc, (string) $e[1]->fk_contact));

		if (isModEnabled('project')) {
			$this->sql("INSERT INTO ".$p."projet (ref, title, entity, fk_soc, fk_user_creat, datec) VALUES ('ZzLinkEventP', 'ZzLinkEvent', 1, ".$this->soc.", ".((int) $this->admin->id).", '".$this->db->idate(dol_now())."')");
			$project = (int) $this->db->last_insert_id($p.'projet');
			$this->assertGreaterThan(0, $event->linked($this->admin, $ref, 'project', $project));
			$this->assertSame((string) $project, (string) $this->events()[2]->fk_project);
		}
		$n = count($this->events());
		$this->assertSame(0, $event->linked($this->admin, $ref, 'action', (int) $e[0]->id));
		$this->assertCount($n, $this->events());
	}

	/**
	 * Two pieces unlinked together: one event each, with their own number of mails
	 *
	 * @return void
	 */
	public function testUnlinkTwoPieces()
	{
		$refs = new InboxMailRef($this->db);
		$one = $refs->fetchOrCreate($this->mail('c1@zz.inbox-test.invalid'), $this->admin);
		$two = $refs->fetchOrCreate($this->mail('c2@zz.inbox-test.invalid'), $this->admin);
		$invoice = $this->invoice();
		$links = array(array('mailref' => $one, 'type' => 'facture', 'element' => $invoice), array('mailref' => $one, 'type' => 'societe', 'element' => $this->soc),
			array('mailref' => $two, 'type' => 'facture', 'element' => $invoice));
		$this->assertSame(2, (new InboxLinkEvent($this->db))->unlinked($this->admin, $links));
		$this->assertCount(2, $this->events());
	}

	/**
	 * Off (default value), or a mailbox protected with its content: nothing written, nothing read for it
	 *
	 * @return void
	 */
	public function testNothingWritten()
	{
		global $conf;

		$ref = (new InboxMailRef($this->db))->fetchOrCreate($this->mail('d1@zz.inbox-test.invalid'), $this->admin);
		$event = new InboxLinkEvent($this->db);
		$link = (new InboxLink($this->db))->link($ref, 'societe', $this->soc, $this->admin);
		$this->assertCount(1, $event->linksOf(array($link)));
		$links = $event->linksOf(array($link));

		$p = $this->db->prefix();
		$this->sql("UPDATE ".$p."inbox_account SET protected = 1, protect_level = 'content' WHERE rowid = ".((int) $this->a->id));
		$this->assertSame(0, $event->linked($this->admin, $ref, 'societe', $this->soc));
		$this->assertSame(0, $event->unlinked($this->admin, $links));
		$this->sql("UPDATE ".$p."inbox_account SET protected = 0, protect_level = 'password' WHERE rowid = ".((int) $this->a->id));

		unset($conf->global->{InboxLinkEvent::SETTING});
		$this->assertFalse(InboxLinkEvent::enabled());
		$this->assertSame(0, $event->linked($this->admin, $ref, 'societe', $this->soc));
		$this->assertSame(array(), $event->linksOf(array($link)));
		$this->assertSame(0, $event->unlinked($this->admin, $links));
		$this->assertCount(0, $this->events());
	}

	/**
	 * The subject and the sender come from outside: no tag, no quote that leaves an attribute of the agenda
	 *
	 * @return void
	 */
	public function testHostileSubject()
	{
		$ref = (new InboxMailRef($this->db))->fetchOrCreate($this->mail('e1@zz.inbox-test.invalid', 'zzle2', '"><img src=x onerror=alert(1)> quotation'), $this->admin);
		$this->assertGreaterThan(0, (new InboxLinkEvent($this->db))->linked($this->admin, $ref, 'societe', $this->soc));
		$e = $this->events();
		$this->assertStringNotContainsString('<', (string) $e[0]->label);
		$this->assertStringNotContainsString('"', (string) $e[0]->label);
		$this->assertStringNotContainsString('<img', (string) $e[0]->note);
	}
}
