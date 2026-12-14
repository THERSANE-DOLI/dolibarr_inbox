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
 * \file    inbox/class/inboxtnefparser.class.php
 * \ingroup inbox
 * \brief   Files packed in a TNEF attachment (winmail.dat of Outlook and Exchange), read only
 */

/**
 * Reader of the TNEF stream ([MS-OXTNEF]) that Outlook and Exchange send as « winmail.dat » (application/ms-tnef) when
 * the mail is written in « Rich text »: the real attachments of the mail are inside. The files are taken out, and the
 * HTML body when Outlook wrote one (the compressed RTF body is left aside): the text part of such a mail shows
 * « [cid:image003.png@...] » where the logos of the signature were.
 *
 * A container of the mail, not a viewer: the files found become attachments of the mail, shown and checked by the
 * antivirus like any other one.
 *
 * The stream is not trusted: every length is checked against the data left, sizes and counts are bounded.
 */
class InboxTnefParser
{
	const SIGNATURE = 0x223E9F78;

	const LVL_ATTACHMENT = 2;

	/** Attributes (id and type, [MS-OXTNEF] 2.1.3.2) */
	const ATT_OEM_CODEPAGE = 0x00069007;
	const ATT_MSG_PROPS = 0x00069003;
	const ATT_ATTACH_REND_DATA = 0x00069002;
	const ATT_ATTACH_TITLE = 0x00018010;
	const ATT_ATTACH_DATA = 0x0006800F;
	const ATT_ATTACHMENT = 0x00069005;

	/** MAPI properties of an attachment */
	const PR_ATTACH_DATA = 0x3701;
	const PR_ATTACH_FILENAME = 0x3704;
	const PR_ATTACH_LONG_FILENAME = 0x3707;
	const PR_ATTACH_MIME_TAG = 0x370E;
	const PR_ATTACH_CONTENT_ID = 0x3712;
	const PR_DISPLAY_NAME = 0x3001;
	const PR_BODY_HTML = 0x1013;

	/** MAPI property types */
	const PT_SHORT = 0x0002;
	const PT_STRING8 = 0x001E;
	const PT_UNICODE = 0x001F;
	const PT_OBJECT = 0x000D;
	const PT_BINARY = 0x0102;
	const PT_CLSID = 0x0048;
	const MV_FLAG = 0x1000;

	/** Files kept in one stream */
	const MAX_FILES = 100;

	/** Properties read in one attribute */
	const MAX_PROPERTIES = 2000;

	/** Mails attached inside the stream read down to this level */
	const MAX_DEPTH = 3;

	/** @var string */
	protected $data;

	/** @var int */
	protected $length;

	/** @var string */
	protected $charset = 'windows-1252';

	/** @var string HTML body of the message (raw: bytes in the charset of the stream or of its <meta>) */
	protected $html = '';

	/** @var int Type of the HTML body (PT_BINARY or a string type) */
	protected $htmlType = 0;

	/**
	 * @param string $data TNEF stream
	 */
	protected function __construct($data)
	{
		$this->data = (string) $data;
		$this->length = strlen($this->data);
	}

	/**
	 * Stream that starts with the TNEF signature
	 *
	 * @param string $content Content
	 * @return bool
	 */
	public static function isTnef($content)
	{
		return strlen((string) $content) >= 6 && substr((string) $content, 0, 4) === pack('V', self::SIGNATURE);
	}

	/**
	 * Files packed in a TNEF stream; mails attached inside are flattened (their files added)
	 *
	 * @param string $content TNEF stream
	 * @param int    $depth   Level, 0 for the stream of the mail
	 * @return array<int,array{name:string,content:string,mime:string,cid:string,reversed:int}> Empty if none (or not TNEF)
	 */
	public static function files($content, $depth = 0)
	{
		if (!self::isTnef($content) || $depth > self::MAX_DEPTH) {
			return array();
		}
		$reader = new self($content);

		return $reader->read($depth);
	}

	/**
	 * Files and HTML body of a TNEF stream
	 *
	 * @param string $content TNEF stream
	 * @return array{files:array<int,array{name:string,content:string,mime:string,cid:string,reversed:int}>,html:string} HTML in UTF-8, '' if none
	 */
	public static function parse($content)
	{
		if (!self::isTnef($content)) {
			return array('files' => array(), 'html' => '');
		}
		$reader = new self($content);
		$files = $reader->read(0);

		return array('files' => $files, 'html' => $reader->htmlBody());
	}

	/**
	 * @return string HTML body in UTF-8, '' if none
	 */
	protected function htmlBody()
	{
		if ($this->html === '') {
			return '';
		}
		if ($this->htmlType !== self::PT_BINARY) {
			return $this->text($this->html, $this->htmlType);
		}
		$charset = $this->charset;
		if (preg_match('/<meta[^>]+charset\s*=\s*["\']?([A-Za-z0-9_\-]+)/i', substr($this->html, 0, 4096), $m)) {
			$charset = $m[1];
		}

		return rtrim(InboxMimeParser::toUtf8($this->html, $charset), "\0");
	}

