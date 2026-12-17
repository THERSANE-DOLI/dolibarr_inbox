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
 * \file    inbox/test/phpunit/InboxSentLinkTest.php
 * \ingroup inbox
 * \brief   A mail sent by Dolibarr from a piece is linked to this piece (1.183.0)
 */

// From the command line only, never from the web: test/ stays in the Git branches
if (PHP_SAPI !== 'cli') {
	http_response_code(404);
	exit;
}

require_once __DIR__.'/InboxTestCase.php';
require_once DOL_DOCUMENT_ROOT.'/core/class/CMailFile.class.php';
require_once DOL_DOCUMENT_ROOT.'/compta/facture/class/facture.class.php';
require_once DOL_DOCUMENT_ROOT.'/expedition/class/expedition.class.php';
require_once DOL_DOCUMENT_ROOT.'/ticket/class/ticket.class.php';
dol_include_once('/inbox/class/inboxdolibarrsent.class.php');
dol_include_once('/inbox/class/inboxthreadlink.class.php');
dol_include_once('/inbox/class/connector/inboxconnectorinterface.class.php');
dol_include_once('/inbox/core/triggers/interface_95_modInbox_InboxTriggers.class.php');

/**
 * Tests of InboxSentLink, without any mail server: the mails are built by CMailFile and never sent, the connector of
 * the mailbox is a double that says it filed the copy. Pieces « ZzSent », thirdparties « inboxtest_ ».
 */
class InboxSentLinkTest extends InboxTestCase
{
	/** @var array<string,mixed> Settings changed in memory, restored after each test */
	protected $saved = array();

	/** @var InboxAccount */
	protected $a;

	/** @var int */
	protected $soc = 0;

	/**
	 * @return void
	 */
	protected function setUp(): void
	{
		global $conf;

		parent::setUp();
		self::clean($this->db);
		foreach (array('MAIN_MAIL_SENDMODE' => 'smtps', 'MAIN_MAIL_SENDMODE_TICKET' => null, 'MAIN_MAIL_FORCE_SENDTO' => null, 'MAIN_MAIL_FORCE_FROM' => null, 'MAIN_MAIL_AUTOCOPY_TO' => null) as $k => $v) {
			$this->saved[$k] = isset($conf->global->$k) ? $conf->global->$k : null;
			$conf->global->$k = $v;
		}
		$this->a = $this->box(true, array('status' => InboxAccount::STATUS_ACTIVE));
		$this->a->setFolderRoles(array('sent' => 'INBOX.Sent'), array('sent'));
		$this->assertGreaterThan(0, $this->a->update($this->admin), implode(',', $this->a->errors));
		$this->soc = $this->thirdparty('client', 'client@acme.example');
		$this->connector(true);
	}

	/**
	 * @return void
	 */
	protected function tearDown(): void
	{
		global $conf, $user;

		$user = $this->admin;
		foreach ($this->saved as $k => $v) {
			if ($v === null) {
				unset($conf->global->$k);
			} else {
				$conf->global->$k = $v;
			}
		}
		$this->saved = array();
		InboxDolibarrSent::reset();
		InboxSentLink::reset();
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
		foreach (array('facture', 'propal', 'ticket', 'expedition') as $table) {
			if ($db->DDLDescTable($p.$table)) {
				$db->query("DELETE FROM ".$p.$table." WHERE ref LIKE 'ZzSent%'");
			}
		}
		$db->query("DELETE FROM ".$p."user_rights WHERE fk_user IN (SELECT rowid FROM ".$p."user WHERE login LIKE 'inboxtest_%')");
	}

