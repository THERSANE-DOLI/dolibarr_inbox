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
 * \file    inbox/test/phpunit/InboxReadingTest.php
 * \ingroup inbox
 * \brief   Lists and search on the index, reading of a mail, safety of the body, antivirus
 */

// From the command line only, never from the web: test/ stays in the Git branches
if (PHP_SAPI !== 'cli') {
	http_response_code(404);
	exit;
}

require_once __DIR__.'/InboxTestCase.php';
require_once __DIR__.'/../../class/inboxactionlog.class.php';
require_once __DIR__.'/../../class/inboxreader.class.php';
dol_include_once('/inbox/class/inboxsync.class.php');
dol_include_once('/inbox/class/inboxsearchsql.class.php');
dol_include_once('/inbox/class/inboxreader.class.php');
dol_include_once('/inbox/class/inboxattachmentscan.class.php');

/**
 * Reading: lists, search, mail analysis, body and attachments
 */
class InboxReadingTest extends InboxTestCase
{
	/** @var \Webklex\PHPIMAP\Client|null Another client (as Thunderbird), on the test mailbox only */
	protected $other = null;

	/** @var string[] Message-ID appended by the test, removed after */
	protected $appended = array();

	/**
	 * @return void
	 */
	protected function tearDown(): void
	{
		if ($this->other) {
			try {
				$p = $this->other->getConnection();
				$p->selectFolder('INBOX');
				foreach ($this->appended as $msgid) {
					foreach ((array) $p->search(array('HEADER', 'Message-ID', '"'.$msgid.'"'), true) as $u) {
						$p->requestAndResponse('UID STORE', array((string) $u, '+FLAGS.SILENT', '(\\Deleted)'));
					}
				}
				$p->expunge();
				$this->other->disconnect();
			} catch (Exception $e) {
				// already gone
			}
		}
		parent::tearDown();
	}

	/**
	 * @return \Webklex\PHPIMAP\Connection\Protocols\ImapProtocol
	 */
	protected function other()
	{
		require_once DOL_DOCUMENT_ROOT.'/includes/webklex/php-imap/vendor/autoload.php';
		if (!$this->other) {
			$cm = new \Webklex\PHPIMAP\ClientManager();
			$this->other = $cm->make(array('host' => self::IMAP_HOST, 'port' => self::IMAP_PORT, 'encryption' => false, 'validate_cert' => false, 'protocol' => 'imap',
				'username' => self::BOX, 'password' => self::BOX_PASSWORD, 'authentication' => 'login'));
			$this->other->connect();
		}

		return $this->other->getConnection();
	}

	/**
	 * Flags of the inbox seen by the other client (folder selected again: the changes of another session are shown)
	 *
	 * @return string
	 */
	protected function flags()
	{
		$p = $this->other();
		$p->selectFolder('INBOX');
		$out = array();
		foreach ((array) $p->requestAndResponse('UID FETCH', array('1:*', '(FLAGS)')) as $line) {
			if (is_array($line) && isset($line[1], $line[2]) && $line[1] === 'FETCH') {
				$flags = array_values(array_filter((array) $line[2][3], 'strlen'));
				sort($flags);
				$out[$line[2][1]] = implode(' ', $flags);
			}
		}
		ksort($out);

		return json_encode($out);
	}

	/**
	 * Active test mailbox, synchronised, the admin of the tests with an access
	 *
	 * @param string $level Level of the admin of the tests
	 * @return InboxAccount
	 */
	protected function readyBox($level = InboxAccess::LEVEL_READ)
	{
		$a = $this->box(true, array('status' => InboxAccount::STATUS_ACTIVE));
		$access = new InboxAccess($this->db);
		$this->assertGreaterThan(0, $access->grant($this->admin, (int) $a->id, (int) $this->admin->id, 0, $level));
		InboxAccess::clearCache();
		$s = new InboxSync($this->db);
		$a->fetch($a->id);
		$this->assertGreaterThanOrEqual(0, $s->run($a, microtime(true) + 30, array('force' => true)), $s->error);

		return $a;
	}

	/**
	 * @param string $raw   Raw mail
	 * @param string $msgid Message-ID (removed at the end)
	 * @return void
	 */
	protected function append($raw, $msgid)
	{
		$this->appended[] = $msgid;
		$this->other()->appendMessage('INBOX', $raw);
	}

	/**
	 * @param InboxAccount $a     Mailbox
	 * @param string       $msgid Message-ID
	 * @return int Row of the index
	 */
	protected function rowId(InboxAccount $a, $msgid)
	{
		$r = $this->db->getRow("SELECT rowid FROM ".$this->db->prefix()."inbox_mail WHERE fk_account = ".((int) $a->id)." AND message_id = '".$this->db->escape($msgid)."'");

		return is_object($r) ? (int) $r->rowid : 0;
	}

	/**
	 * Operators of the search, in English and translated
	 *
	 * @return void
	 */
	public function testSearchQuery()
	{
		global $langs;

		$q = InboxSearchQuery::parse('from:dupont "bride dn50" has:attachment before:2026-01-31 subject:devis 10:30 tag:urgent', $langs);
		$this->assertSame(array('dupont'), $q['from']);
		$this->assertSame(array('bride dn50', '10:30'), $q['words'], 'a phrase in quotes, « 10:30 » stays a word');
		$this->assertTrue($q['attachment']);
		$this->assertSame(gmmktime(0, 0, 0, 1, 31, 2026), $q['before']);
		$this->assertSame(array('devis'), $q['subject']);
		$this->assertSame(array('urgent'), $q['tag']);
		$this->assertTrue(InboxSearchQuery::isEmpty(InboxSearchQuery::parse('   ', $langs)));
		$fr = new Translate('', $GLOBALS['conf']);
		$fr->setDefaultLang('fr_FR');
		$fr->loadLangs(array('main', 'inbox@inbox'));
		$q = InboxSearchQuery::parse('de:marie sujet:été pj:oui avant:31/01/2026', $fr);
		$this->assertSame(array('marie'), $q['from']);
		$this->assertSame(array('été'), $q['subject']);
		$this->assertTrue($q['attachment']);
		$this->assertSame(gmmktime(0, 0, 0, 1, 31, 2026), $q['before']);
		// Combining accent (« e » + U+0301) read as the composed form
		$q = InboxSearchQuery::parse("e\u{0301}te\u{0301}", $langs);
		$this->assertSame(array('été'), $q['words']);
	}