	/**
	 * @param int $depth Level
	 * @return array<int,array{name:string,content:string,mime:string,cid:string,reversed:int}>
	 */
	protected function read($depth)
	{
		$out = array();
		$current = null;
		$flush = function () use (&$current, &$out, $depth) {
			if ($current === null) {
				return;
			}
			if (!empty($current['nested'])) {
				foreach (self::files($current['nested'], $depth + 1) as $f) {
					$out[] = $f;
				}
			} elseif ($current['content'] !== '') {
				$name = $current['long'] !== '' ? $current['long'] : $current['title'];
				$reversed = InboxSafe::hasDirectionOverride($name) ? 1 : 0;
				$out[] = array(
					'name' => InboxMimeParser::fileName($name !== '' ? $name : 'piece-jointe'),
					'content' => $current['content'],
					'mime' => $current['mime'],
					'cid' => $current['cid'],
					'reversed' => $reversed,
				);
			}
			$current = null;
		};

		// Signature (4) and key (2)
		$pos = 6;
		while ($pos + 9 <= $this->length && count($out) < self::MAX_FILES) {
			$level = ord($this->data[$pos]);
			$id = self::u32($this->data, $pos + 1);
			$size = self::u32($this->data, $pos + 5);
			$pos += 9;
			if ($size > $this->length - $pos) {
				break;
			}
			$value = (string) substr($this->data, $pos, $size);
			// Value then its checksum (2 bytes)
			$pos += $size + 2;

			if ($id === self::ATT_OEM_CODEPAGE && $size >= 4) {
				$cp = self::u32($value, 0);
				if ($cp > 0 && $cp !== 65001) {
					$this->charset = $cp === 20127 ? 'us-ascii' : ($cp >= 28591 && $cp <= 28605 ? 'iso-8859-'.($cp - 28590) : 'windows-'.$cp);
				} elseif ($cp === 65001) {
					$this->charset = 'utf-8';
				}
				continue;
			}
			if ($id === self::ATT_MSG_PROPS && $depth === 0) {
				// Properties of the message: only its HTML body is read (never its sender, subject or dates)
				$message = array();
				$this->properties($value, $message, true);
				continue;
			}
			if ($level !== self::LVL_ATTACHMENT) {
				continue;
			}
			if ($id === self::ATT_ATTACH_REND_DATA) {
				// Each attachment starts with its rendering data
				$flush();
				$current = array('title' => '', 'long' => '', 'content' => '', 'mime' => '', 'cid' => '', 'nested' => '');
				continue;
			}
			if ($current === null) {
				continue;
			}
			if ($id === self::ATT_ATTACH_TITLE) {
				$current['title'] = $this->string8($value);
			} elseif ($id === self::ATT_ATTACH_DATA) {
				$current['content'] = $value;
			} elseif ($id === self::ATT_ATTACHMENT) {
				$this->properties($value, $current);
			}
		}
		$flush();

		return $out;
	}

	/**
	 * MAPI properties ([MS-OXTNEF] 2.1.3.4) of an attachment (names, MIME type, Content-ID, attached mail) or of the
	 * message (HTML body)
	 *
	 * @param string              $block   Value of the attribute attAttachment or attMsgProps
	 * @param array<string,mixed> $current Attachment read (changed)
	 * @param bool                $message Properties of the message
	 * @return void
	 */
	protected function properties($block, array &$current, $message = false)
	{
		$len = strlen($block);
		if ($len < 4) {
			return;
		}
		$count = min(self::u32($block, 0), self::MAX_PROPERTIES);
		$pos = 4;
		for ($n = 0; $n < $count; $n++) {
			if ($pos + 4 > $len) {
				return;
			}
			$type = self::u16($block, $pos);
			$prop = self::u16($block, $pos + 2);
			$pos += 4;
			if ($prop >= 0x8000) {
				// Named property: GUID, kind, then an id or a name
				if ($pos + 20 > $len) {
					return;
				}
				$kind = self::u32($block, $pos + 16);
				$pos += 20;
				if ($kind === 0) {
					$pos += 4;
				} else {
					if ($pos + 4 > $len) {
						return;
					}
					$nameLen = self::u32($block, $pos);
					$pos += 4 + self::pad4($nameLen);
				}
				if ($pos > $len) {
					return;
				}
			}
			$values = $this->values($block, $pos, $type);
			if ($values === null) {
				return;
			}
			$first = $values[0] ?? '';
			$base = $type & ~self::MV_FLAG;
			if ($message) {
				if ($prop === self::PR_BODY_HTML && in_array($base, array(self::PT_BINARY, self::PT_STRING8, self::PT_UNICODE), true)
					&& strlen($first) <= InboxMimeParser::MAX_HTML_LENGTH * 2) {
					$this->html = $first;
					$this->htmlType = $base;
				}
				continue;
			}
			if ($prop === self::PR_ATTACH_LONG_FILENAME || $prop === self::PR_ATTACH_FILENAME || $prop === self::PR_DISPLAY_NAME) {
				$name = $this->text($first, $base);
				if ($name !== '' && ($prop === self::PR_ATTACH_LONG_FILENAME || $current['long'] === '')) {
					$current['long'] = $name;
				}
			} elseif ($prop === self::PR_ATTACH_MIME_TAG) {
				$current['mime'] = strtolower(trim($this->text($first, $base)));
			} elseif ($prop === self::PR_ATTACH_CONTENT_ID) {
				$current['cid'] = trim($this->text($first, $base), " <>\t");
			} elseif ($prop === self::PR_ATTACH_DATA && $base === self::PT_OBJECT && strlen($first) > 16) {
				// Mail attached inside: interface id (16 bytes) then a TNEF stream of its own
				$inner = (string) substr($first, 16);
				if (self::isTnef($inner)) {
					$current['nested'] = $inner;
				}
			} elseif ($prop === self::PR_ATTACH_DATA && $base === self::PT_BINARY && $current['content'] === '') {
				$current['content'] = $first;
			}
		}
	}