	/**
	 * Double of the connector of the mailbox, for the mails of this request
	 *
	 * @param bool $files The copy is filed
	 * @return void
	 */
	protected function connector($files)
	{
		InboxDolibarrSent::reset();
		InboxSentLink::reset();
		$double = $this->createMock(InboxConnectorInterface::class);
		$double->method('can')->willReturn(true);
		$double->method('getError')->willReturn('refused');
		$double->method('importRaw')->willReturn($files ? '1:1' : null);
		$prop = new ReflectionProperty('InboxDolibarrSent', 'connectors');
		$prop->setAccessible(true);
		// A second connection after a refusal: none, the port of the mailbox answers nothing
		$prop->setValue(null, array((int) $this->a->id => $double));
	}

	/**
	 * @param string $name  Name
	 * @param string $email Address
	 * @return int
	 */
	protected function thirdparty($name, $email)
	{
		$p = $this->db->prefix();
		$this->assertTrue((bool) $this->db->query("INSERT INTO ".$p."societe (nom, entity, status, client, email, datec) VALUES ('inboxtest_".$this->db->escape($name)."', 1, 1, 1,"
			." '".$this->db->escape($email)."', '".$this->db->idate(dol_now())."')"), (string) $this->db->lasterror());

		return (int) $this->db->last_insert_id($p.'societe');
	}

	/**
	 * @param string $ref Reference (prefix ZzSent added)
	 * @param int    $soc Thirdparty
	 * @return Facture
	 */
	protected function invoice($ref, $soc = 0)
	{
		$p = $this->db->prefix();
		$this->assertTrue((bool) $this->db->query("INSERT INTO ".$p."facture (ref, entity, fk_soc, type, datec, datef) VALUES ('ZzSent".$this->db->escape($ref)."', 1, ".($soc ?: $this->soc).", 0,"
			." '".$this->db->idate(dol_now())."', '".$this->db->idate(dol_now())."')"), (string) $this->db->lasterror());
		$o = new Facture($this->db);
		$o->id = (int) $this->db->last_insert_id($p.'facture');
		$o->socid = $soc ?: $this->soc;

		return $o;
	}

	/**
	 * @return int Ticket
	 */
	protected function ticket()
	{
		if (!isModEnabled('ticket')) {
			$this->markTestSkipped('Ticket module needed');
		}
		$p = $this->db->prefix();
		$this->assertTrue((bool) $this->db->query("INSERT INTO ".$p."ticket (ref, track_id, entity, fk_soc, subject, datec) VALUES ('ZzSentTic', 'zzsenttrack', 1, ".$this->soc.", 'ZzSent',"
			." '".$this->db->idate(dol_now())."')"), (string) $this->db->lasterror());

		return (int) $this->db->last_insert_id($p.'ticket');
	}

	/**
	 * A mail of Dolibarr, its sending « worked »: the copy is filed (or not) by the double
	 *
	 * @param string $trackid Track id
	 * @param string $to      Recipient
	 * @param string $from    Sender
	 * @return CMailFile
	 */
	protected function sent($trackid, $to = 'compta@elsewhere.example', $from = 'Service devis <devis@inbox-test.invalid>')
	{
		$mail = new CMailFile('ZzSent sujet', $to, $from, 'Bonjour', array(), array(), array(), '', '', 0, 0, '', '', $trackid);
		$this->assertSame('', (string) $mail->error);
		(new InboxDolibarrSent($this->db))->file($mail);

		return $mail;
	}

	/**
	 * Trigger of Dolibarr, for inbox only
	 *
	 * @param string         $code   Trigger
	 * @param object         $object Piece
	 * @param CMailFile|null $mail   Mail whose Message-ID is in the context of the piece (card), null for the mass sending
	 * @return void
	 */
	protected function trigger($code, $object, $mail = null)
	{
		global $conf, $langs;

		if ($mail) {
			$object->context['email_msgid'] = $mail->msgid;
		}
		$this->assertSame(0, (new InterfaceInboxTriggers($this->db))->runTrigger($code, $object, $this->admin, $langs, $conf));
	}