	/**
	 * CA-01, CA-08: pages by cursor without hole nor double, never a mail of a mailbox not given, quotes and % harmless
	 *
	 * @return void
	 */
	public function testSearchSql()
	{
		global $langs;

		$this->needDovecot();
		// A mail of this test, its words found nowhere else: the test box holds what other runs left there
		$tok = 'srch'.bin2hex(random_bytes(4));
		$this->append("Message-ID: <reading-search@inbox-test.invalid>\r\nFrom: Jean Dupont <j.".$tok."@acme.invalid>\r\nTo: ".self::BOX
			."\r\nSubject: Demande de prix raccords ".$tok." DN25\r\nDate: ".date('r')."\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nBonjour.\r\n", 'reading-search@inbox-test.invalid');
		$a = $this->readyBox();
		$inbox = $this->db->getRow("SELECT rowid, total FROM ".$this->db->prefix()."inbox_folder WHERE fk_account = ".((int) $a->id)." AND role = 'inbox'");
		$engine = new InboxSearchSql($this->db);
		$seen = array();
		$cursor = '';
		do {
			$page = $engine->search(array((int) $a->id), (int) $inbox->rowid, array('sort' => 'subject', 'dir' => 'asc'), $cursor, 1);
			foreach ($page['rows'] as $r) {
				$this->assertArrayNotHasKey($r['id'], $seen, 'no mail twice');
				$seen[$r['id']] = true;
			}
			$cursor = $page['next'];
		} while ($cursor !== '');
		$count = (int) $this->db->getRow("SELECT COUNT(rowid) AS n FROM ".$this->db->prefix()."inbox_mail WHERE fk_folder = ".((int) $inbox->rowid))->n;
		$this->assertCount($count, $seen, 'every mail of the folder, page by page');

		$this->assertSame(1, $engine->search(array((int) $a->id), 0, InboxSearchQuery::parse('subject:"raccords '.$tok.'"', $langs), '', 50)['total'], 'search in the whole mailbox');
		$res = $engine->search(array((int) $a->id), 0, InboxSearchQuery::parse('from:'.$tok.' subject:DN25', $langs), '', 50);
		$this->assertSame(1, $res['total']);
		$this->assertSame('j.'.$tok.'@acme.invalid', $res['rows'][0]['from_email']);
		foreach (array("%", "_", "' OR 1=1 -- ", '\\', '"') as $evil) {
			$this->assertSame(0, $engine->search(array((int) $a->id), 0, InboxSearchQuery::parse($evil.'zz', $langs), '', 50)['total'], 'harmless: '.$evil);
		}
		$this->assertSame(0, $engine->search(array((int) $a->id + 100000), 0, array(), '', 50)['total'], 'another mailbox: nothing');
		$this->assertSame(0, $engine->search(array(), 0, array(), '', 50)['total'], 'no mailbox: nothing');
		$this->assertSame(0, $engine->search(array((int) $a->id), 0, array(), 'not-a-cursor', 50)['total'], 'a broken cursor is ignored, never an error');
	}

	/**
	 * Remote pictures always shown without a proof of the sender: only for a mail sent by Inbox from the mailbox
	 * (sent folder, its address, its Message-ID in the journal of the mails sent), never a draft nor a copy
	 *
	 * @return void
	 */
	public function testOwnMailIsAMailSentByInbox()
	{
		$box = $this->box(true, array('status' => InboxAccount::STATUS_ACTIVE));
		$reader = new InboxReader($this->db);
		$reader->account = $box;
		$mid = 'own-'.bin2hex(random_bytes(6)).'@inbox-test.invalid';
		$reader->row = (object) array('folder_role' => 'sent', 'from_email' => strtoupper($box->email), 'message_id' => $mid);
		$this->assertFalse($reader->isOwnMail(), 'copied there by another program: not proven');
		InboxActionLog::add($this->db, $this->admin, (int) $box->id, 'send', array((object) array('message_id' => $mid, 'subject' => 'x')));
		$this->assertTrue($reader->isOwnMail(), 'sent by Inbox');
		$reader->row->message_id = '<'.$mid.'>';
		$this->assertTrue($reader->isOwnMail(), 'with the angle brackets');
		$reader->row->folder_role = 'drafts';
		$this->assertFalse($reader->isOwnMail(), 'never a draft');
		$reader->row->folder_role = 'sent';
		$reader->row->from_email = 'boss@inbox-test.invalid';
		$this->assertFalse($reader->isOwnMail(), 'another sender');
		$other = $this->box(true, array('email' => 'other@inbox-test.invalid', 'status' => InboxAccount::STATUS_ACTIVE));
		$reader->account = $other;
		$reader->row->from_email = $other->email;
		$this->assertFalse($reader->isOwnMail(), 'sent by another mailbox');
	}

