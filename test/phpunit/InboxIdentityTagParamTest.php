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
 * \file    inbox/test/phpunit/InboxIdentityTagParamTest.php
 * \ingroup inbox
 * \brief   Identities, tags, settings of the users (CA-14, CA-15, CA-16)
 */

// From the command line only, never from the web: test/ stays in the Git branches
if (PHP_SAPI !== 'cli') {
	http_response_code(404);
	exit;
}

/**
 * Tests of InboxIdentity, InboxTag, InboxUserParam
 */
class InboxIdentityTagParamTest extends InboxTestCase
{
	/**
	 * @return void
	 */
	public function testIdentities()
	{
		$a = $this->box(true);
		$i1 = new InboxIdentity($this->db);
		$i1->fk_account = $a->id;
		$i1->email = ' Devis@Inbox-Test.invalid';
		$i1->name = "Service\ndevis";
		$i1->signature = '<p>Cordialement</p><script>alert(1)</script><img src=x onerror="alert(2)">';
		$this->assertGreaterThan(0, $i1->create($this->admin));
		$this->assertSame(1, $i1->is_default);
		$r = new InboxIdentity($this->db);
		$r->fetch($i1->id);
		$this->assertStringNotContainsString('<script', $r->signature);
		$this->assertStringNotContainsStringIgnoringCase('onerror', $r->signature);
		$this->assertSame('Service devis', $r->name);
		$i2 = new InboxIdentity($this->db);
		$i2->fk_account = $a->id;
		$i2->email = 'offres@inbox-test.invalid';
		$i2->is_default = 1;
		$i2->create($this->admin);
		$list = (new InboxIdentity($this->db))->listForAccount($a->id);
		$this->assertSame($i2->id, $list[0]->id);
		$this->assertSame(0, $list[1]->is_default, 'one default only');
		$i2->fetch($i2->id);
		$i2->delete();
		$this->assertSame(1, (new InboxIdentity($this->db))->listForAccount($a->id)[0]->is_default, 'the default passes to the next one');
		$bad = new InboxIdentity($this->db);
		$bad->fk_account = $a->id;
		$bad->email = 'nope';
		$bad->reply_to = 'bad';
		$this->assertLessThan(0, $bad->create($this->admin));
		$this->assertFalse($bad->copyFromSenderProfile(999999));
	}

	/**
	 * @return void
	 */
	public function testTags()
	{
		$a = $this->box(true);
		$tag = new InboxTag($this->db);
		$id = $tag->create($this->admin, 'ZZ test attente', '#aa00cc', 0);
		$this->assertGreaterThan(0, $id);
		$list = $tag->listTags(0);
		$last = end($list);
		$this->assertSame('zz_test_attente', $last['keyword']);
		$this->assertSame('#AA00CC', $last['color']);
		$this->assertSame('zz_test_attente_2', $tag->makeKeyword('ZZ test attente', 0));
		$this->assertSame('zz_test_a_b_c', $tag->makeKeyword('zz test (a) {b} "c"', 0), 'IMAP atom characters only');
		$this->assertLessThan(0, $tag->create($this->admin, 'x', 'red', 0));
		$list = $tag->listTags(0);
		$this->assertSame(0, end($list)['tint'], 'no colour of the rows by default');
		$tag->update($this->admin, $id, 'Attente', '#00AA00', 1, 'none', 1);
		$list = $tag->listTags(0);
		$this->assertSame('zz_test_attente', end($list)['keyword'], 'rename keeps the keyword');
		$this->assertSame(1, end($list)['tint']);
		$tag->update($this->admin, $id, 'Attente', '#00AA00', 1);
		$list = $tag->listTags(0);
		$this->assertSame(1, end($list)['tint'], 'an update without the colour of the rows keeps it');
		$tint = $tag->create($this->admin, 'ZZ test teinte', '#123456', 0, 'none', 1);
		$list = $tag->listTags(0);
		$this->assertSame(1, end($list)['tint']);
		$tag->delete($tint);
		$tag->setMode($this->admin, $a, 'own');
		$this->assertCount(count($tag->listTags(0)), $tag->listTags($a->id));
		$copied = array_column($tag->listTags($a->id), 'tint', 'keyword');
		$this->assertSame(1, $copied['zz_test_attente'], 'own list copied with the colour of the rows');
		$tag->create($this->admin, 'Propre', '#123456', $a->id);
		$tag->setMode($this->admin, $a, 'global');
		$tag->setMode($this->admin, $a, 'own');
		$this->assertCount(count($tag->listTags(0)) + 1, $tag->listTags($a->id), 'own list kept, not copied again');
		$tag->delete($id);
	}