	/**
	 * @param CMailFile $mail Mail
	 * @return string[] Links of the mail (« type:id »), sorted
	 */
	protected function links($mail)
	{
		$p = $this->db->prefix();
		$rows = $this->db->getRows("SELECT l.element_type, l.fk_element, l.origin FROM ".$p."inbox_link as l INNER JOIN ".$p."inbox_mailref as r ON r.rowid = l.fk_mailref"
			." WHERE r.message_id = '".$this->db->escape($mail->msgid)."' LIMIT 100");
		$out = array();
		foreach (is_array($rows) ? $rows : array() as $r) {
			$this->assertSame(InboxSentLink::ORIGIN, (string) $r->origin);
			$out[] = $r->element_type.':'.$r->fk_element;
		}
		sort($out);

		return $out;
	}

	/**
	 * Type and record of the track ids of the core; nothing for the others
	 *
	 * @return void
	 */
	public function testPieceOfTrackId()
	{
		foreach (array('thi7' => 'societe', 'ctc7' => 'contact', 'pro7' => 'propal', 'ord7' => 'commande', 'inv7' => 'facture', 'shi7' => 'shipping', 'int7' => 'fichinter', 'proj7' => 'project',
			'tic7' => 'ticket', 'spro7' => 'supplier_proposal', 'spr7' => 'supplier_proposal', 'sord7' => 'order_supplier', 'sor7' => 'order_supplier', 'sinv7' => 'invoice_supplier',
			'sin7' => 'invoice_supplier', 'expedition7' => 'shipping', 'fichinter7' => 'fichinter', 'societe7' => 'societe', 'projet7' => 'project', 'ticket7' => 'ticket') as $track => $type) {
			$this->assertSame(array('type' => $type, 'id' => 7), InboxSentLink::pieceOf($track), $track);
			$this->assertArrayHasKey($type, InboxElements::TYPES);
		}
		foreach (array('', 'inv', 'inv0', '12', 'use7', 'emailing-3-4', 'mem7', 'inv7x', 'INV7', 'inv7 OR 1') as $track) {
			$this->assertNull(InboxSentLink::pieceOf($track), $track);
		}
	}

	/**
	 * A ticket has no trigger for its answers: the track id is enough. The link is there once, whatever the number of
	 * calls, with its mailbox
	 *
	 * @return void
	 */
	public function testLinkedByTrackId()
	{
		$id = $this->ticket();
		$mail = $this->sent('tic'.$id);
		$this->assertSame(array('ticket:'.$id), $this->links($mail));
		$row = $this->db->getRow("SELECT origin, last_account, subject, from_email FROM ".$this->db->prefix()."inbox_mailref WHERE message_id = '".$this->db->escape($mail->msgid)."'");
		$this->assertSame(array('dolibarr', (int) $this->a->id, 'ZzSent sujet', 'devis@inbox-test.invalid'), array((string) $row->origin, (int) $row->last_account, (string) $row->subject, (string) $row->from_email));
		// The same ticket by its trigger: the mail it was made from (property email_msgid) is never the one sent
		$ticket = new Ticket($this->db);
		$ticket->id = $id;
		$ticket->email_msgid = 'origin@inbox-test.invalid';
		$this->trigger('TICKET_SENTBYMAIL', $ticket, $mail);
		$this->assertSame(array('ticket:'.$id), $this->links($mail), 'never twice');
		// A record that does not exist
		$this->assertSame(array(), $this->links($this->sent('tic999999999')));
	}