	/**
	 * CA-01, CA-07: a mail of a mailbox without access is « not found »; reading never writes a flag; read / unread
	 * changes \Seen only
	 *
	 * @return void
	 */
	public function testReaderAccessAndFlags()
	{
		$this->needDovecot();
		$a = $this->readyBox();
		$id = $this->rowId($a, 'seed-1@inbox-test.invalid');
		$this->assertGreaterThan(0, $id);

		$stranger = $this->user('reader_stranger');
		$stranger->loadRights();
		$r = new InboxReader($this->db);
		$this->assertFalse($r->load($stranger, $id), 'no access: not found');
		$this->assertSame('not_found', $r->errorCode);
		$this->assertFalse($r->load($this->admin, 99999999));

		$before = $this->flags();
		$this->db->query("DELETE FROM ".$this->db->prefix()."inbox_message WHERE mailbox = '".self::BOX."'");
		$this->assertTrue($r->load($this->admin, $id));
		$raw = $r->raw($this->admin);
		$this->assertNotNull($raw, $r->error);
		$d = $r->describe($this->admin, $raw);
		$this->assertSame('Demande de prix raccords inox DN25', $d['subject']);
		$this->assertSame($raw, $r->raw($this->admin), 'second reading from the cache');
		$this->assertSame($before, $this->flags(), 'CA-07: reading writes no flag');

		$seenBefore = (int) $r->row->seen;
		$this->assertTrue($r->setSeen(!$seenBefore), $r->error);
		$after = $this->flags();
		$this->assertNotSame($before, $after, '\\Seen written');
		$this->assertSame(str_replace(array('\\\\Seen ', ' \\\\Seen', '\\\\Seen'), '', $before), str_replace(array('\\\\Seen ', ' \\\\Seen', '\\\\Seen'), '', $after), 'only \\Seen changed');
		$this->assertSame($seenBefore ? 0 : 1, (int) $this->db->getRow("SELECT seen FROM ".$this->db->prefix()."inbox_mail WHERE rowid = ".$id)->seen, 'index follows');
		$this->assertTrue($r->setSeen((bool) $seenBefore), $r->error);
		$this->assertSame($before, $this->flags(), 'back as before');
	}

	/**
	 * CA-04, CA-09: hostile HTML, remote pictures and trackers, misleading parts of a mail; report of non delivery,
	 * signed and encrypted mails
	 *
	 * @return void
	 */
	public function testMailAnalysis()
	{
		$this->needDovecot();
		$a = $this->readyBox();
		$html = '<p>Bonjour</p><script>alert(1)</script><img src=x onerror="alert(2)"><a href="javascript:alert(3)">x</a>'
			.'<svg onload="alert(4)"></svg><iframe srcdoc="<script>alert(5)</script>"></iframe><form action="https://evil.invalid"><input></form>'
			.'<img src="https://track.example.invalid/open?id=1" width="1" height="1"><img src="https://img.example.invalid/a.png"><base href="https://evil.invalid/">'
			.'<meta http-equiv="refresh" content="0;url=https://evil.invalid"><a href="https://ok.example.org/">https://www.banque.example/</a>';
		$raw = "Message-ID: <reading-html@inbox-test.invalid>\r\nFrom: Lettre <news@shop.example.invalid>\r\nTo: ".self::BOX."\r\nSubject: =?UTF-8?Q?Lettre_=C3=A9t=C3=A9?=\r\nDate: ".date('r')
			."\r\nAuthentication-Results: mx.inbox-test.invalid; spf=pass smtp.mailfrom=x; dkim=fail; dmarc=fail\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n".$html."\r\n";
		$this->append($raw, 'reading-html@inbox-test.invalid');
		$dsn = "Message-ID: <reading-dsn@inbox-test.invalid>\r\nFrom: MAILER-DAEMON <mailer-daemon@inbox-test.invalid>\r\nTo: ".self::BOX."\r\nSubject: Undelivered\r\nDate: ".date('r')
			."\r\nMIME-Version: 1.0\r\nContent-Type: multipart/report; report-type=delivery-status; boundary=\"b1\"\r\n\r\n--b1\r\nContent-Type: text/plain\r\n\r\nFailed.\r\n--b1\r\n"
			."Content-Type: message/delivery-status\r\n\r\nReporting-MTA: dns; mx\r\n\r\nFinal-Recipient: rfc822; nobody@client.example.invalid\r\nAction: failed\r\nStatus: 5.1.1\r\n"
			."Diagnostic-Code: smtp; 550 5.1.1 User unknown\r\n--b1--\r\n";
		$this->append($dsn, 'reading-dsn@inbox-test.invalid');
		$enc = "Message-ID: <reading-enc@inbox-test.invalid>\r\nFrom: S <s@bank.example.invalid>\r\nTo: ".self::BOX."\r\nSubject: Chiffre\r\nDate: ".date('r')
			."\r\nMIME-Version: 1.0\r\nContent-Type: application/pkcs7-mime; smime-type=enveloped-data; name=\"smime.p7m\"\r\nContent-Transfer-Encoding: base64\r\n\r\nAAAA\r\n";
		$this->append($enc, 'reading-enc@inbox-test.invalid');
		$s = new InboxSync($this->db);
		$a->fetch($a->id);
		$s->run($a, microtime(true) + 30, array('force' => true));

		$r = new InboxReader($this->db);
		$this->assertTrue($r->load($this->admin, $this->rowId($a, 'reading-html@inbox-test.invalid')));
		$raw = $r->raw($this->admin);
		$d = $r->describe($this->admin, $raw);
		$this->assertSame('Lettre été', $d['subject']);
		$this->assertTrue($d['body']['remote']);
		$this->assertSame(1, $d['body']['trackers']);
		$this->assertTrue($d['auth']['fail'], 'DMARC fail read from the topmost Authentication-Results');
		$this->assertFalse($d['body']['images'], 'never remote pictures for a mail that fails authentication');
		$message = InboxMimeParser::parse($raw);
		$remote = false;
		$doc = InboxMimeParser::safeHtml($message->bodyHtml, array(), $remote);
		foreach (array('<script', 'onerror', 'onload', 'javascript:', '<iframe', '<form', '<input', '<base', 'http-equiv', '<svg') as $bad) {
			$this->assertStringNotContainsStringIgnoringCase($bad, $doc, 'CA-04: '.$bad.' removed');
		}
		$this->assertStringContainsString('rel="noopener noreferrer"', $doc);

		$this->assertTrue($r->load($this->admin, $this->rowId($a, 'reading-dsn@inbox-test.invalid')));
		$d = $r->describe($this->admin, $r->raw($this->admin));
		$this->assertSame('nobody@client.example.invalid', $d['report']['recipients'][0]['email']);
		$this->assertSame(array('failed', '5.1.1', 'no_user'), array($d['report']['recipients'][0]['action'], $d['report']['recipients'][0]['status'], $d['report']['recipients'][0]['family']));
		$this->assertStringContainsString('User unknown', $d['report']['recipients'][0]['diagnostic']);

		$this->assertTrue($r->load($this->admin, $this->rowId($a, 'reading-enc@inbox-test.invalid')));
		$d = $r->describe($this->admin, $r->raw($this->admin));
		$this->assertTrue($d['security']['encrypted'], 'CA-09: encrypted, never an empty body');
	}

