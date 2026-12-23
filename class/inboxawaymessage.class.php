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
 * \file    inbox/class/inboxawaymessage.class.php
 * \ingroup inbox
 * \brief   Message of an out of office with its layout, its variables and the signature of the mailbox (1.190.0)
 */

require_once __DIR__.'/inboxaccount.class.php';
require_once __DIR__.'/inboxidentity.class.php';
require_once __DIR__.'/inboxtemplates.class.php';
require_once __DIR__.'/inboxmailbuilder.class.php';

/**
 * The mail server answers alone and knows nothing of Dolibarr: the variables are replaced when the script of the
 * mailbox is written, so none can depend on the sender nor on a user (the scheduled job writes too).
 *
 * The same message always gives the same bytes (no date, no random boundary): the fingerprint of what is written is
 * made of them, a mail that changes at each pass would be written again without end.
 */
class InboxAwayMessage
{
	/** Variable « signature of the mailbox »: the one of its default identity */
	const SIGNATURE = 'INBOX_SIGNATURE';
	/** Characters of a message, its HTML included */
	const MAX_HTML = 100000;
	/** Bytes of the mail made of it: the servers accept a script of 1 MB by default */
	const MAX_MIME = 500000;

	/** @var DoliDB */
	protected $db;

	/** @var array<int,array<string,string>> Values without identity, per entity */
	protected static $base = array();

	/**
	 * @param DoliDB $db Database handler
	 */
	public function __construct(DoliDB $db)
	{
		$this->db = $db;
	}

	/**
	 * Values of the company and of the other modules, the same whoever asks: read without user, in the language of
	 * the company
	 *
	 * @return array<string,string> KEY => value
	 */
	protected static function base()
	{
		global $conf, $db, $langs, $user;

		$entity = (int) $conf->entity;
		if (!isset(self::$base[$entity])) {
			$keep = array($user, $langs);
			$code = getDolGlobalString('MAIN_LANG_DEFAULT', 'en_US');
			try {
				$user = new User($db);
				$langs = new Translate('', $conf);
				$langs->setDefaultLang($code === 'auto' ? 'en_US' : $code);
				$langs->loadLangs(array('main', 'companies', 'inbox@inbox'));
				$base = InboxTemplates::signatureBase();
			} finally {
				list($user, $langs) = $keep;
			}
			foreach ($base as $k => $v) {
				// Of a user, secret, or without value here (Dolibarr gives the key itself when there is no piece)
				if (self::isUserKey($k) || InboxTemplates::secretKey($k) || $v === '__'.$k.'__') {
					unset($base[$k]);
				}
			}
			self::$base[$entity] = $base;
		}

		return self::$base[$entity];
	}

	/**
	 * @param string $key Key without its __
	 * @return bool A variable of the user who sends: nobody sends an automatic answer
	 */
	public static function isUserKey($key)
	{
		return (bool) preg_match('/^(USER|SENDEREMAIL)(_|$)|^USERSIGNATURE$/', (string) $key);
	}

	/**
	 * Variables a message can hold. Not the dates (__DAY__...): they would be those of the writing of the script
	 *
	 * @return string[]
	 */
	public static function keys()
	{
		$keys = array_filter(array_keys(self::base()), function ($k) {
			return !preg_match('/^(DAY|MONTH|YEAR|NOW|PREVIOUS|NEXT|TIMEZONE)(_|$)/', $k);
		});
		$keys = array_values(array_unique(array_merge(array(self::SIGNATURE), InboxTemplates::IDENTITY_KEYS, $keys)));
		sort($keys);

		return $keys;
	}

	/**
	 * @param string $html Message
	 * @return string[] Variables that cannot be replaced (of a user, of a customer, mistyped)
	 */
	public static function refused($html)
	{
		return array_values(array_diff(self::held($html), self::keys()));
	}

	/**
	 * @param string $html HTML
	 * @return string[] Keys of its variables
	 */
	protected static function held($html)
	{
		preg_match_all('/__([A-Z0-9]+(?:_[A-Z0-9]+)*)__/', (string) $html, $m);

		return array_values(array_unique($m[1]));
	}

