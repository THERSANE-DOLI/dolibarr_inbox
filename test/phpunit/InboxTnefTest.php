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
 * \file    inbox/test/phpunit/InboxTnefTest.php
 * \ingroup inbox
 * \brief   Files of a winmail.dat (TNEF) shown as attachments of the mail
 */

use PHPUnit\Framework\TestCase;

// From the command line only, never from the web: test/ stays in the Git branches
if (PHP_SAPI !== 'cli') {
	http_response_code(404);
	exit;
}

dol_include_once('/inbox/class/inboxsafe.class.php');
dol_include_once('/inbox/class/inboxmimeparser.class.php');
dol_include_once('/inbox/class/inboxtnefparser.class.php');

/**
 * No database: pure functions
 */
class InboxTnefTest extends TestCase
{
	/**
	 * @return void
	 */
	public static function setUpBeforeClass(): void
	{
		require_once DOL_DOCUMENT_ROOT.'/includes/webklex/php-imap/vendor/autoload.php';
	}

	/**
	 * One TNEF attribute
	 *
	 * @param int    $level 1 message, 2 attachment
	 * @param int    $id    Attribute id and type
	 * @param string $value Value
	 * @return string
	 */
	protected static function attr($level, $id, $value)
	{
		$sum = array_sum(array_map('ord', str_split($value === '' ? "\0" : $value))) & 0xFFFF;

		return chr($level).pack('V', $id).pack('V', strlen($value)).$value.pack('v', $sum);
	}

	/**
	 * Variable MAPI property (one value)
	 *
	 * @param int    $type  Type
	 * @param int    $id    Property id
	 * @param string $value Value
	 * @return string
	 */
	protected static function prop($type, $id, $value)
	{
		return pack('vv', $type, $id).pack('V', 1).pack('V', strlen($value)).str_pad($value, (strlen($value) + 3) & ~3, "\0");
	}

	/**
	 * TNEF stream with the attachments given
	 *
	 * @param array<int,array<string,mixed>> $files name (8 bit title), long (UTF-8, as PT_UNICODE), mime, cid, data, nested
	 * @param string                         $html  HTML body (bytes, charset in its <meta>)
	 * @return string
	 */
	protected static function tnef(array $files, $html = '')
	{
		$out = pack('V', InboxTnefParser::SIGNATURE).pack('v', 0x0001);
		$out .= self::attr(1, 0x00089006, pack('V', 0x00010000));
		$out .= self::attr(1, InboxTnefParser::ATT_OEM_CODEPAGE, pack('VV', 1252, 0));
		// Properties of the message: a sender (never read) and the HTML body when given
		$props = array(self::prop(0x001F, 0x0C1A, mb_convert_encoding("Forged Sender\0", 'UTF-16LE', 'UTF-8')));
		if ($html !== '') {
			$props[] = self::prop(0x0102, 0x1013, $html);
		}
		$out .= self::attr(1, InboxTnefParser::ATT_MSG_PROPS, pack('V', count($props)).implode('', $props));
		foreach ($files as $f) {
			$out .= self::attr(2, InboxTnefParser::ATT_ATTACH_REND_DATA, str_repeat("\0", 14));
			if (isset($f['name'])) {
				$out .= self::attr(2, InboxTnefParser::ATT_ATTACH_TITLE, $f['name']."\0");
			}
			if (isset($f['data'])) {
				$out .= self::attr(2, InboxTnefParser::ATT_ATTACH_DATA, $f['data']);
			}
			$props = array();
			// A fixed property first: the reader has to step over it
			$props[] = pack('vv', 0x0003, 0x0E21).pack('V', 7);
			if (isset($f['long'])) {
				$props[] = self::prop(0x001F, 0x3707, mb_convert_encoding($f['long']."\0", 'UTF-16LE', 'UTF-8'));
			}
			if (isset($f['mime'])) {
				$props[] = self::prop(0x001E, 0x370E, $f['mime']."\0");
			}
			if (isset($f['cid'])) {
				$props[] = self::prop(0x001E, 0x3712, $f['cid']."\0");
			}
			if (isset($f['nested'])) {
				$props[] = self::prop(0x000D, 0x3701, str_repeat("\x07", 16).$f['nested']);
			}
			$out .= self::attr(2, InboxTnefParser::ATT_ATTACHMENT, pack('V', count($props)).implode('', $props));
		}

		return $out;
	}