	/**
	 * Recette of 2026-11-06: a subject with an emoji (4 bytes) was refused by the database connected in utf8 and the
	 * mail silently left out of the index. It is indexed now (emoji removed from the index only), and an error of the
	 * database is reported on the folder instead of being taken for « already there »
	 *
	 * @return void
	 */
	/**
	 * Encoded words left by the reader of the library in a subject or a name (UX fix series): decoded, adjacent words
	 * joined (a character cut between two words), other charsets converted, a text only looking like one kept
	 *
	 * @return void
	 */
	public function testEncodedWordsLeft()
	{
		$this->assertSame('Fwd: Évolution de l’UE à compter du 1er juillet : préparez-vous dès maintenant',
			InboxMimeParser::decodeWords('Fwd: Évolution de =?UTF-8?Q?l=E2=80=99UE_=C3=A0_compter_du_1er_juillet_=3A_pr=C3=A9parez-vous?= dès maintenant'));
		$this->assertSame("Certificats liés à l'expédition EXP25 / 0022", InboxMimeParser::decodeWords("Certificats liés à l'e=?UTF-8?Q?xp=C3=A9dition_EXP25?= / 0022"));
		$this->assertSame('été', InboxMimeParser::decodeWords('=?UTF-8?Q?=C3?= =?UTF-8?Q?=A9t=C3=A9?='));
		$this->assertSame('Été à suivre', InboxMimeParser::decodeWords('=?UTF-8?B?w4l0w6k=?= =?UTF-8?B?IMOgIA==?=suivre'));
		$this->assertSame('café crème', InboxMimeParser::decodeWords('=?ISO-8859-1?Q?caf=E9?= cr=?utf-8?q?=C3=A8me?='));
		$this->assertSame('Un sujet =? pas encodé ?=', InboxMimeParser::decodeWords('Un sujet =? pas encodé ?='));
		$this->assertSame('=?UTF-8?Q?=FF?=', InboxMimeParser::decodeWords('=?UTF-8?Q?=FF?='));
		$this->assertSame('Re: =?unknown-8bit?Q?caf=E9?= ok', InboxMimeParser::decodeWords('Re: =?unknown-8bit?Q?caf=E9?= ok'), 'charset unknown to PHP: word kept, on PHP 7 as on PHP 8');
	}

	/**
	 * Charset unknown to PHP (« unknown-8bit ») declared by a part of a mail: PHP 8 threw a ValueError that stopped the
	 * reading of the mail, PHP 7 gave a warning and « ? » in place of the accents. The text is read as ISO-8859-1 when
	 * it is not UTF-8, like a part without charset
	 *
	 * @return void
	 */
	public function testUnknownCharset()
	{
		$this->assertSame('café', InboxMimeParser::toUtf8("caf\xE9", 'unknown-8bit'));
		$this->assertSame('café', InboxMimeParser::toUtf8('café', 'x-unknown'), 'UTF-8 kept');
		$this->assertSame('café', InboxMimeParser::toUtf8("caf\xE9", 'ISO-8859-1'), 'known charset converted as before');
		$raw = "Message-ID: <reading-charset@inbox-test.invalid>\r\nFrom: a@inbox-test.invalid\r\nTo: ".self::BOX
			."\r\nSubject: Charset\r\nDate: ".date('r')
			."\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=unknown-8bit\r\nContent-Transfer-Encoding: 8bit\r\n\r\nUn caf\xE9 cr\xE8me\r\n";
		$this->assertSame('Un café crème', trim(InboxMimeParser::parse($raw)->bodyText));
	}

