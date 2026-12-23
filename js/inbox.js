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
 * inbox application: tool Dolibarr.tools.inbox of the JavaScript context of Dolibarr (principle P30).
 * - values from the context (Dolibarr.getContextVar), translations by Dolibarr.tools.langs, no PHP here, no jQuery;
 * - common ajax call: CSRF token, readable errors, session expired = reconnection dialog then the call again;
 * - toasts with "Undo", dialogs (<dialog>, Cancel on the left, main action on the right), menus;
 * - router: the address follows the screen (#/mail, #/settings/...), each space keeps its state (interface §2 ter);
 * - coordination of the tabs (BroadcastChannel): a change made in a tab is shown in the others;
 * - hooks of inbox for the other modules: Dolibarr.executeHook('inbox:<object>:<action>', data).
 */
(function () {
	'use strict';

	const ctx = (key, fallback) => Dolibarr.getContextVar(key, fallback);
	/** Context value holding JSON text (the context only takes strings, numbers, booleans) */
	const ctxJson = (key, fallback) => {
		try {
			return JSON.parse(ctx(key, '')) || fallback;
		} catch (e) {
			return fallback;
		}
	};
	/** Locale of the language of Dolibarr (fr-FR, en-US...): dates and numbers, never the language of the browser */
	const locale = () => (ctx('MAIN_LANG_DEFAULT', 'en_US') || 'en_US').replace('_', '-');
	/** Size of a file in the units of the language (o/Ko/Mo/Go in French, B/KB/MB/GB in English...) */
	const size = bytes => {
		const units = t('InboxSizeUnits');
		const u = (units && units !== 'InboxSizeUnits' ? units : 'B|KB|MB|GB|TB').split('|');
		let n = +bytes || 0, i = 0;
		while (n >= 1024 && i < u.length - 1) {
			n /= 1024;
			i++;
		}
		return (i < 2 ? Math.max(i ? 1 : 0, Math.round(n)).toLocaleString(locale()) : n.toLocaleString(locale(), { maximumFractionDigits: 1 })) + '\u00a0' + u[i];
	};
	/** Rights of the user, from the flat keys of the context */
	const rights = () => ({ webmail: !!ctx('INBOX_RIGHT_WEBMAIL', false), account_admin: !!ctx('INBOX_RIGHT_ACCOUNT_ADMIN', false), dolibarr_admin: !!ctx('INBOX_RIGHT_DOLIBARR_ADMIN', false), trusted_domain: !!ctx('INBOX_RIGHT_TRUSTED_DOMAIN', false), blocked_sender: !!ctx('INBOX_RIGHT_BLOCKED_SENDER', false), common_away: !!ctx('INBOX_RIGHT_COMMON_AWAY', false) });
	const $ = (sel, root) => (root || document).querySelector(sel);
	const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

	/** Escape a text for HTML */
	function esc(text) {
		return String(text === null || text === undefined ? '' : text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
	}

	/**
	 * HTML made by html`` or marked by raw(): put as it is in another html``; its string is the HTML (innerHTML,
	 * concatenation and insertAdjacentHTML take it as a string)
	 */
	class SafeHtml {
		constructor(text) {
			this.text = text;
		}
		toString() {
			return this.text;
		}
	}

	/**
	 * HTML already safe, put as it is in html`` (output of th(), ic(), of a function that builds escaped HTML). Never a
	 * value that comes from a mail, a user or the server without escaping
	 * @param {string} text HTML
	 * @returns {SafeHtml}
	 */
	function raw(text) {
		return new SafeHtml(text === null || text === undefined ? '' : String(text));
	}

	/** One value of html``: escaped, unless it is SafeHtml; a list joined; null, undefined, true and false give nothing */
	function htmlPart(value) {
		if (value instanceof SafeHtml) {
			return value.text;
		}
		if (Array.isArray(value)) {
			return value.map(htmlPart).join('');
		}
		if (value === null || value === undefined || typeof value === 'boolean') {
			return '';
		}
		return esc(value);
	}

	/**
	 * Tagged template that escapes every value: I.html`<b>${name}</b>${I.raw(ic('mail'))}`. Forgetting esc() is no
	 * longer possible; HTML is let through only with raw() or another html``. ${cond && I.html`...`} shows nothing
	 * when cond is false
	 * @param {TemplateStringsArray} strings Parts of the template
	 * @param {...*} values Values
	 * @returns {SafeHtml}
	 */
	function html(strings, ...values) {
		let out = strings[0];
		values.forEach((v, i) => {
			out += htmlPart(v) + strings[i + 1];
		});
		return new SafeHtml(out);
	}

	/**
	 * Error of a call without an answer of inbox: a 504 is the hosting in front of PHP that cut a request too long
	 * (1.173.0), told apart so that an administrator looks at the right place
	 */
	function serverError(status) {
		return status === 504 ? t('InboxErrorTimeout') : t('InboxErrorServer', status);
	}

	/** Translation (keys of langs/xx_XX/inbox.lang); escaped by default for HTML */
	function t(key, ...args) {
		const langs = Dolibarr.tools && Dolibarr.tools.langs;
		const text = langs ? langs.transNoEntities(key, ...args) : key;
		return text;
	}
	function th(key, ...args) {
		return esc(t(key, ...args));
	}

	/** Icon of the sprite by its usage name (never the Tabler name, principle P21) */
	function ic(usage, cls) {
		return '<svg class="ibx-icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="' + esc(ctx('INBOX_ICONS_URL', '')) + '#ibx-i-' + esc(usage) + '"/></svg>';
	}

	// ---------- Ajax ----------
	let token = ctx('INBOX_TOKEN', '');
	/**
	 * Number of this tab (1.121.0), sent with every call (header X-Inbox-Origin) and written with the changes it makes:
	 * the quicker refresh does not apply again in this tab what it has just shown
	 */
	const origin = (() => {
		try {
			return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
		} catch (e) {
			return Math.random().toString(36).slice(2, 18);
		}
	})();
	let reconnecting = null;
	/**
	 * Entity of Dolibarr this page was loaded in (multicompany), sent with every call (header X-Inbox-Entity). The
	 * entity is the one of the session: changed in another tab of Dolibarr, the server answers 409 entity_changed and
	 * the page asks to be loaded again (entityChanged), nothing is read nor written meanwhile.
	 */
	const entity = String(ctx('INBOX_ENTITY', ''));
	let entityLost = false;
	/** Headers of every call of inbox */
	const headers = () => ({ 'Accept': 'application/json', 'X-Inbox-Origin': origin, 'X-Inbox-Entity': entity });

	/**
	 * Call an endpoint of inbox
	 * @param {string} endpoint  File of ajax/ without .php (account, access...)
	 * @param {string} action    Action
	 * @param {object} data      Values (GET: query, POST: JSON body with the token)
	 * @param {object} opts      {method: 'GET'|'POST'}
	 * @returns {Promise<object>} Answer; rejects with an Error having .status, .fields
	 */
	async function api(endpoint, action, data, opts) {
		if (entityLost) {
			// The page waits to be loaded again: no call, no error shown
			return new Promise(() => {});
		}
		const method = (opts && opts.method) || (data && data.__post ? 'POST' : 'GET');
		const payload = Object.assign({}, data || {});
		delete payload.__post;
		let url = ctx('INBOX_AJAX_URL', '') + endpoint + '.php';
		const init = { method, credentials: 'same-origin', headers: headers() };
		if (method === 'GET') {
			const qs = new URLSearchParams(Object.assign({ action }, payload));
			url += '?' + qs.toString();
		} else {
			init.headers['Content-Type'] = 'application/json';
			init.body = JSON.stringify(Object.assign({ action, token }, payload));
		}
		let resp;
		try {
			resp = await fetch(url, init);
		} catch (e) {
			const err = new Error(t('InboxErrorOffline'));
			err.status = 0;
			throw err;
		}
		checkVersion(resp.headers.get('X-Inbox-Version'));
		let json = null;
		try {
			json = await resp.json();
		} catch (e) {
			json = null;
		}
		if (resp.status === 409 && json && json.error === 'entity_changed') {
			return entityChanged(json);
		}
		if (resp.status === 401 || (resp.status === 403 && json && json.error === 'bad_token')) {
			// Session expired (or token renewed by a reconnection elsewhere): reconnect, then the same call again
			await reconnect(resp.status === 401);
			return api(endpoint, action, data, opts);
		}
		if (!resp.ok || !json || json.error) {
			const err = new Error((json && json.error) || serverError(resp.status));
			err.status = resp.status;
			err.fields = (json && json.fields) || {};
			// Key of the error and the data that go with it (a confirmation asked, a count)
			err.code = (json && json.code) || '';
			err.data = json || {};
			throw err;
		}
		return json;
	}
	function post(endpoint, action, data) {
		return api(endpoint, action, Object.assign({ __post: 1 }, data || {}));
	}

	/**
	 * The entity of the session changed (another tab of Dolibarr): the mailboxes shown are no longer the ones of the
	 * session. Every call stops (the pending ones never end, nothing is shown twice), the quick refresh stops, a dialog
	 * that cannot be closed offers to load inbox again in the new entity.
	 * @param {object} json {entity, label}
	 * @returns {Promise<never>}
	 */
	function entityChanged(json) {
		if (!entityLost) {
			entityLost = true;
			Dolibarr.executeHook('inbox:entity:changed', { entity: json.entity || 0 });
			const name = String(json.label || '');
			dialog({
				title: t('InboxEntityChanged'),
				body: html`<p>${name ? t('InboxEntityChangedTo', name) : t('InboxEntityChangedText')}</p><p>${t('InboxEntityChangedBack')}</p>`,
				actions: [{ label: t('InboxReload'), primary: true, run: () => {
					window.location.reload();
					return false;
				} }],
				noCancel: true,
			});
		}
		return new Promise(() => {});
	}

	/**
	 * Inbox updated on the server while this page is open (1.58.0): a bar offers to reload, once. Never reloaded by
	 * itself: a mail being written stays (the writing asks before leaving when it is not saved)
	 * @param {string|null} server Version sent by the server (X-Inbox-Version)
	 */
	let updateShown = false;
	function checkVersion(server) {
		const loaded = String(ctx('INBOX_VERSION', ''));
		if (updateShown || !server || !loaded || server === loaded) {
			return;
		}
		updateShown = true;
		const bar = document.createElement('div');
		bar.className = 'ibx-updatebar';
		bar.setAttribute('role', 'status');
		bar.innerHTML = ic('info') + '<span>' + esc(t('InboxUpdated', server)) + '</span>'
			+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--primary ibx-js-updatereload">' + esc(t('InboxReload')) + '</button>'
			+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--icon ibx-js-updateclose" aria-label="' + esc(t('InboxLater')) + '" title="' + esc(t('InboxLater')) + '">' + ic('close') + '</button>';
		$('.ibx-js-updatereload', bar).addEventListener('click', () => window.location.reload());
		$('.ibx-js-updateclose', bar).addEventListener('click', () => bar.remove());
		document.body.appendChild(bar);
	}

	/**
	 * Inbox updated but not activated again (1.85.0): the administrators are told; the page of the modules of
	 * Dolibarr is given to the administrators of Dolibarr only (the others ask one). Never done from here. Closed for
	 * the session of the browser.
	 */
	function updatePendingBar() {
		const pending = String(ctx('INBOX_UPDATE_PENDING', '')).split(' ');
		if (pending.length !== 2) {
			return;
		}
		try {
			if (sessionStorage.getItem(scope('inbox-update-pending')) === pending[1]) {
				return;
			}
		} catch (e) {
			// private window: shown again, harmless
		}
		const url = String(ctx('INBOX_MODULES_URL', ''));
		const bar = document.createElement('div');
		bar.className = 'ibx-updatebar ibx-updatebar--warning';
		bar.setAttribute('role', 'alert');
		bar.innerHTML = ic('warning') + '<span>' + esc(t('InboxUpdatePending', pending[0], pending[1])) + ' ' + esc(t(url ? 'InboxUpdatePendingAdmin' : 'InboxUpdatePendingAsk')) + '</span>'
			+ (url ? '<a class="ibx-btn ibx-btn--sm ibx-btn--primary" href="' + esc(url) + '">' + esc(t('InboxUpdatePendingGo')) + '</a>' : '')
			+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--icon ibx-js-updateclose" aria-label="' + esc(t('InboxLater')) + '" title="' + esc(t('InboxLater')) + '">' + ic('close') + '</button>';
		$('.ibx-js-updateclose', bar).addEventListener('click', () => {
			try {
				sessionStorage.setItem(scope('inbox-update-pending'), pending[1]);
			} catch (e) {
				// not kept
			}
			bar.parentNode.removeChild(bar);
		});
		document.body.appendChild(bar);
	}

	/**
	 * Send a file (multipart POST, the token added): attachments of a writing
	 * @param {string} endpoint File of ajax/ without .php
	 * @param {string} action   Action
	 * @param {object} fields   Values
	 * @param {File}   file     File (field « file »)
	 * @returns {Promise<object>}
	 */
	async function upload(endpoint, action, fields, file) {
		if (entityLost) {
			return new Promise(() => {});
		}
		const form = new FormData();
		form.append('action', action);
		form.append('token', token);
		Object.keys(fields || {}).forEach(k => form.append(k, fields[k]));
		form.append('file', file, file.name);
		let resp;
		try {
			resp = await fetch(ctx('INBOX_AJAX_URL', '') + endpoint + '.php', { method: 'POST', credentials: 'same-origin', headers: headers(), body: form });
		} catch (e) {
			const err = new Error(t('InboxErrorOffline'));
			err.status = 0;
			throw err;
		}
		checkVersion(resp.headers.get('X-Inbox-Version'));
		let json = null;
		try {
			json = await resp.json();
		} catch (e) {
			json = null;
		}
		if (resp.status === 409 && json && json.error === 'entity_changed') {
			return entityChanged(json);
		}
		if (resp.status === 401 || (resp.status === 403 && json && json.error === 'bad_token')) {
			await reconnect(resp.status === 401);
			return upload(endpoint, action, fields, file);
		}
		if (!resp.ok || !json || json.error) {
			const err = new Error((json && json.error) || serverError(resp.status));
			err.status = resp.status;
			err.code = (json && json.code) || '';
			err.data = json || {};
			throw err;
		}
		return json;
	}

	/**
	 * Reconnection after the session expired: dialog, the login page of Dolibarr in a window, then a new token.
	 * One dialog for all the calls waiting; the other tabs are told.
	 */
	function reconnect(expired) {
		if (reconnecting) {
			return reconnecting;
		}
		reconnecting = (async () => {
			if (expired) {
				channel.post({ type: 'session', state: 'expired' });
				await new Promise(resolve => {
					const dlg = dialog({
						title: t('InboxSessionExpired'),
						body: '<p>' + th('InboxSessionExpiredText') + '</p>',
						actions: [{ label: t('InboxReconnect'), primary: true, run: () => {
							window.open(ctx('INBOX_DOLIBARR_URL', '/'), 'inbox-login', 'width=520,height=640');
							waitSession().then(() => {
								dlg.close();
								resolve();
							});
							return false;
						} }],
						noCancel: true,
					});
				});
			}
			const json = await fetch(ctx('INBOX_AJAX_URL', '') + 'session.php', { credentials: 'same-origin' }).then(r => r.json());
			token = json.token;
			channel.post({ type: 'session', state: 'ok', token });
		})().finally(() => {
			reconnecting = null;
		});
		return reconnecting;
	}
	async function waitSession() {
		for (;;) {
			await new Promise(r => setTimeout(r, 2000));
			try {
				const r = await fetch(ctx('INBOX_AJAX_URL', '') + 'session.php', { credentials: 'same-origin' });
				if (r.ok) {
					return;
				}
			} catch (e) {
				// still offline
			}
		}
	}

	// ---------- Toasts ----------
	/**
	 * @param {string} text
	 * @param {object} o {action: label, onAction: fn, error: bool, duration: ms}
	 */
	function toast(text, o) {
		o = o || {};
		const box = $('#ibx-toasts');
		// A toast with a key (zoom, text size...) is updated in place: one toast, its delay started again
		if (o.key) {
			const same = $('[data-toast-key="' + o.key + '"]', box);
			if (same && same._ibxTimer) {
				$('span', same).textContent = text;
				clearTimeout(same._ibxTimer);
				same._ibxTimer = setTimeout(() => same.remove(), o.duration || 4000);
				return same;
			}
		}
		const el = document.createElement('div');
		el.className = 'ibx-toast' + (o.error ? ' ibx-toast--error' : '');
		el.setAttribute('role', o.error ? 'alert' : 'status');
		el.innerHTML = '<span>' + esc(text) + '</span>' + (o.action ? '<button type="button" class="ibx-btn ibx-btn--sm ibx-js-toastaction">' + esc(o.action) + '</button>' : '')
			+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--icon ibx-js-toastclose" aria-label="' + th('InboxCloseWindow') + '" title="' + th('InboxCloseWindow') + '">' + ic('close') + '</button>';
		$('.ibx-js-toastclose', el).addEventListener('click', () => {
			clearTimeout(el._ibxTimer);
			el.remove();
		});
		if (o.action) {
			$('.ibx-js-toastaction', el).addEventListener('click', () => {
				el.remove();
				if (o.onAction) {
					o.onAction();
				}
			});
		}
		if (o.key) {
			el.dataset.toastKey = o.key;
		}
		// One « Undo » at a time (1.90.4): a new one replaces the previous one, never two stacked (the one above would
		// look like the undo of the last action); the older actions stay in the journal
		const undo = o.action && o.action === t('InboxUndo');
		if (undo) {
			el.dataset.toastUndo = '1';
			box.querySelectorAll(':scope > [data-toast-undo]').forEach(x => {
				clearTimeout(x._ibxTimer);
				x.remove();
			});
		}
		box.appendChild(el);
		// The last two only: older ones are not worth stacking (their « Undo » stays in the journal)
		const shown = box.querySelectorAll(':scope > .ibx-toast');
		for (let i = 0; i < shown.length - 2; i++) {
			clearTimeout(shown[i]._ibxTimer);
			shown[i].remove();
		}
		el._ibxTimer = setTimeout(() => el.remove(), o.duration || (o.action ? 8000 : 4000));
		return el;
	}

	/**
	 * HTML injected by the application: the widgets of Dolibarr inside it started (tooltips of getNomUrl, ajax
	 * tooltips...). Dolibarr.initNewContent is native from Dolibarr 24, given by backportdolcontext before: nothing done
	 * without it (the title of the links stays)
	 * @param {Element} el Container of the new HTML
	 */
	function mount(el) {
		if (!el || typeof Dolibarr === 'undefined' || typeof Dolibarr.initNewContent !== 'function') {
			return;
		}
		try {
			Dolibarr.initNewContent(el);
		} catch (err) {
			console.error(err);
		}
	}

	// ---------- Dialogs ----------
	/**
	 * Native <dialog>, modal: Cancel on the left, main action on the right (principle P27)
	 * An action still running after 300 ms shows a spinner in its button, with busyLabel when given (« Checking... »)
 * @param {object} o {title, body (HTML), actions: [{label, busyLabel, primary, danger, run: fn returning false to keep it open}], noCancel, wide, onOpen}
	 * @returns {HTMLDialogElement}
	 */
	function dialog(o) {
		const dlg = document.createElement('dialog');
		dlg.className = 'ibx-dialog' + (o.wide ? ' ibx-dialog--wide' : '');
		dlg.setAttribute('aria-labelledby', 'ibx-dlg-title');
		// Head and foot always in view, the body scrolls; a cross in the head unless it must be answered. Without
		// action (a dialog to read), one « Close » on the right instead of « Cancel » on the left
		const readOnly = !(o.actions || []).length;
		const cancel = '<button type="button" class="ibx-btn ibx-js-cancel' + (readOnly ? ' ibx-btn--primary' : '') + '">' + (o.cancelLabel ? esc(o.cancelLabel) : th(readOnly ? 'InboxCloseWindow' : 'InboxCancel')) + '</button>';
		dlg.innerHTML = '<div class="ibx-dialog__head"><h2 class="ibx-dialog__title" id="ibx-dlg-title">' + esc(o.title) + '</h2>'
			+ (o.noCancel ? '' : '<button type="button" class="ibx-btn ibx-btn--ghost ibx-btn--icon ibx-dialog__close ibx-js-cancel" aria-label="' + th('InboxCloseWindow') + '" title="' + th('InboxCloseWindow') + '">' + ic('close') + '</button>')
			+ '</div>'
			+ '<div class="ibx-dialog__body">' + (o.body || '') + '</div>'
			+ '<div class="ibx-dialog__foot">'
			+ (o.noCancel || readOnly ? '' : cancel)
			+ '<span class="ibx-formfoot__spacer"></span>'
			+ (!o.noCancel && readOnly ? cancel : '')
			+ (o.actions || []).map((a, i) => '<button type="button" class="ibx-btn' + (a.primary ? ' ibx-btn--primary' : '') + (a.danger ? ' ibx-btn--danger' : '') + '" data-i="' + i + '">' + esc(a.label) + '</button>').join('')
			+ '</div>';
		document.body.appendChild(dlg);
		mount(dlg);
		// A dialog that must be answered: Escape refused. Chrome still closes a modal opened without a click of the user
		// (close request without user activation, the cancel event cannot stop it): shown again at once. Only
		// dlg.close() (an action, or the code that opened it) really closes it
		let closing = !o.noCancel;
		if (o.noCancel) {
			const nativeClose = dlg.close.bind(dlg);
			dlg.close = value => {
				closing = true;
				nativeClose(value);
			};
		}
		dlg.addEventListener('close', () => {
			if (!closing && dlg.isConnected) {
				dlg.showModal();
				return;
			}
			dlg.remove();
		});
		dlg.addEventListener('cancel', e => {
			if (o.noCancel) {
				e.preventDefault();
			}
		});
		dlg.addEventListener('click', async e => {
			if (e.target.closest('.ibx-js-cancel')) {
				dlg.close();
				return;
			}
			// The buttons of the foot only: the options of a searchable list (combo) carry data-i too
			const b = e.target.closest('.ibx-dialog__foot [data-i]');
			if (!b || b.getAttribute('aria-disabled') === 'true') {
				return;
			}
			const a = o.actions[+b.dataset.i];
			b.setAttribute('aria-disabled', 'true');
			// No flash for a quick action: the spinner only after 300 ms
			const label = b.innerHTML;
			const busy = setTimeout(() => {
				b.classList.add('is-busy');
				b.setAttribute('aria-busy', 'true');
				b.innerHTML = '<span class="ibx-spinner" aria-hidden="true"></span>' + esc(a.busyLabel || a.label);
			}, 300);
			let keep = false;
			try {
				keep = (await a.run(dlg)) === false;
			} catch (err) {
				keep = true;
				toast(err.message, { error: true });
			}
			clearTimeout(busy);
			if (b.classList.contains('is-busy')) {
				b.classList.remove('is-busy');
				b.removeAttribute('aria-busy');
				b.innerHTML = label;
			}
			b.removeAttribute('aria-disabled');
			if (!keep) {
				dlg.close();
			}
		});
		dlg.showModal();
		if (o.onOpen) {
			o.onOpen(dlg);
		}
		return dlg;
	}

	/**
	 * Confirmation that names the object (definitive actions only; the others are undoable with a toast)
	 * @param {object} o {title, text, confirm (label), danger, typeToConfirm (text to type)}
	 * @returns {Promise<boolean>}
	 */
	function confirmDialog(o) {
		return new Promise(resolve => {
			let done = false;
			const body = '<p>' + esc(o.text) + '</p>' + (o.typeToConfirm ? '<label class="ibx-formrow__label" for="ibx-dlg-type">' + th('InboxTypeToConfirm', o.typeToConfirm) + '</label><input id="ibx-dlg-type" class="ibx-field" autocomplete="off" spellcheck="false">' : '');
			const dlg = dialog({
				title: o.title,
				body,
				actions: [{ label: o.confirm, primary: !o.danger, danger: !!o.danger, run: d => {
					if (o.typeToConfirm && $('#ibx-dlg-type', d).value.trim().toLowerCase() !== String(o.typeToConfirm).toLowerCase()) {
						$('#ibx-dlg-type', d).focus();
						return false;
					}
					done = true;
					resolve(true);
				} }],
				onOpen: d => {
					const f = $('#ibx-dlg-type', d);
					if (f) {
						f.focus();
					}
				},
			});
			dlg.addEventListener('close', () => {
				if (!done) {
					resolve(false);
				}
			});
		});
	}

	// ---------- Tabs of the browser: coordination ----------
	/**
	 * Names shared by the tabs (channel, leader lock, keys of the local storage) are scoped to this instance of
	 * Dolibarr: the browser shares them by origin, and two Dolibarr on the same domain (prod and test, several
	 * entities on one host) would otherwise elect one leader for both and mix their messages
	 */
	// Per entity too: the tabs of two entities never share their channel, their leader nor what they keep
	const scope = name => name + ':' + ctx('INBOX_URL', location.pathname) + ':' + ctx('INBOX_ENTITY', '');
	const channel = (() => {
		const listeners = [];
		let bc = null;
		try {
			bc = new BroadcastChannel(scope('inbox'));
			bc.onmessage = e => listeners.forEach(fn => fn(e.data || {}));
		} catch (e) {
			bc = null;
		}
		return {
			post(msg) {
				if (bc) {
					bc.postMessage(msg);
				}
			},
			on(fn) {
				listeners.push(fn);
			},
		};
	})();
	// A window of its own (1.148.0): index.php?window=compose is a writing alone, opened by Ctrl+click. Never the leader
	// tab (no synchronisation, no refresh, no bell from there), no rail nor spaces.
	const popup = (() => {
		try {
			return new URLSearchParams(location.search).get('window') === 'compose' ? 'compose' : '';
		} catch (e) {
			return '';
		}
	})();
	// Leader tab (the only one that polls the server): Web Locks, else every tab is its own leader
	let isLeader = false;
	if (popup) {
		// not a candidate
	} else if (navigator.locks && navigator.locks.request) {
		navigator.locks.request(scope('inbox-leader'), () => {
			isLeader = true;
			Dolibarr.executeHook('inbox:app:leader', {});
			return new Promise(() => {});
		});
	} else {
		isLeader = !popup;
	}
	channel.on(msg => {
		if (msg.type === 'session' && msg.token) {
			token = msg.token;
		}
		if (msg.type === 'changed') {
			Dolibarr.executeHook('inbox:data:changed', msg);
			router.refresh(msg);
		}
	});
	// ---------- Entry Inbox of the top menu of Dolibarr (1.174.0) ----------
	/**
	 * The pages of Dolibarr (js/inbox-menulink.js) ask on the channel whether Inbox is open: a click on the menu then
	 * brings this tab forward instead of opening another. The tab carries the name the menu looks for (kept by the
	 * browser across reloads); the window of the installed application says so, the menu leaves it to Chrome.
	 */
	const installedApp = !!(window.matchMedia && window.matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay)').matches);
	const tabId = Math.random().toString(36).slice(2) + Date.now().toString(36);
	const appTabs = new Set();
	let blink = null;
	/** Asked by the menu of a tab that cannot reach this one: the title blinks until the tab is seen */
	function blinkTitle() {
		if (blink || document.visibilityState === 'visible') {
			return;
		}
		const title = document.title;
		let on = false;
		blink = setInterval(() => {
			on = !on;
			document.title = on ? '✉ ' + t('InboxMenuLinkHere') : title;
		}, 900);
		const stop = () => {
			if (document.visibilityState === 'visible') {
				clearInterval(blink);
				blink = null;
				document.title = title;
				document.removeEventListener('visibilitychange', stop);
			}
		};
		document.addEventListener('visibilitychange', stop);
		setTimeout(() => {
			if (blink) {
				clearInterval(blink);
				blink = null;
				document.title = title;
			}
		}, 30000);
	}
	/**
	 * Application installed in this browser (1.174.0), kept for the pages of Dolibarr (js/inbox-menulink.js, same
	 * key): its window says so when it runs; the other pages of inbox ask the browser when it can tell
	 * (getInstalledRelatedApps, manifest related_applications) and take the mark back after an uninstallation
	 */
	const INSTALLED_KEY = 'inbox-app-installed:' + ctx('INBOX_URL', location.pathname);
	const markInstalled = on => {
		try {
			if (on) {
				localStorage.setItem(INSTALLED_KEY, '1');
			} else {
				localStorage.removeItem(INSTALLED_KEY);
			}
		} catch (e) {
			// private window: the menu opens a window of its own
		}
	};
	const isMarkedInstalled = () => {
		try {
			return localStorage.getItem(INSTALLED_KEY) === '1';
		} catch (e) {
			return false;
		}
	};
	if (installedApp) {
		markInstalled(true);
	} else if (!popup && navigator.getInstalledRelatedApps) {
		navigator.getInstalledRelatedApps().then(apps => markInstalled(Array.isArray(apps) && apps.some(a => a && a.platform === 'webapp'))).catch(() => {});
	}
	if (!popup) {
		if (!installedApp) {
			window.name = 'dolibarr-' + scope('inbox').replace(/[^a-z0-9]+/gi, '-');
		}
		const here = () => channel.post({ type: 'here', id: tabId, app: installedApp });
		here();
		window.addEventListener('pagehide', () => channel.post({ type: 'gone', id: tabId }));
		window.addEventListener('pageshow', e => {
			if (e.persisted) {
				here();
			}
		});
		channel.on(msg => {
			if (msg.type === 'where') {
				here();
			} else if (msg.type === 'wanted' && !installedApp) {
				blinkTitle();
			} else if (msg.type === 'here' && msg.app && msg.id !== tabId) {
				appTabs.add(msg.id);
			} else if (msg.type === 'gone') {
				appTabs.delete(msg.id);
			}
		});
		// This tab of the browser opened while the installed application is open: the way to have the menu bring
		// the application forward, said once per browser
		if (!installedApp) {
			channel.post({ type: 'where' });
			Dolibarr.on('inbox:app:ready', () => setTimeout(() => appLinksHint(), 1500));
		}
	}
	/**
	 * Window of its own opened by the menu of Dolibarr (1.174.0, setting menu_open): a pop-up window of the browser
	 * (no toolbar), not the installed application. It keeps its size and place for the next one (read by
	 * js/inbox-menulink.js); the pages of Dolibarr open in the browser, never over Inbox (a window without tabs is not
	 * made to browse); the installation of the application, the only window without the address bar, offered once.
	 */
	const ownWindow = !popup && !installedApp && !!(window.toolbar && window.toolbar.visible === false);
	if (ownWindow) {
		window.addEventListener('pagehide', () => rememberWindow('main'));
		const appPath = new URL(ctx('INBOX_URL', location.pathname), location.href).pathname.replace(/[^/]*$/, '');
		document.addEventListener('click', e => {
			if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
				return;
			}
			const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
			if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) {
				return;
			}
			let u = null;
			try {
				u = new URL(a.href, location.href);
			} catch (err) {
				return;
			}
			if (u.origin !== location.origin || u.pathname.indexOf(appPath) === 0) {
				return;
			}
			e.preventDefault();
			// Refused by the browser: the page in this window, as a plain link
			if (!window.open(u.href, '_blank')) {
				location.href = u.href;
			}
		});
	}
	/**
	 * Installation of the application asked by the user: the prompt of the browser, kept when it comes
	 * (beforeinstallprompt, only when the application is not installed). The window of its own offers it once;
	 * My account > Display has its button (I.installApp)
	 */
	let installPrompt = null;
	if (!popup && !installedApp) {
		window.addEventListener('beforeinstallprompt', e => {
			e.preventDefault();
			installPrompt = e;
			markInstalled(false);
			Dolibarr.executeHook('inbox:app:installable', {});
			if (ownWindow) {
				Dolibarr.on('inbox:app:ready', () => setTimeout(() => installOffer(e), 2000));
				if ($('#ibx-app') && !$('#ibx-app').hasAttribute('data-loading')) {
					setTimeout(() => installOffer(e), 2000);
				}
			}
		});
		window.addEventListener('appinstalled', () => {
			installPrompt = null;
			markInstalled(true);
			Dolibarr.executeHook('inbox:app:installable', {});
		});
	}
	/** @returns {Promise<boolean>} true: the user accepted the installation */
	async function installApp() {
		if (!installPrompt) {
			return false;
		}
		const p = installPrompt;
		installPrompt = null;
		await p.prompt();
		const choice = p.userChoice ? await p.userChoice : null;
		return !!choice && choice.outcome === 'accepted';
	}

	/**
	 * Inbox asked in a tab or a window of its own from the menu of Dolibarr (open=tab|window), but Chrome sent it to
	 * the installed application (« Open supported links »): said once per browser, with the two ways out. The mark is
	 * taken out of the address of every page (a reload would say it again)
	 */
	function launchedWith(address) {
		let want = '';
		try {
			want = new URL(address, location.href).searchParams.get('open') || '';
		} catch (e) {
			want = '';
		}
		if (want !== 'tab' && want !== 'window') {
			return;
		}
		if (installedApp) {
			const key = 'inbox-captured-hint:' + ctx('INBOX_URL', location.pathname);
			try {
				if (localStorage.getItem(key)) {
					return;
				}
				localStorage.setItem(key, '1');
			} catch (e) {
				return;
			}
			const show = () => dialog({
				title: t('InboxCapturedTitle'),
				body: html`<p>${t('InboxCapturedText', t('InboxCapturedAs_' + want))}</p><p>${t('InboxCapturedHow')}</p>`,
			});
			if ($('#ibx-app') && !$('#ibx-app').hasAttribute('data-loading')) {
				show();
			} else {
				Dolibarr.on('inbox:app:ready', show);
			}
		}
	}
	if (!popup) {
		launchedWith(location.href);
		try {
			const u = new URL(location.href);
			if (u.searchParams.has('open')) {
				u.searchParams.delete('open');
				history.replaceState(history.state, '', u.pathname + u.search + u.hash);
			}
		} catch (e) {
			// the address as it is
		}
	}
	let installOffered = false;
	/** @param {Event} prompt beforeinstallprompt of the browser, kept for the click */
	function installOffer(prompt) {
		const key = 'inbox-install-offer:' + ctx('INBOX_URL', location.pathname);
		try {
			if (installOffered || isMarkedInstalled() || localStorage.getItem(key) || $('.ibx-updatebar')) {
				return;
			}
		} catch (e) {
			return;
		}
		installOffered = true;
		const remember = () => {
			try {
				localStorage.setItem(key, '1');
			} catch (e) {
				// private window: offered again next time
			}
		};
		const bar = document.createElement('div');
		bar.className = 'ibx-updatebar';
		bar.setAttribute('role', 'status');
		bar.innerHTML = html`${raw(ic('info'))}<span>${t('InboxInstallOffer')}</span>`
			+ html`<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--primary ibx-js-installyes">${t('InboxInstallApp')}</button>`
			+ html`<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--icon ibx-js-installno" aria-label="${t('InboxMenuLinkClose')}" title="${t('InboxMenuLinkClose')}">${raw(ic('close'))}</button>`;
		$('.ibx-js-installyes', bar).addEventListener('click', async () => {
			bar.remove();
			remember();
			try {
				await prompt.prompt();
			} catch (err) {
				toast(err.message, { error: true });
			}
		});
		$('.ibx-js-installno', bar).addEventListener('click', () => {
			bar.remove();
			remember();
			toast(t('InboxInstallLater'));
		});
		document.body.appendChild(bar);
	}
	function appLinksHint() {
		const key = 'inbox-applinks-hint:' + ctx('INBOX_URL', location.pathname);
		try {
			// Only for the setting app (default): with tab or window, a tab of the browser is what the user asked for
			const mode = ctxJson('INBOX_PARAMS_JSON', {}).menu_open || 'app';
			if (mode !== 'app' || (!appTabs.size && !isMarkedInstalled()) || localStorage.getItem(key) || $('.ibx-updatebar')) {
				return;
			}
		} catch (e) {
			return;
		}
		const bar = document.createElement('div');
		bar.className = 'ibx-updatebar';
		bar.setAttribute('role', 'status');
		// Open in the application, or only installed: the menu of Dolibarr opened this tab, the links are not handed to it
		bar.innerHTML = html`${raw(ic('info'))}<span>${t(appTabs.size ? 'InboxMenuLinkAppHint' : 'InboxMenuLinkInstalledHint')}</span>`
			+ html`<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--icon ibx-js-applinksno" aria-label="${t('InboxMenuLinkClose')}" title="${t('InboxMenuLinkClose')}">${raw(ic('close'))}</button>`;
		$('.ibx-js-applinksno', bar).addEventListener('click', () => {
			bar.remove();
			try {
				localStorage.setItem(key, '1');
			} catch (e) {
				// private window: said again next time
			}
		});
		document.body.appendChild(bar);
	}

	/** Tell the other tabs that something changed (they refresh the screen that shows it) */
	function changed(entity, id) {
		channel.post({ type: 'changed', entity, id: id || 0 });
	}

	// ---------- Display settings of the user ----------
	function applyDisplay(params) {
		const root = document.documentElement;
		if (params.theme && params.theme !== 'auto') {
			root.dataset.ibxTheme = params.theme;
		} else {
			delete root.dataset.ibxTheme;
		}
		root.dataset.ibxDensity = params.density || 'normal';
		root.style.fontSize = (parseInt(params.text_size, 10) || 100) + '%';
		// Styles computed again at once for the whole page (a change of theme could leave texts in the colors of
		// the previous one until a full reload)
		void root.offsetHeight;
	}

	// ---------- Spaces and router ----------
	/**
	 * A space: {id, icon, label, render(container, route), refresh(msg)}. Its container is created once and kept:
	 * coming back to a space shows it as it was left. Other modules add theirs with registerSpace() (doc/dev/
	 * extend-application.md), optionally with:
	 * - place: 'top' (default, under the mail), 'tools' (1.170.0: above the switch of the theme) or 'bottom' (above
	 *   the return to Dolibarr; `bottom: true` is the same);
	 * - menu(): items of I.menu() shown by a right click, the Menu key or a long press on its icon (1.170.0);
	 * - iconHtml: its own SVG instead of an icon of the sprite (written by the module, never a value of a user);
	 * - destroy(): called when the space is taken away (unregisterSpace).
	 * A space registered after the rail is built gets its icon at once.
	 */
	const spaces = [];
	function placeOf(space) {
		return ['top', 'tools', 'bottom'].includes(space.place) ? space.place : (space.bottom ? 'bottom' : 'top');
	}
	function railSpaceButton(id) {
		return $$('.ibx-rail [data-space]').find(b => b.dataset.space === String(id)) || null;
	}
	/** Icon of a space in the rail, in its place: before the spacer, the switch of the theme or the return to Dolibarr */
	function insertRailItem(rail, space) {
		const place = placeOf(space);
		const before = place === 'top' ? $('.ibx-rail__spacer', rail) : place === 'tools' ? $('.ibx-js-themeswitch', rail) : $('.ibx-js-backtodoli', rail);
		const a = document.createElement('a');
		a.className = 'ibx-rail__item' + (place === 'tools' ? ' ibx-rail__item--tool' : '');
		a.href = '#/' + encodeURIComponent(space.id);
		a.dataset.space = space.id;
		a.innerHTML = (typeof space.iconHtml === 'string' && space.iconHtml ? space.iconHtml : ic(space.icon)) + '<span class="ibx-rail__badge ibx-rail__badge--space" aria-hidden="true" hidden></span>';
		rail.insertBefore(a, before || null);
		// The rail may not be in the page yet (first drawing): the label and the badge painted on the icon itself
		paintRailBadge(space, a);
		if (router.current && router.current.id === space.id) {
			a.setAttribute('aria-current', 'page');
		}
	}
	function registerSpace(space) {
		if (!space || !space.id || spaces.some(s => s.id === space.id)) {
			return false;
		}
		spaces.push(space);
		const rail = $('.ibx-rail');
		if (rail) {
			insertRailItem(rail, space);
		}
		return true;
	}
	/**
	 * Takes a space away (its icon, its container): back to the mail when it is shown. The mail space stays.
	 * @param {string} id
	 * @returns {boolean} false when there is no such space
	 */
	function unregisterSpace(id) {
		const i = spaces.findIndex(s => s.id === id);
		if (i < 0 || id === 'mail') {
			return false;
		}
		const space = spaces[i];
		spaces.splice(i, 1);
		const b = railSpaceButton(id);
		if (b) {
			b.remove();
		}
		if (typeof space.destroy === 'function') {
			try {
				space.destroy();
			} catch (e) {
				// a broken module never stops inbox
			}
		}
		if (space.el) {
			space.el.remove();
			space.el = null;
		}
		if (router.current === space) {
			router.current = null;
			router.go('#/mail');
		}
		return true;
	}
	/**
	 * Badge of a space on its icon: a number (99+ above 99), true for a dot, 0 or false for none
	 * @param {string} id
	 * @param {number|boolean} value
	 */
	function railBadge(id, value) {
		const space = spaces.find(s => s.id === id);
		if (space) {
			space.badge = value;
			paintRailBadge(space);
		}
	}
	function paintRailBadge(space, button) {
		const b = button || railSpaceButton(space.id);
		if (!b) {
			return;
		}
		const v = space.badge;
		const n = typeof v === 'number' ? Math.max(0, Math.floor(v)) : (v ? -1 : 0);
		const badge = $('.ibx-rail__badge', b);
		badge.hidden = n === 0;
		badge.classList.toggle('ibx-rail__badge--dot', n < 0);
		badge.textContent = n > 0 ? (n > 99 ? '99+' : String(n)) : '';
		const label = space.label() + (n > 0 ? ' (' + n + ')' : '');
		b.title = label;
		b.setAttribute('aria-label', label);
	}

	const router = {
		current: null,
		parse() {
			const parts = (location.hash.replace(/^#\/?/, '') || 'mail').split('/').filter(Boolean).map(decodeURIComponent);
			return { space: parts[0], parts: parts.slice(1) };
		},
		go(hash) {
			if (location.hash === hash) {
				this.render();
			} else {
				location.hash = hash;
			}
		},
		render() {
			const route = this.parse();
			let space = spaces.find(s => s.id === route.space);
			if (!space) {
				space = spaces[0];
				route.space = space.id;
				route.parts = [];
			}
			spaces.forEach(s => {
				if (s.el) {
					s.el.hidden = s !== space;
				}
			});
			if (!space.el) {
				space.el = document.createElement('main');
				space.el.className = 'ibx-space ibx-space--' + space.id;
				space.el.setAttribute('aria-label', space.label());
				$('#ibx-app').appendChild(space.el);
			}
			$$('.ibx-rail [data-space]').forEach(b => {
				if (b.dataset.space === space.id) {
					b.setAttribute('aria-current', 'page');
				} else {
					b.removeAttribute('aria-current');
				}
			});
			this.current = space;
			space.render(space.el, route);
			setTitle(space.label() + ' - ' + t('InboxAppName'));
		},
		refresh(msg) {
			if (this.current && this.current.refresh) {
				this.current.refresh(msg);
			}
		},
	};

	// ---------- Title of the tab: « (12) Mail - Inbox » with the unread counter (1.21.0) ----------
	const title = { base: '', unread: 0 };
	function paintTitle() {
		document.title = (title.unread > 0 ? '(' + (title.unread > 99 ? '99+' : title.unread) + ') ' : '') + title.base;
	}
	function setTitle(base) {
		title.base = base;
		paintTitle();
	}
	function setTitleCount(n) {
		title.unread = Math.max(0, n | 0);
		paintTitle();
	}

	function renderRail() {
		const app = $('#ibx-app');
		const rail = document.createElement('nav');
		rail.className = 'ibx-rail';
		rail.setAttribute('aria-label', t('InboxSpaces'));
		rail.innerHTML = '<span class="ibx-rail__spacer"></span>'
			// Light / dark in one click (the choice of My account, saved), above the bell
			+ '<button type="button" class="ibx-rail__item ibx-js-themeswitch" role="switch" aria-checked="false">' + ic('theme-dark', 'ibx-rail__moon') + ic('theme-light', 'ibx-rail__sun') + '</button>'
			// The bell of the notifications (js/inbox-notify.js), above the buttons of the bottom
			+ '<button type="button" class="ibx-rail__item ibx-js-bell" aria-haspopup="dialog" aria-expanded="false" title="' + th('InboxNotifications') + '" aria-label="' + th('InboxNotifications') + '">'
			+ ic('bell') + '<span class="ibx-rail__badge" aria-hidden="true" hidden></span></button>'
			+ '<a class="ibx-rail__item ibx-js-backtodoli" href="' + esc(ctx('INBOX_DOLIBARR_URL', '/')) + '" title="' + th('InboxBackToDolibarr') + '" aria-label="' + th('InboxBackToDolibarr') + '">' + ic('logout') + '</a>';
		// The spaces in their places (top, tools, bottom), in the order of their registration
		spaces.forEach(s => insertRailItem(rail, s));
		app.prepend(rail);
		bindThemeSwitch($('.ibx-js-themeswitch', rail));
		bindRailMenus(rail);
	}

	/**
	 * Menu of a space on its icon (space.menu()): right click, Menu key or Shift+F10, long press on a touch screen
	 * @param {HTMLElement} rail
	 */
	function bindRailMenus(rail) {
		const open = (btn, at) => {
			const space = spaces.find(s => s.id === btn.dataset.space);
			if (!space || typeof space.menu !== 'function' || typeof inbox.menu !== 'function') {
				return false;
			}
			let items = [];
			try {
				items = (space.menu() || []).filter(Boolean);
			} catch (e) {
				items = [];
			}
			if (!items.length) {
				return false;
			}
			const r = btn.getBoundingClientRect();
			inbox.menu(btn, items, at || { x: r.right + 4, y: r.top });
			return true;
		};
		rail.addEventListener('contextmenu', e => {
			const btn = e.target.closest('[data-space]');
			if (btn && open(btn, { x: e.clientX, y: e.clientY })) {
				e.preventDefault();
			}
		});
		rail.addEventListener('keydown', e => {
			const btn = e.target.closest('[data-space]');
			if (btn && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && open(btn, null)) {
				e.preventDefault();
			}
		});
		// Touch: long press (500 ms) without moving; the click that follows does not open the space
		let press = null;
		let opened = false;
		rail.addEventListener('pointerdown', e => {
			const btn = e.pointerType === 'touch' ? e.target.closest('[data-space]') : null;
			if (!btn) {
				return;
			}
			const x = e.clientX;
			const y = e.clientY;
			press = { x, y, timer: setTimeout(() => {
				press = null;
				opened = open(btn, { x, y });
			}, 500) };
		});
		const cancel = e => {
			if (press && (!e || e.type !== 'pointermove' || Math.abs(e.clientX - press.x) > 8 || Math.abs(e.clientY - press.y) > 8)) {
				clearTimeout(press.timer);
				press = null;
			}
		};
		rail.addEventListener('pointermove', cancel);
		rail.addEventListener('pointerup', () => cancel());
		rail.addEventListener('pointercancel', () => cancel());
		rail.addEventListener('click', e => {
			if (opened) {
				opened = false;
				e.preventDefault();
			}
		}, true);
	}

	/** The theme shown now is dark: forced dark, or « auto » with a dark system */
	function isDark() {
		const forced = document.documentElement.dataset.ibxTheme;
		return forced ? forced === 'dark' : !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
	}

	/**
	 * Switch of the rail: light <-> dark, saved as the theme of My account. The new theme grows in a circle from the
	 * button (View Transitions API), else the colours cross-fade; at once when the user asks for reduced motion.
	 * @param {HTMLElement} btn
	 */
	function bindThemeSwitch(btn) {
		const root = document.documentElement;
		const paint = () => {
			const dark = isDark();
			btn.setAttribute('aria-checked', String(dark));
			const label = t(dark ? 'InboxThemeToLight' : 'InboxThemeToDark');
			btn.title = label;
			btn.setAttribute('aria-label', t('InboxDarkTheme'));
		};
		paint();
		if (window.matchMedia) {
			window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);
		}
		Dolibarr.on('inbox:params:changed', () => setTimeout(paint, 0));
		btn.addEventListener('click', async () => {
			const theme = isDark() ? 'light' : 'dark';
			const apply = () => {
				root.dataset.ibxTheme = theme;
				void root.offsetHeight;
				paint();
			};
			const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
			if (reduced) {
				apply();
			} else if (document.startViewTransition) {
				const box = btn.getBoundingClientRect();
				const x = box.left + box.width / 2;
				const y = box.top + box.height / 2;
				const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
				const tr = document.startViewTransition(apply);
				tr.ready.then(() => {
					root.animate({ clipPath: ['circle(0 at ' + x + 'px ' + y + 'px)', 'circle(' + radius + 'px at ' + x + 'px ' + y + 'px)'] },
						{ duration: 550, easing: 'ease-in-out', pseudoElement: '::view-transition-new(root)' });
				}).catch(() => {
					// applied without animation
				});
			} else {
				root.classList.add('ibx-theme-fading');
				apply();
				setTimeout(() => root.classList.remove('ibx-theme-fading'), 400);
			}
			try {
				const r = await post('userparam', 'set', { id: 0, param: 'theme', value: theme });
				Dolibarr.executeHook('inbox:params:changed', r.params);
			} catch (err) {
				toast(err.message, { error: true });
			}
		});
	}

	// Mail space: js/inbox-mail.js, registered first so that it is the default space

	// ---------- Windows of their own (1.148.0): Ctrl+click on an attachment, on « New mail », « Reply »... ----------
	/** Size of a window of each kind the first time: an A4 page read in its width, a writing */
	const WINDOW_SIZES = { attachment: [1100, 0.9], compose: [960, 0.86] };
	/** Can a window of its own open here: not on a phone (one window, no Ctrl), not from such a window itself */
	function canOpenWindow() {
		return !popup && !(window.matchMedia && window.matchMedia('(pointer: coarse)').matches && window.innerWidth < 900);
	}
	/** Ctrl+click (Cmd on a Mac) or middle click: what asks for a window of its own */
	function wantsWindow(e) {
		return !!e && (e.ctrlKey || e.metaKey || e.button === 1) && canOpenWindow();
	}
	/** Place of a window of this kind: the last one of this browser, else centred */
	function windowFeatures(kind) {
		const [maxW, ratioH] = WINDOW_SIZES[kind] || WINDOW_SIZES.attachment;
		const sw = screen.availWidth || window.outerWidth;
		const sh = screen.availHeight || window.outerHeight;
		let g = null;
		try {
			g = JSON.parse(localStorage.getItem(scope('inbox-window:' + kind)) || 'null');
		} catch (e) {
			g = null;
		}
		const w = Math.round(Math.min(sw, g && g.w > 200 ? g.w : Math.min(maxW, sw * 0.9)));
		const h = Math.round(Math.min(sh, g && g.h > 200 ? g.h : sh * ratioH));
		const left = g && Number.isFinite(g.x) ? g.x : Math.round((screen.availLeft || 0) + (sw - w) / 2);
		const top = g && Number.isFinite(g.y) ? g.y : Math.round((screen.availTop || 0) + (sh - h) / 2);
		return 'popup,width=' + w + ',height=' + h + ',left=' + left + ',top=' + top;
	}
	/** This window of its own remembers its size and place for the next one of its kind */
	function rememberWindow(kind) {
		try {
			localStorage.setItem(scope('inbox-window:' + kind), JSON.stringify({ w: window.outerWidth, h: window.outerHeight, x: window.screenX, y: window.screenY }));
		} catch (e) {
			// private window: centred again next time
		}
	}
	/**
	 * A browser window of its own, without tabs nor menu. Opened on the next turn: Chrome makes a tab of a window
	 * opened while Ctrl or the middle button is down; the gesture of the user stays valid.
	 * @param {string} url  Address (about:blank to fill it later)
	 * @param {string} kind attachment, compose
	 * @returns {Promise<Window|null>} null: blocked by the browser (said)
	 */
	async function openWindow(url, kind) {
		await new Promise(resolve => setTimeout(resolve, 0));
		const win = window.open(url, '_blank', windowFeatures(kind));
		if (!win) {
			toast(t('InboxWindowBlocked'), { error: true, duration: 8000 });
			return null;
		}
		return win;
	}

	// ---------- Windows snapped to the edges (1.151.0) ----------
	/*
	 * A window of the page dragged by its bar against the left or right edge of the screen takes the half of it, against
	 * the top edge the whole of it (the rail stays seen); a translucent zone shows it before the release. The geometry
	 * is written inline (no class with !important): a snapped or maximized window stays movable and resizable. Dragged
	 * again, it takes back its size of before under the pointer; resized, it keeps the size given. The phone and the
	 * window of its own keep the class ibx-window--maximized (whole screen, nothing to move).
	 */
	const SNAP_EDGE = 8;
	let snapPreview = null;
	/** px of a length of the CSS (rem of the root) */
	function cssPx(name) {
		const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
		const n = parseFloat(v) || 0;
		return v.endsWith('rem') ? n * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) : n;
	}
	/**
	 * @param {string} zone left, right, max
	 * @returns {{x: number, y: number, w: number, h: number}}
	 */
	function snapRect(zone) {
		const W = window.innerWidth;
		const H = window.innerHeight;
		if (zone === 'max') {
			const gap = cssPx('--ibx-s3');
			const x = (popup ? 0 : cssPx('--ibx-rail-w')) + gap;
			return { x: Math.round(x), y: Math.round(gap), w: Math.round(W - x - gap), h: Math.round(H - 2 * gap) };
		}
		const half = Math.round(W / 2);
		return zone === 'left' ? { x: 0, y: 0, w: half, h: H } : { x: half, y: 0, w: W - half, h: H };
	}
	/** Zone under the pointer while a window is dragged: null away from the edges */
	function snapZone(ev) {
		if (ev.clientY <= SNAP_EDGE) {
			return 'max';
		}
		if (ev.clientX <= SNAP_EDGE) {
			return 'left';
		}
		return ev.clientX >= window.innerWidth - 1 - SNAP_EDGE ? 'right' : null;
	}
	function showSnapPreview(zone) {
		if (!zone) {
			if (snapPreview) {
				snapPreview.remove();
				snapPreview = null;
			}
			return;
		}
		if (!snapPreview) {
			snapPreview = document.createElement('div');
			snapPreview.className = 'ibx-snap-preview';
			snapPreview.setAttribute('aria-hidden', 'true');
			document.body.appendChild(snapPreview);
		}
		const r = snapRect(zone);
		Object.assign(snapPreview.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
	}
	function applyRect(dlg, r) {
		Object.assign(dlg.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px', right: 'auto', bottom: 'auto' });
	}
	/**
	 * Snap a window (zone) or take it out of its snapping (null: back to the geometry of before)
	 * @param {HTMLElement} dlg Window
	 * @param {string|null} zone left, right, max, null
	 * @param {boolean} [keep] With null: the geometry of now is kept (resized by hand)
	 * @param {DOMRect} [from] With a zone: the geometry of before (where a drag started), else the one of now
	 */
	function snapWindow(dlg, zone, keep, from) {
		if (zone) {
			if (!dlg.dataset.snap) {
				const r = from || dlg.getBoundingClientRect();
				dlg._ibxBefore = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
			}
			dlg.dataset.snap = zone;
			applyRect(dlg, snapRect(zone));
		} else if (dlg.dataset.snap) {
			delete dlg.dataset.snap;
			if (dlg._ibxBefore && !keep) {
				applyRect(dlg, dlg._ibxBefore);
			}
		}
		const max = dlg.querySelector('.ibx-js-wmax, .ibx-js-cmax');
		if (max) {
			const label = th(zone === 'max' ? 'InboxRestoreSize' : 'InboxMaximize');
			max.title = label;
			max.setAttribute('aria-label', label);
			max.innerHTML = ic(zone === 'max' ? 'restore' : 'maximize');
		}
	}
	/** Maximize button, double click on the bar: whole screen, or back to the size of before */
	function toggleMaxWindow(dlg) {
		snapWindow(dlg, dlg.dataset.snap === 'max' ? null : 'max');
	}
	/** Resized by hand: no longer snapped, the size given is kept */
	function unsnapKeep(dlg) {
		if (dlg.dataset.snap) {
			snapWindow(dlg, null, true);
		}
	}
	/**
	 * Drag a window by its bar, with the snapping to the edges
	 * @param {HTMLElement} dlg Window
	 * @param {HTMLElement} bar Element that has the pointer
	 * @param {PointerEvent} e pointerdown
	 * @param {object} [o] {minVisible: px kept on screen (80), onMove(), onDone(zone)}
	 */
	function dragWindow(dlg, bar, e, o) {
		o = o || {};
		const keep = o.minVisible || 80;
		let r = dlg.getBoundingClientRect();
		// Where the window was: its geometry of before once snapped
		let from = r;
		let dx = e.clientX - r.left;
		const dy = e.clientY - r.top;
		const x0 = e.clientX;
		const y0 = e.clientY;
		let started = false;
		let zone = null;
		bar.setPointerCapture(e.pointerId);
		const move = ev => {
			// A click on the bar (focus, double click) moves nothing
			if (!started && Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 4) {
				return;
			}
			if (!started) {
				started = true;
				dlg.classList.add('is-dragged');
				// Snapped: back to its size of before, under the pointer at the same share of its width
				if (dlg.dataset.snap && dlg._ibxBefore) {
					const b = dlg._ibxBefore;
					const share = Math.min(1, Math.max(0, dx / r.width));
					snapWindow(dlg, null);
					dx = Math.round(b.w * share);
					r = { width: b.w, height: b.h };
					from = { left: ev.clientX - dx, top: ev.clientY - dy, width: b.w, height: b.h };
				}
				if (o.onMove) {
					o.onMove();
				}
			}
			Object.assign(dlg.style, { right: 'auto', bottom: 'auto' });
			dlg.style.left = Math.max(0, Math.min(window.innerWidth - keep, ev.clientX - dx)) + 'px';
			dlg.style.top = Math.max(0, Math.min(window.innerHeight - 36, ev.clientY - dy)) + 'px';
			zone = snapZone(ev);
			showSnapPreview(zone);
		};
		const up = () => {
			bar.removeEventListener('pointermove', move);
			bar.removeEventListener('pointerup', up);
			bar.removeEventListener('pointercancel', up);
			dlg.classList.remove('is-dragged');
			showSnapPreview(null);
			if (started && zone) {
				snapWindow(dlg, zone, false, from);
			}
			if (started && o.onDone) {
				o.onDone(zone);
			}
		};
		bar.addEventListener('pointermove', move);
		bar.addEventListener('pointerup', up);
		bar.addEventListener('pointercancel', up);
	}
	// The screen changes size: the snapped windows follow
	window.addEventListener('resize', () => document.querySelectorAll('[data-snap]').forEach(d => applyRect(d, snapRect(d.dataset.snap))));

	// ---------- Tool of the JS context ----------
	const inbox = {
		ctx, ctxJson, locale, size, rights, esc, html, raw, t, th, ic, api, post, upload, toast, dialog, confirmDialog, mount, changed, applyDisplay, registerSpace, unregisterSpace, railBadge, channel, scope, setTitleCount, infotip, term, thTerms,
		go: hash => router.go(hash),
		/** Windows of their own (1.148.0): popup = 'compose' in such a window, '' in the application */
		popup, openWindow, wantsWindow, canOpenWindow, rememberWindow,
		/** Installed application (1.174.0): its window, installed in this browser, can be installed, install it */
		isInstalledApp: () => installedApp,
		appInstalled: () => installedApp || isMarkedInstalled(),
		canInstallApp: () => !!installPrompt,
		installApp,
		launchedWith,
		/** Windows of the page snapped to the edges (1.151.0) */
		dragWindow, snapWindow, toggleMaxWindow, unsnapKeep,
		route: () => router.parse(),
		isLeader: () => isLeader,
		/** Number of this tab (X-Inbox-Origin) */
		origin,
		/** Current CSRF token (renewed by a reconnection): for a sendBeacon, that cannot go through post() */
		token: () => token,
		/** Headers of a call of inbox made without api() (X-Inbox-Origin, X-Inbox-Entity) */
		headers,
		$, $$,
	};
	Dolibarr.defineTool('inbox', inbox);
	// setEventMessage of the context shown as an inbox toast. Its tool is never redefined (the context makes every tool
	// non-configurable: a second definition throws); without jnotify, the tool of Dolibarr writes into
	// #alert-message-container when it exists (else a window.alert): the messages written there become toasts.
	const alerts = document.createElement('div');
	alerts.id = 'alert-message-container';
	alerts.hidden = true;
	document.body.appendChild(alerts);
	new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(n => {
		if (n.nodeType === 1) {
			toast(String(n.textContent || ''), { error: n.classList.contains('error') });
			n.remove();
		}
	}))).observe(alerts, { childList: true });

	// ---------- Explanation on an info icon (popover) ----------
	/**
	 * A small « i » that explains (why a password is asked again...): the text opens on hover, keyboard focus or a
	 * click (a phone has no hover), closes on leaving, Escape or a click elsewhere; read by the screen readers
	 * (aria-describedby). infotip(title, text) gives the markup; the events are bound once for the whole page.
	 */
	let tipSeq = 0;
	/**
	 * Glossary of inbox (1.88.5): a term explained where it is named, its word underlined with dots (<dfn>) opening
	 * its definition. Key => language keys of its title and its definition. Used only by term() in the code and by
	 * the markers [[key:word]] of new language keys read with thTerms(): never by th() or t(), so a text read
	 * elsewhere (PHP, mails, other modules) never shows a marker.
	 */
	const GLOSSARY = {
		spf: ['InboxTerm_spf_title', 'InboxTerm_spf'],
		dkim: ['InboxTerm_dkim_title', 'InboxTerm_dkim'],
		dmarc: ['InboxTerm_dmarc_title', 'InboxTerm_dmarc'],
		gravatar: ['InboxTerm_gravatar_title', 'InboxTerm_gravatar'],
		bimi: ['InboxTerm_bimi_title', 'InboxTerm_bimi'],
		dnslists: ['InboxTerm_dnslists_title', 'InboxTerm_dnslists'],
		rspamd: ['InboxRspamdWhatTitle', 'InboxRspamdWhat'],
	};
	/**
	 * A term of the glossary: the word (not escaped) underlined with dots, its definition in a bubble
	 * @param {string} key  Key of the glossary
	 * @param {string} word Word shown
	 * @returns {string} HTML
	 */
	function term(key, word) {
		const g = GLOSSARY[key];
		return g ? infotip(t(g[0]), t(g[1]), word) : esc(word);
	}
	/**
	 * A language key whose text marks terms as [[key:word]]: escaped as th(), the markers become terms
	 * @param {string} key  Language key (a new one, made for this)
	 * @param {...*}   args Values of its %s
	 * @returns {string} HTML
	 */
	function thTerms(key, ...args) {
		const text = t(key, ...args);
		let out = '';
		let last = 0;
		text.replace(/\[\[([a-z0-9]+):([^\]]+)\]\]/g, (m, k, w, at) => {
			out += esc(text.slice(last, at)) + term(k, w);
			last = at + m.length;
			return m;
		});
		return out + esc(text.slice(last));
	}

	function infotip(title, text, term) {
		const id = 'ibx-tip' + (++tipSeq);
		// A term (1.88.4): the word itself, underlined with dots, opens the bubble (as an abbreviation, but by the
		// keyboard and the touch too); <dfn>, its definition being the bubble beside it
		return '<span class="ibx-infotip' + (term ? ' ibx-infotip--term' : '') + '"><button type="button" class="ibx-infotip__btn" aria-label="' + esc(term ? term + ' : ' + title : title) + '" aria-describedby="' + id + '" aria-expanded="false">'
			+ (term ? '<dfn>' + esc(term) + '</dfn>' : ic('info')) + '</button>'
			+ '<span class="ibx-infotip__pop" role="tooltip" id="' + id + '" hidden><b>' + esc(title) + '</b><span>' + esc(text) + '</span></span></span>';
	}
	(() => {
		const show = (tip, on) => {
			const pop = tip.querySelector('.ibx-infotip__pop');
			const btn = tip.querySelector('.ibx-infotip__btn');
			if (!pop || !btn) {
				return;
			}
			pop.hidden = !on;
			btn.setAttribute('aria-expanded', on ? 'true' : 'false');
			if (on) {
				// Kept inside the window: aligned on the right when the icon is near the right edge
				const r = btn.getBoundingClientRect();
				tip.classList.toggle('is-end', r.left > window.innerWidth - 300);
				// A bubble inside a box that scrolls (tiles of the attachments, 1.165.1) floats over the page, above
				// its word when there is room, so that the box never cuts it
				if (tip.classList.contains('ibx-infotip--float')) {
					const p = pop.getBoundingClientRect();
					const top = r.top - p.height - 6 >= 8 ? r.top - p.height - 6 : r.bottom + 6;
					pop.style.top = Math.round(top) + 'px';
					pop.style.left = Math.round(Math.max(8, Math.min(r.left - 8, window.innerWidth - p.width - 8))) + 'px';
				}
			}
		};
		const closeAll = except => document.querySelectorAll('.ibx-infotip').forEach(t => {
			if (t !== except) {
				show(t, false);
			}
		});
		document.addEventListener('pointerover', e => {
			const tip = e.target.closest && e.target.closest('.ibx-infotip');
			if (tip && e.pointerType !== 'touch') {
				closeAll(tip);
				show(tip, true);
			}
		});
		document.addEventListener('pointerout', e => {
			const tip = e.target.closest && e.target.closest('.ibx-infotip');
			if (tip && !(e.relatedTarget && tip.contains(e.relatedTarget)) && !tip.classList.contains('is-pinned')) {
				show(tip, false);
			}
		});
		document.addEventListener('focusin', e => {
			const tip = e.target.closest && e.target.closest('.ibx-infotip');
			closeAll(tip);
			if (tip) {
				show(tip, true);
			}
		});
		document.addEventListener('click', e => {
			const btn = e.target.closest && e.target.closest('.ibx-infotip__btn');
			if (!btn) {
				document.querySelectorAll('.ibx-infotip.is-pinned').forEach(t => t.classList.remove('is-pinned'));
				closeAll(null);
				return;
			}
			const tip = btn.closest('.ibx-infotip');
			const on = !tip.classList.contains('is-pinned');
			tip.classList.toggle('is-pinned', on);
			closeAll(tip);
			show(tip, on);
		});
		document.addEventListener('keydown', e => {
			if (e.key === 'Escape' && document.querySelector('.ibx-infotip__pop:not([hidden])')) {
				document.querySelectorAll('.ibx-infotip.is-pinned').forEach(t => t.classList.remove('is-pinned'));
				closeAll(null);
			}
		});
	})();

	// ---------- Tooltips ----------
	/**
	 * Tooltips of inbox (css/inbox.css, .ibx-tooltip: the look of the dark tooltips of Dolibarr 24, kept in inbox so
	 * that a change of the theme of Dolibarr never changes them), in measured places only:
	 * - bars of icons (bulk bar, actions of the mail read, heads of the panes) and the context menus: the bubble
	 *   comes at once, the icon alone does not say enough;
	 * - everywhere else (folders, rows of the list, rail) the native title stays: it comes with a delay and does not
	 *   hide what the pointer crosses;
	 * - names of the attachments of a writing: the chip cuts the name, the bubble gives it whole;
	 * - line « Assigned to » of the mail read: « Assign me » tells its Space shortcut;
	 * - icons of the jumps of an event of the agenda panel (its piece, its mail): kind and ref of the piece;
 * - a button that opens a menu: no bubble while its menu is open (aria-expanded), and none at all on the « ⋯ »
	 *   buttons (no title: their dots say it).
	 * The title moves to data-title at the first hover or focus, with the side that keeps the bubble inside the
	 * window. An element drawing its own ::before or ::after keeps the native title.
	 */
	function tooltips() {
		const SIDES = ['ibx-tooltip--top', 'ibx-tooltip--bottom', 'ibx-tooltip--left', 'ibx-tooltip--right'];
		const drawsItself = el => {
			if (el.classList.contains('ibx-tooltip')) {
				return false;
			}
			const b = getComputedStyle(el, '::before').content;
			const a = getComputedStyle(el, '::after').content;
			return (b && b !== 'none' && b !== 'normal') || (a && a !== 'none' && a !== 'normal');
		};
		const init = el => {
			const title = el.getAttribute('title');
			if (title) {
				if (drawsItself(el)) {
					return;
				}
				el.setAttribute('data-title', title);
				if (!el.hasAttribute('aria-label')) {
					el.setAttribute('aria-label', title);
				}
				el.removeAttribute('title');
			}
			if (!el.hasAttribute('data-title')) {
				return;
			}
			// Side of the bubble: above by default, below at the top of the window, aside near the edges
			const r = el.getBoundingClientRect();
			// Actions of the mail read: always below, a bubble beside would cover the next icons; near the right
			// edge it is aligned on the right of the button (never out of the window)
			// Narrow screens (1.100.1): the heads of the panes are under the top bar of the application, a bubble above
			// would go under it; the bar of the actions of the mail (row of the back arrow) too
			const below = !!el.closest('.ibx-readhead__actions, .ibx-panebar')
				|| (window.matchMedia('(max-width: 63.9375rem)').matches && !!el.closest('.ibx-pane__head'));
			let side = below || r.top < 56 ? 'ibx-tooltip--bottom' : 'ibx-tooltip--top';
			if (!below && r.right > window.innerWidth - 110) {
				side = 'ibx-tooltip--left';
			} else if (!below && r.left < 110) {
				side = 'ibx-tooltip--right';
			}
			el.classList.remove(...SIDES);
			el.classList.toggle('ibx-tooltip--end', below && r.right > window.innerWidth - 110);
			// Icons of an event of the agenda panel (1.171.0): the panel cuts what goes out of it, and a bubble aside
			// is wider than it; below, ending at the right of the button, on several lines when needed
			const agenda = !!el.closest('.ibx-agenda__jumps');
			el.classList.toggle('ibx-tooltip--wrap', agenda);
			if (agenda) {
				side = 'ibx-tooltip--bottom';
				el.classList.add('ibx-tooltip--end');
			}
			// Name of an attachment of a writing (full name, the chip cuts it): above, on the side of the chip
			// that leaves room inside the window of the writing, which scrolls and would cut a centered bubble
			const att = el.closest('.ibx-compose__atts');
			if (att) {
				const box = att.getBoundingClientRect();
				side = 'ibx-tooltip--top';
				el.classList.add('ibx-tooltip--att');
				el.classList.toggle('ibx-tooltip--end', r.left + r.width / 2 > box.left + box.width / 2);
			}
			// Line « Assigned to » (1.166.2): its buttons are near the left edge of the reading pane, which cuts a
			// centered bubble; above, starting at the left of the button
			el.classList.toggle('ibx-tooltip--start', !att && !!el.closest('.ibx-assignline'));
			if (el.classList.contains('ibx-tooltip--start')) {
				side = 'ibx-tooltip--top';
			}
			// First hover (1.166.2): the bubble is born under the pointer, already in its shown state, so without its
			// delay; it is created hidden first, then let free, and its transition (with the delay) runs
			const fresh = !el.classList.contains('ibx-tooltip');
			if (fresh) {
				el.classList.add('ibx-tooltip--arming');
			}
			el.classList.add('ibx-tooltip', side);
			if (fresh) {
				void getComputedStyle(el, '::after').opacity; // style computed in its hidden state
				el.classList.remove('ibx-tooltip--arming');
			}
		};
		const target = e => {
			const el = e.target && e.target.closest ? e.target.closest('button[title], a[title], [role="button"][title], button[data-title], a[data-title], .ibx-compose__attname[title], .ibx-compose__attname[data-title]') : null;
			return el && el.closest('.ibx-bulkbar, .ibx-readhead__actions, .ibx-pane__head, .ibx-menu, .ibx-compose__atts, .ibx-assignline, .ibx-agenda__jumps') ? el : null;
		};
		['pointerover', 'focusin'].forEach(ev => document.addEventListener(ev, e => {
			if (e.pointerType === 'touch') {
				return;
			}
			const el = target(e);
			if (el) {
				init(el);
			}
		}, true));
	}

	async function start() {
		try {
			// The langs tool reads the language when its file loads, before the values of the page: set it here
			await Dolibarr.tools.langs.setLocale(ctx('MAIN_LANG_DEFAULT', 'en_US'), true);
			// The langs tool keeps the translations in the browser until Dolibarr itself changes version: after an
			// update of inbox, its new texts would show their keys. Cache cleared when the language file changed.
			const stamp = ctx('INBOX_LANG_STAMP', '') + '|' + ctx('DOL_LANG_INTERFACE_URL', '');
			let known = '';
			try {
				known = localStorage.getItem(scope('inbox-lang-stamp')) || '';
			} catch (e) {
				known = '';
			}
			if (stamp && stamp !== known && Dolibarr.tools.langs.clearCache) {
				await Dolibarr.tools.langs.clearCache(true);
				try {
					localStorage.setItem(scope('inbox-lang-stamp'), stamp);
				} catch (e) {
					// private window: cleared again next time, harmless
				}
			}
			await Dolibarr.tools.langs.load('inbox@inbox');
			// Searchable lists (tool combo, js/dolibarr-combo.js or the core): their words in the language of the user
			if (Dolibarr.tools.combo) {
				Dolibarr.tools.combo.labels({ search: t('InboxComboSearch'), none: t('InboxComboNone'), noResult: t('InboxComboNoResult'), typeMore: t('InboxComboTypeMore'),
					moreChosen: t('InboxComboMoreChosen'), minChars: t('InboxComboMinChars'), searching: t('InboxComboSearching'), clear: t('InboxComboClear'), remove: t('InboxComboRemove') });
			}
		} catch (e) {
			// Keys shown as they are: the application still works
		}
		applyDisplay(ctxJson('INBOX_PARAMS_JSON', {}));
		tooltips();
		Dolibarr.executeHook('inbox:app:init', { inbox });
		if (popup) {
			// A writing alone (1.148.0): js/inbox-compose.js opens it on inbox:app:popup
			document.documentElement.classList.add('ibx-html--popup');
			$('#ibx-app').removeAttribute('data-loading');
			window.addEventListener('pagehide', () => rememberWindow(popup));
			Dolibarr.executeHook('inbox:app:popup', { inbox, kind: popup, params: new URLSearchParams(location.search) });
			return;
		}
		renderRail();
		$('#ibx-app').removeAttribute('data-loading');
		window.addEventListener('hashchange', () => router.render());
		router.render();
		updatePendingBar();
		Dolibarr.executeHook('inbox:app:ready', { inbox });
	}
	// Deferred scripts run while readyState is "interactive", before DOMContentLoaded: wait for it so that the
	// spaces of the other scripts (inbox-settings.js, other modules) are registered before the rail is built
	if (document.readyState === 'complete') {
		start();
	} else {
		document.addEventListener('DOMContentLoaded', start);
	}
})();