	/**
	 * @param string $winmail Content of the winmail.dat
	 * @return string Raw mail
	 */
	protected static function mail($winmail)
	{
		return "From: a@example.com\r\nTo: b@example.com\r\nSubject: BL\r\nMIME-Version: 1.0\r\n"
			."Content-Type: multipart/mixed; boundary=\"b1\"\r\n\r\n"
			."--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nBonjour\r\n"
			."--b1\r\nContent-Type: application/ms-tnef; name=\"winmail.dat\"\r\nContent-Disposition: attachment; filename=\"winmail.dat\"\r\n"
			."Content-Transfer-Encoding: base64\r\n\r\n".chunk_split(base64_encode($winmail))
			."--b1--\r\n";
	}

	/**
	 * Files of the stream: long Unicode name, 8 bit title, MIME type
	 *
	 * @return void
	 */
	public function testFiles()
	{
		$pdf = "%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF";
		$stream = self::tnef(array(
			array('name' => 'BL1.PDF', 'long' => 'Bordereau livraison é.pdf', 'mime' => 'application/pdf', 'data' => $pdf),
			array('name' => mb_convert_encoding('Certificat coulée.pdf', 'Windows-1252', 'UTF-8'), 'data' => $pdf.'2'),
		));
		$files = InboxTnefParser::files($stream);
		$this->assertCount(2, $files);
		$this->assertSame('Bordereau livraison é.pdf', $files[0]['name']);
		$this->assertSame('application/pdf', $files[0]['mime']);
		$this->assertSame($pdf, $files[0]['content']);
		$this->assertSame('Certificat coulée.pdf', $files[1]['name'], 'title in the code page of the stream');
		$this->assertSame($pdf.'2', $files[1]['content']);
	}

	/**
	 * A mail attached inside the stream gives its own files
	 *
	 * @return void
	 */
	public function testNestedMail()
	{
		$inner = self::tnef(array(array('name' => 'inner.txt', 'data' => 'hello')));
		$stream = self::tnef(array(array('name' => 'Mail', 'nested' => $inner), array('name' => 'a.txt', 'data' => 'A')));
		$names = array_column(InboxTnefParser::files($stream), 'name');
		$this->assertSame(array('inner.txt', 'a.txt'), $names);
	}

	/**
	 * Real winmail.dat of Exchange (two PDF, three logos of the signature) given by INBOX_TNEF_SAMPLE: a mail received,
	 * never put in the repository
	 *
	 * @return void
	 */
	public function testRealSample()
	{
		$file = (string) getenv('INBOX_TNEF_SAMPLE');
		if ($file === '' || !is_readable($file)) {
			$this->markTestSkipped('No sample (INBOX_TNEF_SAMPLE)');
		}
		$files = InboxTnefParser::files(file_get_contents($file));
		$this->assertSame(array('1942_001.pdf', '577345 HYDRO DMV 603603.1_4-26-00891-rev.01.pdf', 'image001.gif', 'image002.png', 'image003.png'), array_column($files, 'name'));
		$this->assertSame('pdf', InboxMimeParser::kind($files[1]['content']));
		$this->assertSame(1379773, strlen($files[1]['content']));
		$this->assertSame('image003.png@01DD8BCB.B6DE0B10', $files[4]['cid']);
		$this->assertStringContainsString('cid:image003.png@01DD8BCB.B6DE0B10', InboxTnefParser::parse(file_get_contents($file))['html']);
	}

	/**
	 * Broken or forged streams: never an error, never a read past the end
	 *
	 * @return void
	 */
	public function testBrokenStreams()
	{
		$this->assertSame(array(), InboxTnefParser::files('not tnef at all'));
		$this->assertSame(array(), InboxTnefParser::files(''));
		$stream = self::tnef(array(array('name' => 'a.pdf', 'long' => 'long.pdf', 'data' => str_repeat('x', 100))));
		for ($cut = 1; $cut < strlen($stream); $cut += 7) {
			$this->assertIsArray(InboxTnefParser::files(substr($stream, 0, $cut)));
		}
		// A length far larger than the stream
		$forged = pack('V', InboxTnefParser::SIGNATURE).pack('v', 1).chr(2).pack('V', InboxTnefParser::ATT_ATTACH_REND_DATA).pack('V', 0xFFFFFFF0);
		$this->assertSame(array(), InboxTnefParser::files($forged));
		// Properties with absurd counts
		$bad = pack('V', InboxTnefParser::SIGNATURE).pack('v', 1)
			.self::attr(2, InboxTnefParser::ATT_ATTACH_REND_DATA, '')
			.self::attr(2, InboxTnefParser::ATT_ATTACH_DATA, 'data')
			.self::attr(2, InboxTnefParser::ATT_ATTACHMENT, pack('V', 0xFFFFFFFF).pack('vv', 0x101F, 0x3707).pack('V', 0xFFFFFFFF));
		$files = InboxTnefParser::files($bad);
		$this->assertCount(1, $files);
		$this->assertSame('piece-jointe', $files[0]['name']);
	}