	/**
	 * Charset of the ISO-8859 series written without its first dash (« iso8859-1 »): unknown to mbstring, the encoded
	 * word of a subject stayed as is (a read receipt of Thunderbird: « =?iso8859-1?Q?Accus=E9_de_r=E9ception_(affich=E9)?= »)
	 * and a body in iso8859-15 was read as ISO-8859-1 (« ¤ » in place of « € »)
	 *
	 * @return void
	 */
	public function testCharsetWithoutDash()
	{
		$this->assertSame('Accusé de réception (affiché) -Votre proposition',
			InboxMimeParser::decodeWords('=?iso8859-1?Q?Accus=E9_de_r=E9ception_(affich=E9)?= -Votre proposition'));
		$this->assertSame('Žluťoučký', InboxMimeParser::decodeWords('=?ISO8859-2?Q?=AElu=BBou=E8k=FD?='));
		$this->assertSame('100 €', InboxMimeParser::decodeWords('=?iso_8859_15?Q?100_=A4?='));
		$this->assertSame('café 100 €', InboxMimeParser::toUtf8("caf\xE9 100 \xA4", 'iso8859-15'));
		$this->assertSame('Re: =?iso8859-99?Q?caf=E9?=', InboxMimeParser::decodeWords('Re: =?iso8859-99?Q?caf=E9?='), 'no such charset: word kept');
		$raw = "Message-ID: <reading-iso8859@inbox-test.invalid>\r\nFrom: a@inbox-test.invalid\r\nTo: ".self::BOX
			."\r\nSubject: =?iso8859-1?Q?Accus=E9_de_r=E9ception_(affich=E9)?= -Votre proposition\r\nDate: ".date('r')
			."\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=iso8859-15\r\nContent-Transfer-Encoding: 8bit\r\n\r\nTotal 100 \xA4\r\n";
		$message = InboxMimeParser::parse($raw);
		$this->assertSame('Accusé de réception (affiché) -Votre proposition', $message->subject);
		$this->assertSame('Total 100 €', trim($message->bodyText));
	}

	/**
	 * Code pages of Windows unknown to mbstring (1250, 1253, 1255 to 1258, 874): the encoded word of a subject or a name
	 * stayed as is, and a body was read as ISO-8859-1, with the wrong letters
	 *
	 * @return void
	 */
	public function testWindowsCodePages()
	{
		if (!function_exists('iconv')) {
			$this->markTestSkipped('Extension iconv missing');
		}
		$words = array(
			'=?windows-1250?Q?=8Elu=9Dou=E8k=FD?=' => 'Žluťoučký',
			'=?windows-1253?Q?=CA=E1=EB=E7=EC=DD=F1=E1?=' => 'Καλημέρα',
			'=?windows-1255?Q?=F9=EC=E5=ED?=' => 'שלום',
			'=?windows-1256?B?0+HH4w==?=' => 'سلام',
			'=?windows-1257?Q?=F0alis?=' => 'šalis',
			'=?windows-1258?Q?=D0=F5n?=' => 'Đơn',
			'=?windows-874?Q?=E4=B7=C2?=' => 'ไทย',
			'=?CP1250?Q?=E8aj?=' => 'čaj',
			'=?windows-1252?Q?100_=80?=' => '100 €',
			'=?windows-1251?Q?=C4=E0?=' => 'Да',
		);
		foreach ($words as $word => $text) {
			$this->assertSame('Re: '.$text, InboxMimeParser::decodeWords('Re: '.$word), $word);
		}
		foreach (array('=?windows-1259?Q?caf=E9?=' => 'no such code page', '=?windows-1250?Q?a=81b?=' => 'a byte this code page does not have') as $word => $why) {
			$this->assertSame($word, InboxMimeParser::decodeWords($word), $why.': word kept');
		}
		$this->assertSame('café', InboxMimeParser::toUtf8("caf\xE9", 'windows-1250//IGNORE'), 'not a name of the list: read as before');
		$raw = "Message-ID: <reading-cp1250@inbox-test.invalid>\r\nFrom: =?windows-1250?Q?Ji=F8=ED?= <a@inbox-test.invalid>\r\nTo: ".self::BOX
			."\r\nSubject: =?windows-1250?Q?=E8aj?=\r\nDate: ".date('r')
			."\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=windows-1250\r\nContent-Transfer-Encoding: 8bit\r\n\r\n\x8Elu\x9Dou\xE8k\xFD\r\n";
		$message = InboxMimeParser::parse($raw);
		$this->assertSame('čaj', $message->subject);
		$this->assertSame('Jiří', $message->fromName);
		$this->assertSame('Žluťoučký', trim($message->bodyText));
	}

	/**
	 * A subject with « ; » is read whole: plain, encoded, folded
	 *
	 * @return void
	 */
	public function testSubjectWithSemicolon()
	{
		$head = "Message-ID: <reading-semicolon@inbox-test.invalid>\r\nFrom: a@inbox-test.invalid\r\nTo: ".self::BOX."\r\n";
		$body = "\r\nContent-Type: text/plain\r\n\r\nHello\r\n";
		$this->assertSame('Quote; urgent', InboxMimeParser::parse($head.'Subject: Quote; urgent'.$body)->subject);
		$encoded = '=?UTF-8?B?'.base64_encode('Spécialiste robinetterie &amp; tuyauterie - ROANNE').'?=';
		$this->assertSame('Spécialiste robinetterie &amp; tuyauterie - ROANNE', InboxMimeParser::parse($head.'Subject: '.$encoded.$body)->subject);
		$this->assertSame('First; second part', InboxMimeParser::parse($head."Subject: First;\r\n second part".$body)->subject, 'folded');
	}

