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
 * \file    inbox/test/phpunit/InboxElementsSearchTest.php
 * \ingroup inbox
 * \brief   Pieces to link (1.185.3): a draft without its brackets, a reference by its last digits
 */

if (PHP_SAPI !== 'cli') {
	http_response_code(404);
	exit;
}

require_once __DIR__.'/InboxTestCase.php';
require_once dirname(__DIR__, 2).'/class/inboxelements.class.php';

/**
 * Search of the pieces to link a mail to
 */
class InboxElementsSearchTest extends InboxTestCase
{
	/** @var int[] Proposals of the test */
	protected $propals = array();

	/**
	 * @return void
	 */
	protected function tearDown(): void
	{
		if ($this->propals) {
			$this->db->query("DELETE FROM ".$this->db->prefix()."propal WHERE rowid IN (".implode(',', $this->propals).")");
		}
		$this->propals = array();
		parent::tearDown();
	}

	/**
	 * @param string $ref Reference
	 * @return int Proposal
	 */
	protected function propal($ref)
	{
		$this->db->query("INSERT INTO ".$this->db->prefix()."propal (ref, entity, fk_statut, datec) VALUES ('".$this->db->escape($ref)."', 1, 0, '".$this->db->idate(dol_now())."')");
		$id = (int) $this->db->last_insert_id($this->db->prefix().'propal');
		$this->propals[] = $id;

		return $id;
	}

	/**
	 * @param string $q Words
	 * @return array<int,array<string,mixed>> Proposals found, by id
	 */
	protected function found($q)
	{
		$out = array();
		foreach ((new InboxElements($this->db))->search($this->admin, $q, 0, 20, array('propal')) as $r) {
			$out[$r['id']] = $r;
		}

		return $out;
	}

	/**
	 * A draft « (PROV…) » is found with or without its brackets, exactly
	 *
	 * @return void
	 */
	public function testDraftWithoutBrackets()
	{
		$id = $this->propal('(PROV9907341)');
		foreach (array('PROV9907341', '(PROV9907341)', '(PROV9907341', 'PROV99073') as $q) {
			$this->assertArrayHasKey($id, $this->found($q), 'found by « '.$q.' »');
		}
		$this->assertTrue($this->found('PROV9907341')[$id]['exact'], 'the whole number of the draft is the exact piece');
		$this->assertArrayHasKey($id, $this->found('7341'), 'a draft by its last digits too');
	}

	/**
	 * A reference by its last digits from 3 characters, never by its middle; by its start as before
	 *
	 * @return void
	 */
	public function testReferenceByItsEnd()
	{
		$id = $this->propal('IBXT2610-58317');
		$this->assertArrayHasKey($id, $this->found('58317'), 'the last digits');
		$this->assertArrayHasKey($id, $this->found('8317'), 'the last 4 digits');
		$this->assertArrayHasKey($id, $this->found('IBXT2610'), 'the start, as before');
		$this->assertArrayNotHasKey($id, $this->found('T2610'), 'not by its middle');
		$this->assertArrayNotHasKey($id, $this->found('17'), 'by its end from 3 characters only');
		$this->assertTrue($this->found('IBXT2610-58317')[$id]['exact']);
		$this->assertFalse($this->found('58317')[$id]['exact'], 'the end is not the exact piece');
	}
}