	/**
	 * In the mail: the files replace the winmail.dat; a winmail.dat without files stays
	 *
	 * @return void
	 */
	public function testMailAttachments()
	{
		$pdf = "%PDF-1.4\n%%EOF";
		$message = InboxMimeParser::parse(self::mail(self::tnef(array(
			array('name' => 'CCPU.pdf', 'mime' => 'application/pdf', 'data' => $pdf),
			array('name' => '../../etc/passwd', 'data' => 'x'),
		))));
		$this->assertSame(array('CCPU.pdf', 'passwd'), array_column($message->attachments, 'name'));
		$this->assertSame('pdf', $message->attachments[0]['kind']);
		$this->assertSame('winmail.dat', $message->attachments[0]['container']);
		$this->assertSame(0, $message->attachments[0]['embedded'], 'a file of the mail, not of an attached mail');
		$this->assertSame('Bonjour', trim($message->bodyText));

		// Logo of the signature (picture with a Content-ID) hidden; a Content-ID on a file that is not a picture hides nothing
		$png = "\x89PNG\r\n\x1a\n".str_repeat("\0", 20);
		$message = InboxMimeParser::parse(self::mail(self::tnef(array(
			array('name' => 'image001.png', 'cid' => 'image001.png@01DD8BCB', 'data' => $png),
			array('name' => 'photo.png', 'cid' => 'fake@x', 'data' => "MZ\x90\0program"),
			array('name' => 'plan.png', 'data' => $png),
		))));
		$this->assertSame(array(1, 0, 0), array_column($message->attachments, 'inline'));
		$this->assertSame(array('image001.png@01DD8BCB', '', ''), array_column($message->attachments, 'cid'), 'a Content-ID kept for real pictures only');
		$this->assertSame(array('photo.png', 'plan.png'), array_column($message->getFileAttachments(), 'name'));

		// HTML body of the container: shown when the mail has none, its logo by its Content-ID, the sender never read
		$html = '<html><head><meta charset="windows-1252"></head><body><p>Caf'.chr(0xE9).'</p><img src="cid:image001.png@01DD8BCB"></body></html>';
		$message = InboxMimeParser::parse(self::mail(self::tnef(array(array('name' => 'image001.png', 'cid' => 'image001.png@01DD8BCB', 'data' => $png)), $html)));
		$this->assertStringContainsString('<p>Café</p>', $message->bodyHtml);
		$this->assertSame('Bonjour', trim($message->bodyText), 'the text part stays the text');
		$this->assertSame('a@example.com', $message->fromEmail);
		$this->assertSame(1, $message->attachments[0]['inline']);
		$hasRemote = false;
		$this->assertStringContainsString('<p>Café</p>', InboxMimeParser::safeHtml($message->bodyHtml, array(), $hasRemote));
		// A mail with an HTML part of its own keeps it
		$own = str_replace("Content-Type: text/plain; charset=utf-8\r\n\r\nBonjour", "Content-Type: text/html; charset=utf-8\r\n\r\n<p>Own</p>", self::mail(self::tnef(array(), $html)));
		$this->assertStringContainsString('<p>Own</p>', InboxMimeParser::parse($own)->bodyHtml);
		$this->assertStringNotContainsString('Café', InboxMimeParser::parse($own)->bodyHtml);

		$empty = InboxMimeParser::parse(self::mail(self::tnef(array())));
		$this->assertSame(array('winmail.dat'), array_column($empty->attachments, 'name'));
		$this->assertArrayNotHasKey('container', $empty->attachments[0]);
	}
}