	/**
	 * A boundary followed by another parameter on its line is split with every version of the library
	 *
	 * @return void
	 */
	public function testBoundaryFollowedByParameter()
	{
		$this->assertSame(
			"Content-Type: multipart/alternative; charset=UTF-8\r\n boundary=part_1",
			InboxMimeParser::boundaryLast('Content-Type: multipart/alternative; boundary=part_1; charset=UTF-8')
		);
		$this->assertSame("Content-Type: multipart/mixed;\r\n boundary=\"x\"", InboxMimeParser::boundaryLast("Content-Type: multipart/mixed;\r\n boundary=\"x\""), 'last already');
		$raw = "Message-ID: <reading-boundary@inbox-test.invalid>\r\nFrom: a@inbox-test.invalid\r\nTo: ".self::BOX."\r\nSubject: b\r\n"
			."Content-Type: multipart/alternative; boundary=part_1; charset=UTF-8\r\n\r\n"
			."--part_1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nPushed\r\n"
			."--part_1\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Pushed</p>\r\n--part_1--\r\n";
		$message = InboxMimeParser::parse($raw);
		$this->assertSame('Pushed', trim($message->bodyText));
		$this->assertSame('<p>Pushed</p>', trim($message->bodyHtml));
	}

	public function testEmojiIndexed()
	{
		$fake = new stdClass();
		$fake->forcecharset = 'utf8';
		$this->assertSame('Zomb vient de publier', InboxHeaderParser::forDb($fake, "\u{1F44B}Zomb vient de publier"));
		$this->assertSame('Lien : x', InboxHeaderParser::forDb($fake, "Lien : \u{1F517} x"));
		$this->assertSame('Été à 10 €', InboxHeaderParser::forDb($fake, 'Été à 10 €'), '3 bytes characters kept');
		$fake->forcecharset = 'utf8mb4';
		$this->assertSame("\u{1F44B}Zomb", InboxHeaderParser::forDb($fake, "\u{1F44B}Zomb"), 'kept with utf8mb4');

		$this->needDovecot();
		$a = $this->readyBox();
		$raw = "Message-ID: <reading-emoji@inbox-test.invalid>\r\nFrom: =?UTF-8?Q?Zomb_=F0=9F=91=8B?= <x@facebookmail.example.invalid>\r\nTo: ".self::BOX
			."\r\nSubject: =?UTF-8?Q?=F0=9F=91=8BZomb_vient_de_publier?=\r\nDate: ".date('r')."\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nCorps \xF0\x9F\x94\x97 lien\r\n";
		$this->append($raw, 'reading-emoji@inbox-test.invalid');
		$s = new InboxSync($this->db);
		$a->fetch($a->id);
		$s->run($a, microtime(true) + 30, array('force' => true));
		$id = $this->rowId($a, 'reading-emoji@inbox-test.invalid');
		$this->assertGreaterThan(0, $id, 'mail with emojis indexed');
		$row = $this->db->getRow("SELECT subject, from_name FROM ".$this->db->prefix()."inbox_mail WHERE rowid = ".$id);
		$this->assertStringContainsString('Zomb vient de publier', $row->subject);
		$r = new InboxReader($this->db);
		$this->assertTrue($r->load($this->admin, $id));
		$d = $r->describe($this->admin, $r->raw($this->admin));
		$this->assertStringContainsString("\u{1F44B}", $d['subject'], 'the reading keeps the emoji (read on the server)');
	}

	/**
	 * B12: quota read with the folders and kept on the mailbox
	 *
	 * @return void
	 */
	public function testQuota()
	{
		$this->needDovecot();
		$a = $this->readyBox();
		$a->loadSyncState();
		$this->assertSame(102400, (int) $a->quota_limit, 'quota of the test Dovecot: 100 MB');
		$this->assertGreaterThan(0, (int) $a->quota_used);
		$this->assertLessThan((int) $a->quota_limit, (int) $a->quota_used);
	}

	/**
	 * Mail removed by another client after the last pass: « gone », its row leaves the index
	 *
	 * @return void
	 */
	public function testMailGone()
	{
		$this->needDovecot();
		$a = $this->readyBox();
		$raw = "Message-ID: <reading-gone@inbox-test.invalid>\r\nFrom: X <x@example.invalid>\r\nTo: ".self::BOX."\r\nSubject: Gone\r\nDate: ".date('r')."\r\n\r\nBody\r\n";
		$this->append($raw, 'reading-gone@inbox-test.invalid');
		$s = new InboxSync($this->db);
		$a->fetch($a->id);
		$s->run($a, microtime(true) + 30, array('force' => true));
		$id = $this->rowId($a, 'reading-gone@inbox-test.invalid');
		$this->assertGreaterThan(0, $id);
		$p = $this->other();
		$p->selectFolder('INBOX');
		foreach ((array) $p->search(array('HEADER', 'Message-ID', '"reading-gone@inbox-test.invalid"'), true) as $u) {
			$p->requestAndResponse('UID STORE', array((string) $u, '+FLAGS.SILENT', '(\\Deleted)'));
		}
		$p->expunge();
		$this->db->query("DELETE FROM ".$this->db->prefix()."inbox_message WHERE message_id = 'reading-gone@inbox-test.invalid'");
		$r = new InboxReader($this->db);
		$this->assertTrue($r->load($this->admin, $id));
		$this->assertNull($r->raw($this->admin));
		$this->assertSame('gone', $r->errorCode);
		$this->assertSame(0, $this->rowId($a, 'reading-gone@inbox-test.invalid'), 'row removed from the index');
	}