	/**
	 * An inactive tag is hidden, not replaced: its keyword $labelN is never the alias of the tag of the key N
	 *
	 * @return void
	 */
	public function testInactiveTagNotAliased()
	{
		global $conf;

		$a = $this->box(true);
		$tag = new InboxTag($this->db);
		$tag->setMode($this->admin, $a, 'own');
		foreach ($tag->listTags($a->id) as $t) {
			$tag->delete($t['id']);
		}
		// Own list: Important ($label1) first, then Client ($label4), as Thunderbird numbers them
		$p = $this->db->prefix();
		foreach (array(array('$label1', 'Important', 1), array('$label4', 'Client', 2)) as $t) {
			$sql = "INSERT INTO ".$p."inbox_tag (entity, fk_account, keyword, label, color, position, status, date_creation) VALUES (";
			$sql .= ((int) $conf->entity).", ".((int) $a->id).", '".$this->db->escape($t[0])."', '".$t[1]."', '#FF0000', ".$t[2].", 1, '".$this->db->idate(dol_now())."')";
			$this->assertTrue((bool) $this->db->query($sql));
		}
		$ids = array_column($tag->listTags($a->id), 'id', 'keyword');
		$this->assertSame(array('$label2' => array((int) $a->id)), $tag->keywordAliases('$label4', array($a->id)), 'both active: Client is the key 2, $label2 (no tag has it) its alias');
		$this->assertSame(array('tags' => array('$label1', '$label4'), 'off' => array()), array(
			'tags' => array_column($tag->forApplication($a)['tags'], 'keyword'), 'off' => $tag->forApplication($a)['off']));

		// Important set inactive: Client becomes the key 1, but $label1 stays the keyword of Important, hidden
		$tag->update($this->admin, $ids['$label1'], 'Important', '#FF0000', 0);
		$this->assertSame(array(), $tag->keywordAliases('$label4', array($a->id)), 'the keyword of an inactive tag is not the alias of the next one');
		$app = $tag->forApplication($a);
		$this->assertSame(array('$label4'), array_column($app['tags'], 'keyword'), 'active tags only');
		$this->assertSame(array('$label1'), $app['off'], 'keywords of the inactive tags, for the application to hide them');

		// Important removed from the list: $label1 is a tag of Thunderbird unknown to the list, the alias of the key 1
		$tag->delete($ids['$label1']);
		$this->assertSame(array('$label1' => array((int) $a->id)), $tag->keywordAliases('$label4', array($a->id)));
		$this->assertSame(array(), $tag->forApplication($a)['off']);
		$tag->delete($ids['$label4']);
		$tag->setMode($this->admin, $a, 'global');
	}

	/**
	 * CA-16: cascade user + mailbox, user, setup, code
	 *
	 * @return void
	 */
	public function testUserParams()
	{
		$a = $this->box(true);
		$u = $this->user('param');
		$up = new InboxUserParam($this->db);
		$this->assertSame('delay', $up->get($u, 'read_mode'));
		$up->set($u, 'read_delay', '10');
		$this->assertSame('10', $up->get($u, 'read_delay', $a->id));
		$up->set($u, 'read_delay', '0', $a->id);
		$this->assertSame('0', $up->get($u, 'read_delay', $a->id));
		$this->assertSame('10', $up->get($u, 'read_delay'));
		foreach (array(array('read_delay', '9999'), array('read_mode', 'later'), array('unknown', 'x'), array('list_columns', '{bad'), array('theme', '<script>')) as $bad) {
			$this->assertLessThan(0, $up->set($u, $bad[0], $bad[1]), $bad[0]);
		}
		$up->set($u, 'read_delay', '11');
		$this->assertSame(1, (int) $this->db->getRow("SELECT COUNT(*) AS n FROM ".$this->db->prefix()."inbox_userparam WHERE fk_user = ".$u->id." AND fk_account = 0 AND param = 'read_delay'")->n);
	}
}