	/**
	 * « inv » alone is not enough (the reminder of the supplier invoices says it too): the trigger of the card, or a
	 * mail sent to the thirdparty of the invoice
	 *
	 * @return void
	 */
	public function testCustomerInvoice()
	{
		$invoice = $this->invoice('A');
		$mail = $this->sent('inv'.$invoice->id);
		$this->assertSame(array(), $this->links($mail), 'sent elsewhere, no trigger: maybe a supplier invoice');
		$this->trigger('BILL_SENTBYMAIL', $invoice, $mail);
		$this->assertSame(array('facture:'.$invoice->id), $this->links($mail), 'sent from the card');

		// Reminder of a scheduled job: to the thirdparty, then to one of its contacts
		$this->assertSame(array('facture:'.$invoice->id), $this->links($this->sent('inv'.$invoice->id, 'Client <Client@Acme.example>')));
		$this->db->query("INSERT INTO ".$this->db->prefix()."socpeople (lastname, entity, fk_soc, fk_user_creat, email, datec) VALUES ('inboxtest_compta', 1, ".$this->soc.", ".((int) $this->admin->id).", 'Compta@Acme.example', '".$this->db->idate(dol_now())."')");
		$this->assertSame(array('facture:'.$invoice->id), $this->links($this->sent('inv'.$invoice->id, 'x@elsewhere.example, Compta <compta@acme.example>')));
	}

	/**
	 * Mass sending, one mail for several invoices: track id of the thirdparty, triggers without Message-ID
	 *
	 * @return void
	 */
	public function testMassSending()
	{
		$a = $this->invoice('B1');
		$b = $this->invoice('B2');
		$soc2 = $this->thirdparty('autre', 'autre@other.example');
		$c = $this->invoice('B3', $soc2);
		$mail = $this->sent('thi'.$this->soc);
		$this->trigger('BILL_SENTBYMAIL', $a);
		// A mail of something else leaves between two triggers
		$this->sent('use1');
		$this->trigger('BILL_SENTBYMAIL', $b);
		$this->trigger('BILL_SENTBYMAIL', $c);
		$this->assertSame(array('facture:'.$a->id, 'facture:'.$b->id, 'societe:'.$this->soc), $this->links($mail), 'not the invoice of another thirdparty');

		// One mail per invoice: each trigger finds its own mail
		$one = $this->sent('inv'.$a->id);
		$this->trigger('BILL_SENTBYMAIL', $a);
		$two = $this->sent('inv'.$b->id);
		$this->trigger('BILL_SENTBYMAIL', $b);
		$this->assertSame(array('facture:'.$a->id), $this->links($one));
		$this->assertSame(array('facture:'.$b->id), $this->links($two));
	}

	/**
	 * Mass sending of shipments, one mail for each: the core writes the name of the class as track id, not « shi »
	 *
	 * @return void
	 */
	public function testMassSendingOfShipments()
	{
		if (!isModEnabled('shipping')) {
			$this->markTestSkipped('Shipment module needed');
		}
		$p = $this->db->prefix();
		$this->assertTrue((bool) $this->db->query("INSERT INTO ".$p."expedition (ref, entity, fk_soc, date_creation) VALUES ('ZzSentShip', 1, ".$this->soc.", '".$this->db->idate(dol_now())."')"), (string) $this->db->lasterror());
		$shipment = new Expedition($this->db);
		$shipment->id = (int) $this->db->last_insert_id($p.'expedition');
		$shipment->socid = $this->soc;
		$mail = $this->sent(strtolower(get_class($shipment)).$shipment->id);
		$this->trigger('SHIPPING_SENTBYMAIL', $shipment);
		$this->assertSame(array('shipping:'.$shipment->id), $this->links($mail));
	}

