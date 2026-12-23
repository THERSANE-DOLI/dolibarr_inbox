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
 * \file    inbox/ajax/commonaway.php
 * \ingroup inbox
 * \brief   Common out of office (1.187.0): the list and the form for the right « manage the common out of office »;
 *          « leave » and « back » for the managers of a mailbox. The browser asks « apply » mailbox by mailbox, so that
 *          a slow server never holds the others; « unlocked » from the page of a user who unlocked protected mailboxes
 */

require __DIR__.'/inbox_ajax.inc.php';
dol_include_once('/inbox/class/inboxcommonaway.class.php');

$action = (string) inboxAjaxParam('action', 'aZ09');
inboxAjaxStart(!in_array($action, array('list', 'get'), true));
$common = new InboxCommonAway($db);

/** Lines per page of the list */
const INBOX_COMMONAWAY_PAGE = 25;

/**
 * Error of the helper said to the user
 *
 * @param InboxCommonAway $common Helper
 * @param int             $code   Its return
 * @return never
 */
function inboxCommonAwayFail(InboxCommonAway $common, $code)
{
	global $langs;

	if ($code === -2) {
		// Never the SQL error to the browser
		dol_syslog('inbox commonaway '.$common->error, LOG_ERR);
		inboxAjaxError($langs->transnoentities('InboxErrorServer', 500), 500);
	}
	inboxAjaxError($common->error, $code === -4 ? 404 : 422);
}

/**
 * One common out of office with its mailboxes
 *
 * @param InboxCommonAway $common Helper
 * @param int             $id     0 = the mailboxes only (new one)
 * @return array<string,mixed>
 */
function inboxCommonAwayFull(InboxCommonAway $common, $id)
{
	global $langs, $user;

	$away = $id > 0 ? $common->fetch($id) : null;
	if ($id > 0 && !$away) {
		inboxAjaxError($langs->transnoentities('InboxCommonAwayNotFound'), 404);
	}

	return array('away' => $away, 'accounts' => $common->accounts($away, $user), 'today' => InboxCommonAway::today(),
		'languages' => InboxCommonAway::LANGUAGES, 'lang' => InboxCommonAway::defaultLang(), 'max_texts' => InboxCommonAway::MAX_TEXTS);
}

/**
 * The session let go before talking to a mail server: PHP runs the calls of a session one after the other, a slow
 * server would hold every page of the user. What it holds (an unlocked mailbox) is still read after that
 *
 * @return void
 */
function inboxCommonAwayFreeSession()
{
	if (session_status() === PHP_SESSION_ACTIVE) {
		session_write_close();
	}
}

if ($action === 'leave' || $action === 'back') {
	// The managers of the mailbox, without the right on the common out of office
	$accountId = (int) inboxAjaxParam('account', 'int');
	$account = new InboxAccount($db);
	if (!(new InboxAccess($db))->check($user, $accountId, InboxAccess::LEVEL_MANAGE) || $account->fetch($accountId) <= 0) {
		inboxAjaxNotFound();
	}
	$result = $common->setOut($user, $account, (int) inboxAjaxParam('id', 'int'), $action === 'leave');
	if ($result < 0) {
		inboxCommonAwayFail($common, $result);
	}
	$common->apply($account, $user);
	inboxAjaxReply(array('common' => $common->forAccount($accountId)));
}

if ($action === 'unlocked') {
	// The page of a user who unlocked protected mailboxes: those he manages are written now, their password is nowhere
	// else (1.188.0). No right on the common out of office needed: it was decided by those who have it
	inboxCommonAwayFreeSession();
	inboxAjaxReply(array('written' => $common->applyAll(microtime(true) + 25, $user)));
}

if (!InboxCommonAway::isManager($user)) {
	inboxAjaxError($langs->transnoentities('InboxErrorForbidden'), 403);
}
$id = (int) inboxAjaxParam('id', 'int');