	/**
	 * @param string $html Message typed
	 * @return string Cleaned, cut nowhere: '' when it is too long
	 */
	public static function clean($html)
	{
		$html = (string) $html;

		return mb_strlen($html, 'UTF-8') > self::MAX_HTML ? '' : trim(InboxMailBuilder::cleanHtml($html));
	}

	/**
	 * @param string $html Message
	 * @return bool Nothing written, the signature alone is not a message
	 */
	public static function isEmpty($html)
	{
		$text = html_entity_decode(strip_tags(str_replace('__'.self::SIGNATURE.'__', '', (string) $html)), ENT_QUOTES | ENT_HTML5, 'UTF-8');

		return trim((string) preg_replace('/[\s\x{00A0}\x{200B}]+/u', ' ', $text)) === '';
	}

	/**
	 * Languages of a message one under the other, each under its name; the signature once, after the last one
	 *
	 * @param list<array{name:string,text:string}> $texts Texts, the empty ones left out
	 * @return string
	 */
	public static function join(array $texts)
	{
		$texts = array_values(array_filter($texts, function ($x) {
			return !self::isEmpty($x['text']);
		}));
		if (count($texts) < 2) {
			return $texts ? $texts[0]['text'] : '';
		}
		$key = '__'.self::SIGNATURE.'__';
		$signed = false;
		$parts = array();
		foreach ($texts as $x) {
			$signed = $signed || strpos($x['text'], $key) !== false;
			$text = preg_replace('#<p\b[^>]*>\s*'.$key.'\s*(?:<br\s*/?>)?\s*</p>#i', '', $x['text']);
			$parts[] = ($x['name'] !== '' ? '<p><strong>'.dol_escape_htmltag($x['name']).'</strong></p>' : '').str_replace($key, '', $text);
		}

		return implode('<hr>', $parts).($signed ? '<p>'.$key.'</p>' : '');
	}

	/**
	 * Default identity of a mailbox, its own address when it has none
	 *
	 * @param InboxAccount $account Mailbox
	 * @return array<string,string>
	 */
	protected function identityOf(InboxAccount $account)
	{
		$list = (new InboxIdentity($this->db))->listForAccount((int) $account->id, true);
		$i = $list ? $list[0] : null;

		return array('name' => (string) ($i ? $i->name : $account->label), 'email' => (string) ($i ? $i->email : $account->email), 'reply_to' => (string) ($i ? $i->reply_to : ''),
			'signature' => (string) ($i ? $i->signature : ''), 'mailbox' => (string) $account->email, 'mailbox_label' => (string) $account->label);
	}

	/**
	 * The message as this mailbox sends it
	 *
	 * @param InboxAccount $account Mailbox
	 * @param string       $html    Message
	 * @return array{html:string,signature:bool,lost:string[]} signature: the mailbox has one; lost: variables of its signature without value here, left out
	 */
	public function render(InboxAccount $account, $html)
	{
		$identity = $this->identityOf($account);
		$values = array_merge(self::base(), InboxTemplates::identityValues($identity));
		$lost = array();
		$sig = '';
		if (strpos((string) $html, '__'.self::SIGNATURE.'__') !== false && trim($identity['signature']) !== '') {
			// Two passes: a value may hold variables (the signature of a module of templates)
			$sig = InboxTemplates::fillHtml(InboxTemplates::fillHtml($identity['signature'], $values), $values);
			$lost = self::held($sig);
			$sig = InboxMailBuilder::cleanHtml(self::strip($sig));
		}
		$out = InboxTemplates::fillHtml(InboxTemplates::fillHtml((string) $html, $values), $values);
		$block = $sig !== '' ? '<div class="inbox-signature">'.$sig.'</div>' : '';
		$put = function () use ($block) {
			return $block;
		};
		$key = '__'.self::SIGNATURE.'__';
		// Alone in its paragraph: the paragraph goes, a table is not allowed in it
		$out = preg_replace_callback('#<p\b[^>]*>\s*'.$key.'\s*(?:<br\s*/?>)?\s*</p>#i', $put, $out);
		$out = preg_replace_callback('#'.$key.'#', $put, $out);

		return array('html' => InboxMailBuilder::cleanHtml(self::strip($out)), 'signature' => trim($identity['signature']) !== '', 'lost' => $lost);
	}