	/**
	 * CA-05: test extension .virus blocked, command refused by $dolibarr_main_restrict_os_commands never « clean »,
	 * file above the size scanned never « clean », EICAR blocked when an antivirus answers; checks without antivirus
	 *
	 * @return void
	 */
	public function testAntivirus()
	{
		global $conf, $dolibarr_main_restrict_os_commands;

		$scan = new InboxAttachmentScan($this->db);
		$this->assertSame(InboxAttachmentScan::INFECTED, $scan->check('abc', 'test.virus')['state']);

		$saved = array('INBOX_AV_SCAN' => getDolGlobalString('INBOX_AV_SCAN'), 'MAIN_ANTIVIRUS_COMMAND' => getDolGlobalString('MAIN_ANTIVIRUS_COMMAND'), 'INBOX_ANTIVIRUS_MAX_MB' => getDolGlobalString('INBOX_ANTIVIRUS_MAX_MB'));
		$restrict = $dolibarr_main_restrict_os_commands;
		try {
			$conf->global->INBOX_AV_SCAN = '1';
			$conf->global->MAIN_ANTIVIRUS_COMMAND = '/usr/bin/clamdscan';
			$dolibarr_main_restrict_os_commands = 'mysqldump, mysql';
			$this->assertSame(InboxAttachmentScan::UNSCANNED, $scan->check('content '.uniqid(), 'a.txt')['state'], 'command not allowed: not scanned, never clean');
			$conf->global->INBOX_ANTIVIRUS_MAX_MB = '1';
			$this->assertSame(InboxAttachmentScan::TOO_BIG, $scan->check(str_repeat('a', 1048577), 'big.bin')['state']);
			$conf->global->INBOX_ANTIVIRUS_MAX_MB = '';
			$conf->global->INBOX_AV_SCAN = '0';
			$this->assertSame(InboxAttachmentScan::OFF, $scan->check('content', 'a.txt')['state']);
			if (is_executable('/usr/bin/clamdscan') && @file_exists('/run/clamav/clamd.ctl')) {
				$conf->global->INBOX_AV_SCAN = '1';
				$conf->global->MAIN_ANTIVIRUS_PARAM = '--stream';
				$dolibarr_main_restrict_os_commands = 'clamdscan';
				$eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
				$v = $scan->check($eicar, 'facture.com');
				$this->assertSame(InboxAttachmentScan::INFECTED, $v['state'], 'EICAR blocked: '.$v['message']);
				$this->assertStringContainsString('Eicar', $v['message']);
				$this->assertSame(InboxAttachmentScan::INFECTED, $scan->check($eicar, 'facture.com')['state'], 'verdict kept');
			}
		} finally {
			foreach ($saved as $k => $v) {
				$conf->global->$k = $v;
			}
			$dolibarr_main_restrict_os_commands = $restrict;
			$this->db->query("DELETE FROM ".$this->db->prefix()."inbox_attachment_scan WHERE sha1 = '".sha1('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*')."'");
		}

		$this->assertContains('InboxAttDoubleExt', InboxAttachmentScan::warnings('MZ', 'facture.pdf.exe'));
		$this->assertContains('InboxAttExecutable', InboxAttachmentScan::warnings('MZ', 'facture.pdf.exe'));
		$this->assertContains('InboxAttPdfJs', InboxAttachmentScan::warnings("%PDF-1.4\n1 0 obj << /JavaScript 2 0 R >>", 'x.pdf'));
		$this->assertContains('InboxAttHiddenChar', InboxAttachmentScan::warnings('x', "facture\u{202E}fdp.exe"), 'direction character');
		$this->assertNotContains('InboxAttDoubleExt', InboxAttachmentScan::warnings('x', "facture\u{202E}fdp.exe"), 'its own warning');
		$this->assertContains('InboxAttHiddenChar', InboxAttachmentScan::warnings('MZ', 'facture_fdp.exe', true), 'name already cleaned, flag of the parser');
		$this->assertSame(array(), InboxAttachmentScan::warnings('%PDF-1.4 ok', 'devis.pdf'));
	}

	/**
	 * Types read from the content: a ZIP storing a PDF stays a ZIP; preview kinds
	 *
	 * @return void
	 */
	public function testKinds()
	{
		$zip = "PK\x03\x04".str_repeat("\0", 26).'%PDF-1.4 inside';
		$this->assertSame('zip', InboxMimeParser::kind($zip));
		$this->assertSame('pdf', InboxMimeParser::kind('%PDF-1.7'));
		$this->assertSame('pdf', InboxMimeParser::kind("garbage\n%PDF-1.7"));
		$this->assertSame('zip', InboxReader::previewKind(array('content' => $zip, 'name' => 'dossier.zip', 'mime' => 'application/zip')));
		$this->assertSame('other', InboxReader::previewKind(array('content' => $zip, 'name' => 'plan.docx', 'mime' => '')));
		$this->assertSame('image', InboxReader::previewKind(array('content' => "\x89PNG....", 'name' => 'x.jpg', 'mime' => '')));
		$this->assertSame('csv', InboxReader::previewKind(array('content' => "a;b\n1;2", 'name' => 'liste.csv', 'mime' => '')));
		$this->assertSame('mail', InboxReader::previewKind(array('content' => 'From: x', 'name' => 'a.eml', 'mime' => 'message/rfc822')));
		$this->assertSame(2, InboxReader::countTrackers('<img src="https://a.invalid/o.gif" width="1" height="1"><img src="https://list-manage.com/track/open.php?u=1"><img src="https://a.invalid/logo.png" width="200">'));
		$h = InboxReader::headers("Subject: =?UTF-8?B?w6l0w6k=?=\r\nX-Long: a\r\n b\r\nBad line\r\n\r\nbody");
		$this->assertSame(array(array('Subject', 'été'), array('X-Long', 'a b')), $h);
		$auth = InboxReader::authResults(array(array('Authentication-Results', 'mx; spf=softfail; dkim=fail; dmarc=none'), array('Authentication-Results', 'forged; dmarc=pass')));
		$this->assertTrue($auth['fail'], 'only the topmost result counts');
	}