	/**
	 * Values of one property, $pos moved after them
	 *
	 * @param string $block Block of properties
	 * @param int    $pos   Position of the value (changed)
	 * @param int    $type  Property type
	 * @return string[]|null Raw values, null if the block is broken
	 */
	protected function values($block, &$pos, $type)
	{
		$len = strlen($block);
		$base = $type & ~self::MV_FLAG;
		$variable = in_array($base, array(self::PT_STRING8, self::PT_UNICODE, self::PT_BINARY, self::PT_OBJECT), true);
		$count = 1;
		if ($variable || ($type & self::MV_FLAG)) {
			if ($pos + 4 > $len) {
				return null;
			}
			$count = self::u32($block, $pos);
			$pos += 4;
			if ($count > 10000) {
				return null;
			}
		}
		$out = array();
		for ($i = 0; $i < $count; $i++) {
			if ($variable) {
				if ($pos + 4 > $len) {
					return null;
				}
				$size = self::u32($block, $pos);
				$pos += 4;
				if ($size > $len - $pos) {
					return null;
				}
				$out[] = (string) substr($block, $pos, $size);
				$pos += self::pad4($size);
				continue;
			}
			$size = self::fixedSize($base);
			if ($size === 0 || $pos + $size > $len) {
				return null;
			}
			$out[] = (string) substr($block, $pos, $size);
			$pos += $size;
		}

		return $out;
	}

	/**
	 * Size of a fixed value in a TNEF block (short and boolean padded to 4 bytes)
	 *
	 * @param int $type Property type without the multi-value flag
	 * @return int 0 if unknown
	 */
	protected static function fixedSize($type)
	{
		switch ($type) {
			case 0x0001: // PT_NULL
			case self::PT_SHORT:
			case 0x0003: // PT_LONG
			case 0x0004: // PT_FLOAT
			case 0x000A: // PT_ERROR
			case 0x000B: // PT_BOOLEAN
				return 4;
			case 0x0005: // PT_DOUBLE
			case 0x0006: // PT_CURRENCY
			case 0x0007: // PT_APPTIME
			case 0x0014: // PT_I8
			case 0x0040: // PT_SYSTIME
				return 8;
			case self::PT_CLSID:
				return 16;
		}

		return 0;
	}

	/**
	 * @param string $value Raw value
	 * @param int    $type  PT_UNICODE (UTF-16LE) or PT_STRING8 (code page of the stream)
	 * @return string UTF-8
	 */
	protected function text($value, $type)
	{
		if ($type === self::PT_UNICODE) {
			return rtrim(InboxMimeParser::toUtf8($value, 'UTF-16LE'), "\0");
		}
		if ($type === self::PT_STRING8) {
			return $this->string8($value);
		}

		return '';
	}

	/**
	 * @param string $value String ended by a null, in the code page of the stream
	 * @return string UTF-8
	 */
	protected function string8($value)
	{
		$end = strpos($value, "\0");

		return InboxMimeParser::toUtf8($end === false ? $value : substr($value, 0, $end), $this->charset);
	}

	/**
	 * @param int $n Length
	 * @return int Length padded to a multiple of 4
	 */
	protected static function pad4($n)
	{
		return ($n + 3) & ~3;
	}

	/**
	 * @param string $s   Data
	 * @param int    $pos Position
	 * @return int
	 */
	protected static function u32($s, $pos)
	{
		$v = unpack('V', substr($s, $pos, 4));

		return (int) ($v[1] ?? 0);
	}

	/**
	 * @param string $s   Data
	 * @param int    $pos Position
	 * @return int
	 */
	protected static function u16($s, $pos)
	{
		$v = unpack('v', substr($s, $pos, 2));

		return (int) ($v[1] ?? 0);
	}
}