	/**
	 * No copy in a mailbox, no link: sender of no mailbox, setting off, copy refused by the server
	 *
	 * @return void
	 */
	public function testNoCopyNoLink()
	{
		$id = $this->ticket();
		$invoice = $this->invoice('C');
		$mail = $this->sent('tic'.$id, 'client@acme.example', 'autre@inbox-test.invalid');
		$this->assertSame(array(), $this->links($mail));
		// Filed, then the same invoice sent again without copy: the trigger never falls back on the first mail
		$first = $this->sent('inv'.$invoice->id);
		$second = $this->sent('inv'.$invoice->id, 'compta@elsewhere.example', 'autre@inbox-test.invalid');
		$this->trigger('BILL_SENTBYMAIL', $invoice);
		$this->assertSame(array(), $this->links($first));
		$this->assertSame(array(), $this->links($second));
		$this->trigger('BILL_SENTBYMAIL', $invoice, $second);
		$this->assertSame(array(), $this->links($second));

		$this->a->setConnectorConfig(array('dolibarr_sent' => 0));
		$this->assertGreaterThan(0, $this->a->update($this->admin));
		$this->assertSame(array(), $this->links($this->sent('tic'.$id)), 'setting off');
		$this->a->setConnectorConfig(array('dolibarr_sent' => 1));
		$this->a->imap_port = 1;
		$this->assertGreaterThan(0, $this->a->update($this->admin));
		$this->connector(false);
		$mail = $this->sent('tic'.$id);
		$this->assertSame(array(), $this->links($mail), 'copy refused');
	}

	/**
	 * Sent by a user who may not read the piece (track id of the form changed by hand): no link
	 *
	 * @return void
	 */
	public function testRightOnThePiece()
	{
		global $user;

		$id = $this->ticket();
		$user = $this->user('norights');
		$this->assertSame(array(), $this->links($this->sent('tic'.$id)));
		// Without user (public page of the tickets): the piece given by Dolibarr
		$user = new User($this->db);
		$this->assertSame(array('ticket:'.$id), $this->links($this->sent('tic'.$id)));
	}

	/**
	 * The answer of the customer follows by the conversation
	 *
	 * @return void
	 */
	public function testAnswerFollows()
	{
		$p = $this->db->prefix();
		$invoice = $this->invoice('D');
		$mail = $this->sent('inv'.$invoice->id, 'client@acme.example');
		$this->assertSame(array('facture:'.$invoice->id), $this->links($mail));
		$this->db->query("INSERT INTO ".$p."inbox_folder (fk_account, path, name, delimiter, role, status) VALUES (".((int) $this->a->id).", 'INBOX.Sent', 'Sent', '.', 'sent', 1)");
		$sent = (int) $this->db->last_insert_id($p.'inbox_folder');
		$this->db->query("INSERT INTO ".$p."inbox_folder (fk_account, path, name, delimiter, role, status) VALUES (".((int) $this->a->id).", 'INBOX', 'INBOX', '.', 'inbox', 1)");
		$inbox = (int) $this->db->last_insert_id($p.'inbox_folder');
		$ids = array();
		foreach (array(array($sent, $mail->msgid, 'devis@inbox-test.invalid', 'ZzSent sujet'), array($inbox, 'answer@inbox-test.invalid', 'client@acme.example', 'Re: ZzSent sujet')) as $i => $m) {
			$this->assertTrue((bool) $this->db->query("INSERT INTO ".$p."inbox_mail (fk_account, fk_folder, remote_id, sort_key, message_id, date_mail, from_email, subject, size, thread_key, date_index) VALUES ("
				.((int) $this->a->id).", ".$m[0].", '1:".($i + 1)."', ".($i + 1).", '".$this->db->escape($m[1])."', '".$this->db->idate(dol_now())."', '".$m[2]."', '".$m[3]."', 10, 'tkzzsent', '".$this->db->idate(dol_now())."')"), (string) $this->db->lasterror());
			$ids[] = (int) $this->db->last_insert_id($p.'inbox_mail');
		}
		$this->db->query("INSERT INTO ".$p."inbox_mail_address (fk_mail, type, email) VALUES (".$ids[0].", 'to', 'client@acme.example')");
		$this->assertSame(1, (new InboxThreadLink($this->db))->followNew((int) $this->a->id, array($ids[1])));
		$found = (new InboxLink($this->db))->mailrefsOf('facture', $invoice->id);
		$this->assertCount(2, $found, 'the mail sent and its answer are on the invoice');
	}
}