	/**
	 * A body part marked « Content-Disposition: inline » is the body, not an attachment (1.79.0: a mail whose only
	 * HTML part said « inline » was shown empty); a named part stays a file
	 *
	 * @return void
	 */
	public function testInlineBodyPart()
	{
		$raw = "From: a@example.invalid\r\nTo: b@example.invalid\r\nSubject: Certificat\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"XX\"\r\n\r\n"
			."--XX\r\nContent-Disposition: inline\r\nContent-Type: text/html; charset=\"utf-8\"\r\nContent-Description: Certificat\r\n\r\nMadame, Monsieur,<BR/>ci-joint les certificats.<BR/>\r\n"
			."--XX\r\nContent-Disposition: inline; filename=\"note.txt\"\r\nContent-Type: text/plain\r\n\r\nfile\r\n"
			."--XX\r\nContent-Disposition: attachment; filename=\"c.pdf\"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 x\r\n--XX--\r\n";
		$m = InboxMimeParser::parse($raw);
		$this->assertStringContainsString('ci-joint les certificats', $m->bodyHtml);
		$this->assertSame(array('note.txt', 'c.pdf'), array_column($m->attachments, 'name'), 'the body is not a file; a named inline part is');
	}

	/**
	 * A file name with a character that reverses its display (« facture_exe.pdf » for a program): the character is
	 * removed, the attachment keeps the mark « reversed » for its warning (1.179.0)
	 *
	 * @return void
	 */
	public function testReversedFileName()
	{
		$rlo = "\u{202E}";
		$raw = "From: a@example.invalid\r\nTo: b@example.invalid\r\nSubject: Facture\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"XX\"\r\n\r\n"
			."--XX\r\nContent-Type: text/plain\r\n\r\nCi-joint.\r\n"
			."--XX\r\nContent-Disposition: attachment; filename=\"=?UTF-8?B?".base64_encode('facture_'.$rlo.'fdp.exe')."?=\"\r\nContent-Type: application/pdf\r\n\r\nMZ x\r\n"
			."--XX\r\nContent-Disposition: attachment; filename=\"devis.pdf\"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 x\r\n--XX--\r\n";
		$m = InboxMimeParser::parse($raw);
		$this->assertSame(array('facture_fdp.exe', 'devis.pdf'), array_column($m->attachments, 'name'), 'the real order shown');
		$this->assertSame(array(1, 0), array_column($m->attachments, 'reversed'));
		$a = $m->attachments[0];
		$this->assertContains('InboxAttHiddenChar', InboxAttachmentScan::warnings($a['content'], $a['name'], !empty($a['reversed'])));
		$this->assertContains('InboxAttExecutable', InboxAttachmentScan::warnings($a['content'], $a['name'], !empty($a['reversed'])));
	}

	/**
	 * Subject and names of the senders: never shown reversed by a direction character, in the mail as in the list
	 * (1.179.1)
	 *
	 * @return void
	 */
	public function testReversedSubjectAndNames()
	{
		$rlo = "\u{202E}";
		$raw = "From: =?UTF-8?B?".base64_encode('Service '.$rlo.'lapyaP')."?= <a@example.invalid>\r\n"
			."To: =?UTF-8?B?".base64_encode("Paul\u{2066} Martin\u{2069}")."?= <b@example.invalid>\r\n"
			."Subject: =?UTF-8?B?".base64_encode('Facture '.$rlo.'fdp.exe')."?=\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n"
			."\u{05E9}\u{05DC}\u{05D5}\u{05DD}\u{200F}.\r\n";
		$m = InboxMimeParser::parse($raw);
		$this->assertSame('Facture fdp.exe', $m->subject);
		$this->assertSame('Service lapyaP', $m->fromName);
		$this->assertSame('Paul Martin', $m->to[0]['name']);
		$this->assertStringContainsString("\u{200F}", $m->bodyText, 'the text of the mail keeps its marks (RTL languages)');
		$h = InboxHeaderParser::parse(substr($raw, 0, (int) strpos($raw, "\r\n\r\n")));
		$this->assertSame('Facture fdp.exe', $h['subject'], 'list of the mails');
		$this->assertSame('Service lapyaP', $h['from_name']);
	}

	/**
	 * Verdict of the anti-spam filter of the server (1.44.0): SpamAssassin, Rspamd, the topmost header only
	 *
	 * @return void
	 */
	public function testSpamVerdict()
	{
		$sa = InboxReader::spamVerdict(array(array('X-Spam-Status', 'Yes, score=7.4 required=5.0 tests=BAYES_99,URIBL_BLACK autolearn=no version=3.4.6'),
			array('X-Spam-Status', 'No, score=-5.0 required=5.0')));
		$this->assertSame(array('engine' => 'spamassassin', 'spam' => true, 'score' => 7.4, 'required' => 5.0, 'tests' => array('BAYES_99', 'URIBL_BLACK')), $sa, 'the « No » written lower by the sender ignored');
		$rs = InboxReader::spamVerdict(array(array('X-Spamd-Result', 'default: False [3.10 / 15.00]; BAYES_HAM(-3.00)[99.99%]; R_SPF_ALLOW(-0.20)[+ip4:1.2.3.4]')));
		$this->assertSame('rspamd', $rs['engine']);
		$this->assertFalse($rs['spam']);
		$this->assertSame(array(3.1, 15.0), array($rs['score'], $rs['required']));
		$this->assertSame(array('BAYES_HAM', 'R_SPF_ALLOW'), $rs['tests']);
		$this->assertTrue(InboxReader::spamVerdict(array(array('X-Spam-Flag', 'YES')))['spam']);
		$this->assertNull(InboxReader::spamVerdict(array(array('Subject', 'x'))), 'no filter');
	}
}