switch ($action) {
	case 'list':
		$total = $common->count();
		$page = max(0, min((int) inboxAjaxParam('page', 'int'), (int) max(0, ceil($total / INBOX_COMMONAWAY_PAGE) - 1)));
		inboxAjaxReply(array('items' => $common->fetchAll(INBOX_COMMONAWAY_PAGE, $page * INBOX_COMMONAWAY_PAGE), 'total' => $total, 'page' => $page, 'per_page' => INBOX_COMMONAWAY_PAGE));
		// no break

	case 'get':
		inboxAjaxReply(inboxCommonAwayFull($common, $id));
		// no break

	case 'save':
	case 'turnon':
		$texts = inboxAjaxParam('texts', 'none');
		$texts = is_array($texts) ? $texts : json_decode((string) $texts, true);
		$accounts = inboxAjaxParam('accounts', 'none');
		$accounts = is_array($accounts) ? $accounts : json_decode((string) $accounts, true);
		$result = $common->save($user, $id, array('label' => inboxAjaxParam('label'), 'from' => inboxAjaxParam('from'), 'to' => inboxAjaxParam('to'), 'days' => (int) inboxAjaxParam('days', 'int'),
			// As typed: a plain text, or the HTML of the editor cleaned by the class (allow list)
			'subject' => (string) inboxAjaxParam('subject', 'none'), 'text' => (string) inboxAjaxParam('text', 'none'), 'lang' => (string) inboxAjaxParam('lang', 'aZ09'),
			'html' => (int) inboxAjaxParam('html', 'int'), 'texts' => is_array($texts) ? $texts : array(), 'accounts' => is_array($accounts) ? $accounts : array()), $action === 'turnon');
		if ($result < 0) {
			inboxCommonAwayFail($common, $result);
		}
		inboxAjaxReply(inboxCommonAwayFull($common, $result));
		// no break

	case 'preview':
		// Nothing saved. The signature of a mailbox the user does not read is shown (decided 2026-12-23): anyone it writes
		// to has it
		$texts = inboxAjaxParam('texts', 'none');
		$texts = is_array($texts) ? $texts : json_decode((string) $texts, true);
		$accounts = inboxAjaxParam('accounts', 'none');
		$accounts = is_array($accounts) ? $accounts : json_decode((string) $accounts, true);
		$result = $common->preview((int) inboxAjaxParam('account', 'int'), array('text' => (string) inboxAjaxParam('text', 'none'), 'lang' => (string) inboxAjaxParam('lang', 'aZ09'),
			'texts' => is_array($texts) ? $texts : array()), array_map('intval', is_array($accounts) ? $accounts : array()));
		if ($result === null) {
			inboxAjaxNotFound();
		}
		inboxAjaxReply($result);
		// no break

	case 'turnoff':
		$result = $common->turnOff($user, $id);
		if ($result < 0) {
			inboxCommonAwayFail($common, $result);
		}
		inboxAjaxReply(inboxCommonAwayFull($common, $id));
		// no break

	case 'apply':
		// One mailbox of this common out of office
		$account = new InboxAccount($db);
		$accountId = (int) inboxAjaxParam('account', 'int');
		$link = $common->fetch($id) ? $db->getRow("SELECT rowid FROM ".$db->prefix()."inbox_common_away_account WHERE fk_common_away = ".$id." AND fk_account = ".$accountId) : null;
		if (!is_object($link) || $account->fetch($accountId) <= 0 || (int) $account->entity !== (int) $conf->entity || (int) $account->status !== InboxAccount::STATUS_ACTIVE) {
			inboxAjaxNotFound();
		}
		inboxCommonAwayFreeSession();
		$common->apply($account, $user);
		foreach ($common->accounts($common->fetch($id), $user) as $a) {
			if ($a['id'] === $accountId) {
				inboxAjaxReply(array('account' => $a));
			}
		}
		inboxAjaxNotFound();
		// no break

	case 'delete':
		$result = $common->delete($id);
		if ($result < 0) {
			inboxCommonAwayFail($common, $result);
		}
		inboxAjaxReply(array('ok' => 1));
		// no break

	default:
		inboxAjaxError('Unknown action', 400);
}