	/**
	 * No variable goes to a customer as it is
	 *
	 * @param string $html HTML
	 * @return string
	 */
	protected static function strip($html)
	{
		return (string) preg_replace('/__[A-Z0-9]+(?:_[A-Z0-9]+)*__/', '', (string) $html);
	}

	/**
	 * Mail for « vacation :mime »: the text and the HTML, the pictures given as data inside. In base64: nothing to
	 * escape in the script, and no ${...} for the variables of Sieve
	 *
	 * @param string $html render()
	 * @return string Headers of the content, then the content
	 */
	public static function mime($html)
	{
		$mark = substr(sha1((string) $html), 0, 24);
		$part = function ($type, $content, $more = '') {
			return 'Content-Type: '.$type."\r\nContent-Transfer-Encoding: base64\r\n".$more."\r\n".rtrim(chunk_split(base64_encode($content), 76, "\r\n"))."\r\n";
		};
		$images = array();
		$html = preg_replace_callback('#src="data:image/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=\s]+)"#i', function ($m) use (&$images, $part) {
			$content = base64_decode((string) preg_replace('/\s+/', '', $m[2]), true);
			if ($content === false || $content === '') {
				return 'src=""';
			}
			$cid = substr(sha1($content), 0, 24).'@inbox';
			$images[$cid] = $part('image/'.strtolower($m[1]), $content, 'Content-ID: <'.$cid.">\r\nContent-Disposition: inline\r\n");
			return 'src="cid:'.$cid.'"';
		}, (string) $html);
		$body = $part('text/html; charset=utf-8', '<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head>'
			.'<body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.45">'.$html.'</body></html>');
		if ($images) {
			$rel = '=_inbox_rel_'.$mark;
			$body = 'Content-Type: multipart/related; boundary="'.$rel."\"\r\n\r\n--".$rel."\r\n".$body.'--'.$rel."\r\n".implode('--'.$rel."\r\n", $images).'--'.$rel."--\r\n";
		}
		$alt = '=_inbox_alt_'.$mark;

		return 'Content-Type: multipart/alternative; boundary="'.$alt."\"\r\n\r\n--".$alt."\r\n".$part('text/plain; charset=utf-8', InboxMailBuilder::toText($html))
			.'--'.$alt."\r\n".$body.'--'.$alt."--\r\n";
	}

	/**
	 * What the editor shows: the message as a mailbox would send it, the variables with their values
	 *
	 * @param InboxAccount $account Mailbox
	 * @param string       $html    Message (join() when in several languages)
	 * @return array{html:string,signature:bool,lost:string[],unknown:string[],keys:string[],values:array<string,string>,toobig:bool}
	 */
	public function preview(InboxAccount $account, $html)
	{
		$html = self::clean($html);
		$r = $this->render($account, $html);
		$identity = $this->identityOf($account);
		$values = array_merge(self::base(), InboxTemplates::identityValues($identity));
		$keys = self::keys();
		$shown = array();
		foreach ($keys as $k) {
			$v = $k === self::SIGNATURE ? $this->render($account, '__'.self::SIGNATURE.'__')['html'] : (string) ($values[$k] ?? '');
			$shown[$k] = dol_trunc(trim((string) preg_replace('/\s+/u', ' ', dol_string_nohtmltag($v, 1))), 80, 'right', 'UTF-8', 1);
		}

		return $r + array('unknown' => self::refused($html), 'keys' => $keys, 'values' => $shown, 'toobig' => strlen(self::mime($r['html'])) > self::MAX_MIME);
	}
}
