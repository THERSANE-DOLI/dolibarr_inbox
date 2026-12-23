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
 * Common out of office (1.187.0): written once in Settings, answered by several mailboxes. The list, the form with the
 * mailboxes, the check before turning on, then the state of each mailbox: the browser asks the server to write them
 * one by one, the scheduled job does the rest when the page is closed. Also the part shown in the tab Out of office of
 * a mailbox and the line of the banner of the Mail space.
 */
(function () {
	'use strict';

	const I = Dolibarr.tools.inbox;
	const { html, raw, t, ic, api, post, toast, dialog, confirmDialog, $, $$ } = I;
	const skeleton = lines => I.settingsUi.skeleton(lines);
	const errorBox = (err, retry) => I.settingsUi.errorBox(err, retry);
	/** Icon of the application, as HTML for html`` */
	const icon = (name, cls) => raw(ic(name, cls));
	/** A boolean attribute (checked, disabled...) when cond is true */
	const attr = (cond, name) => (cond ? raw(' ' + name) : '');
	const ROUTE = '#/settings/commonaway';
	/** Mailboxes shown before the search field is offered */
	const SEARCH_FROM = 8;
	/** Between two languages in the answer: InboxCommonAway::TEXT_SEPARATOR */
	const TEXT_SEPARATOR = '\n\n----------\n\n';
	/** The unlocked protected mailboxes looked at again after this time (ms) */
	const UNLOCKED_EVERY = 600000;

	const day = (d, long) => (d ? new Date(d + 'T12:00:00').toLocaleDateString(I.locale(), long ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } : { day: 'numeric', month: 'long' }) : '?');
	const boxName = a => a.label || a.email;
	const changed = () => Dolibarr.executeHook('inbox:away:changed', {});

	/** draft, planned, running, over, off: in words, never the colour alone */
	function phaseBadge(x) {
		const cls = { planned: 'warning', running: 'ok' }[x.phase] || '';
		return html`<span class="ibx-status${cls && ' ibx-status--' + cls}">${t('InboxCommonAwayPhase_' + x.phase)}</span>`;
	}

	/** State of a mailbox; « still »: its server holds an answer that should no longer be there */
	function stateBadge(a) {
		if (a.still) {
			return html`<span class="ibx-status ibx-status--error">${t('InboxCommonAwayStill')}</span>`;
		}
		const cls = { ok: 'ok', pending: 'warning', foreign: 'warning', nodate: 'warning', protected: 'warning', nosieve: 'warning', error: 'error' }[a.state] || '';
		return html`<span class="ibx-status${cls && ' ibx-status--' + cls}">${t('InboxCommonAwayState_' + a.state)}</span>`;
	}

	// ---------- List ----------
	async function render(main, parts, page) {
		if (!I.rights().common_away) {
			I.go('#/settings/accounts');
			return;
		}
		if (parts && parts[0]) {
			renderOne(main, parts[0] === 'new' || parts[0] === 'copy' ? 0 : +parts[0], parts[0] === 'copy' ? +parts[1] : 0);
			return;
		}
		main.onclick = null;
		main.innerHTML = skeleton();
		let r;
		try {
			r = await api('commonaway', 'list', { page: page || 0 });
		} catch (err) {
			main.replaceChildren(errorBox(err, () => render(main, parts, page)));
			return;
		}
		const pages = Math.max(1, Math.ceil(r.total / r.per_page));
		const row = x => html`<tr>
			<td data-label="${t('InboxCommonAwayLabel')}"><a href="${ROUTE}/${x.id}"><b>${x.label}</b></a></td>
			<td data-label="${t('InboxAwayPeriod')}">${x.from || x.to ? t('InboxCommonAwayDates', day(x.from), day(x.to)) : '-'}</td>
			<td data-label="${t('InboxNavAccounts')}">${x.phase === 'planned' || x.phase === 'running' ? t('InboxCommonAwayReady', x.ready, x.accounts) : x.accounts}
				${x.still > 0 && html`<div><span class="ibx-status ibx-status--error">${t('InboxCommonAwayStillCount', x.still)}</span></div>`}</td>
			<td data-label="${t('InboxCommonAwayStatus')}">${phaseBadge(x)}</td></tr>`;
		main.innerHTML = html`<div class="ibx-page"><div class="ibx-page__head"><h1 class="ibx-page__title">${t('InboxNavCommonAway')}</h1>
				<a class="ibx-btn ibx-btn--primary" href="${ROUTE}/new">${icon('plus')} ${t('InboxCommonAwayNew')}</a></div>
			<p class="ibx-page__intro">${t('InboxCommonAwayHelp')}</p>
			${r.items.length ? html`<table class="ibx-table"><thead><tr><th>${t('InboxCommonAwayLabel')}</th><th>${t('InboxAwayPeriod')}</th><th>${t('InboxNavAccounts')}</th><th>${t('InboxCommonAwayStatus')}</th></tr></thead>
				<tbody>${r.items.map(row)}</tbody></table>`
				: html`<div class="ibx-empty" style="height:auto">${icon('agenda', 'ibx-empty__icon')}<div class="ibx-empty__title">${t('InboxCommonAwayNone')}</div><div>${t('InboxCommonAwayNoneHelp')}</div></div>`}
			${pages > 1 && html`<div class="ibx-dompager"><button type="button" class="ibx-btn ibx-btn--sm ibx-js-caprev"${attr(!r.page, 'disabled')}>${icon('chevron-left')} ${t('InboxDomainsPrev')}</button>
				<span class="ibx-muted">${t('InboxDomainsPage', r.page + 1, pages)}</span>
				<button type="button" class="ibx-btn ibx-btn--sm ibx-js-canext"${attr(r.page + 1 >= pages, 'disabled')}>${t('InboxDomainsNext')} ${icon('chevron-right')}</button></div>`}
			</div>`;
		if (pages > 1) {
			$('.ibx-js-caprev', main).addEventListener('click', () => render(main, parts, r.page - 1));
			$('.ibx-js-canext', main).addEventListener('click', () => render(main, parts, r.page + 1));
		}
	}

	// ---------- One: form, mailboxes, states ----------
	/** @param {number} from Copied from this one: message and mailboxes taken, dates to give, nothing saved yet */
	async function renderOne(main, id, from) {
		main.onclick = null;
		main.innerHTML = skeleton();
		let r;
		try {
			r = await api('commonaway', 'get', { id });
			if (from) {
				const old = await api('commonaway', 'get', { id: from });
				const inside = new Set(old.accounts.filter(a => a.in).map(a => a.id));
				r.copy = Object.assign({}, old.away, { id: 0, from: '', to: '', status: 0, phase: 'draft' });
				r.accounts.forEach(a => {
					a.in = inside.has(a.id) && !a.blocked;
				});
			}
		} catch (err) {
			main.replaceChildren(errorBox(err, () => renderOne(main, id, from)));
			return;
		}
		paint(main, r);
		// The page was closed before the end last time: goes on
		if (toWrite(r).some(a => a.state === 'pending')) {
			applyAll(main, r, toWrite(r).filter(a => a.state === 'pending'));
		}
	}

	/** Mailboxes whose server does not hold what it should */
	const toWrite = r => r.accounts.filter(a => a.still || (a.state && a.state !== 'ok'));

	/** One mailbox to pick: greyed with its reason when it cannot answer */
	function pickRow(a, r) {
		const off = a.left || (a.blocked && !a.in);
		const why = a.left ? t('InboxCommonAwayLeft') : (a.blocked ? t('InboxCommonAwayWhy_' + a.blocked) : '');
		// Its own out of office answers first on the common days
		const own = a.own && a.own.to >= r.today;
		return html`<li data-box="${(boxName(a) + ' ' + a.email + ' ' + a.owner).toLowerCase()}"><label class="ibx-check ibx-capick__box${off && ' is-disabled'}">
			<input type="checkbox" name="box" value="${a.id}" data-type="${a.type}"${attr(a.in || (!r.away && !r.copy && a.type === 'shared' && !off), 'checked')}${attr(off, 'disabled')}>
			<span><b>${boxName(a)}</b>${a.label && a.label !== a.email && html` <span class="ibx-muted">${a.email}</span>`}
				${a.type === 'personal' && a.owner && html`<span class="ibx-muted"> · ${a.owner}</span>`}
				${why && html`<span class="ibx-capick__why">${icon('info')} ${why}</span>`}
				${a.protected && !why && html`<span class="ibx-capick__why">${icon('info')} ${t('InboxCommonAwayProtectedNote')}</span>`}
				${own && html`<span class="ibx-capick__why">${t('InboxCommonAwayOwn', day(a.own.from), day(a.own.to))}</span>`}</span></label></li>`;
	}

	/** A language of the message; the list of languages only from two of them */
	function textBlock(r, lang, extra) {
		const id = extra ? 'caText' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) : 'caText';
		return html`<div class="ibx-calang ibx-js-calang"><div class="ibx-calang__head">
			<select class="ibx-field ibx-field--medium" data-combo name="textlang" aria-label="${t('InboxCommonAwayTextLang')}">${Object.keys(r.languages).map(k => html`<option value="${k}"${attr(k === lang, 'selected')}>${r.languages[k]}</option>`)}</select>
			${extra && html`<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--ghost ibx-js-calangdel">${icon('delete')} ${t('InboxCommonAwayTextDel')}</button>`}</div>
			${raw(I.settingsUi.awayFieldHtml(id))}</div>`;
	}
	/** The subject as the sender gets it: « Re: » and the one of the mail when none is typed */
	const sampleSubject = v => (v.subject ? v.subject + ' : ' : 'Re: ') + t('InboxCommonAwaySampleSubject');
	/** The answer as the sender gets it, a plain text (InboxCommonAway::fullText) */
	function fullText(r, v) {
		const list = [{ lang: v.lang, text: v.text }].concat(v.texts).filter(y => y.text.trim());
		return list.length < 2 ? v.text : list.map(y => r.languages[y.lang] + '\n\n' + y.text.trim()).join(TEXT_SEPARATOR);
	}

	function paint(main, r) {
		(main._awayFields || []).forEach(f => f.destroy());
		main._awayFields = [];
		const x = r.away || r.copy || { id: 0, label: '', from: '', to: '', subject: t('InboxAwaySubjectDefault'), text: '', lang: r.lang, texts: [], days: 1, status: 0, phase: 'draft' };
		const on = x.status === 1 && x.phase !== 'over';
		const groups = [['shared', 'InboxCommonAwayShared'], ['personal', 'InboxCommonAwayPersonal']].map(([type, key]) => [type, key, r.accounts.filter(a => a.type === type)]).filter(g => g[2].length);
		main.innerHTML = html`<div class="ibx-page"><div class="ibx-page__head"><a class="ibx-page__back" href="${ROUTE}">${icon('chevron-left')} ${t('InboxNavCommonAway')}</a></div>
			<div class="ibx-page__head ibx-cahead"><h1 class="ibx-page__title">${x.label || t('InboxCommonAwayNew')}</h1>${x.id > 0 && phaseBadge(x)}
				${x.id > 0 && html`<a class="ibx-btn" href="${ROUTE}/copy/${x.id}">${icon('copy')} ${t('InboxCommonAwayCopy')}</a>`}
				${on && html`<button type="button" class="ibx-btn ibx-btn--danger ibx-js-caoff">${t('InboxCommonAwayTurnOff')}</button>`}</div>
			<div class="ibx-js-castates">${statesHtml(r)}</div>
			${r.copy && html`<div class="ibx-notice ibx-notice--info" role="status">${icon('info')}<div class="ibx-notice__text">${t('InboxCommonAwayCopied')}</div></div>`}
			<form class="ibx-js-caform" novalidate>
			<section class="ibx-section"><h2 class="ibx-section__title">${t('InboxAwayText')}</h2><div class="ibx-form">
				<div class="ibx-formrow"><label class="ibx-formrow__label" for="caLabel">${t('InboxCommonAwayLabel')}</label><div><input class="ibx-field" id="caLabel" name="label" maxlength="128" autocomplete="off" placeholder="${t('InboxCommonAwayLabelExample')}" value="${x.label}">
					<div class="ibx-formrow__help">${t('InboxCommonAwayLabelHelp')}</div></div></div>
				<div class="ibx-formrow"><span class="ibx-formrow__label">${t('InboxAwayPeriod')}</span><div><div class="ibx-dates"><label>${t('InboxAwayFrom')} <input class="ibx-field" style="width:auto" type="date" name="from" value="${x.from}"></label>
					<label>${t('InboxAwayTo')} <input class="ibx-field" style="width:auto" type="date" name="to" min="${r.today}" value="${x.to}"></label></div>
					<div class="ibx-formrow__help">${t('InboxCommonAwayPeriodHelp')}</div></div></div>
				<div class="ibx-formrow"><label class="ibx-formrow__label" for="caSubject">${t('InboxAwaySubject')}</label><div><input class="ibx-field" id="caSubject" name="subject" maxlength="200" autocomplete="off" placeholder="${t('InboxAwaySubjectRe')}" value="${x.subject}">
					<div class="ibx-formrow__help">${t('InboxAwaySubjectHelp')}</div></div></div>
				<div class="ibx-formrow"><span class="ibx-formrow__label">${t('InboxAwayText')}</span><div><div class="ibx-js-calangs">${textBlock(r, x.lang || r.lang, false)}${x.texts.map(y => textBlock(r, y.lang, true))}</div>
					<button type="button" class="ibx-btn ibx-btn--sm ibx-js-calangadd">${icon('plus')} ${t('InboxCommonAwayTextAdd')}</button>
					<div class="ibx-formrow__help">${t('InboxCommonAwayTextHelp')}</div></div></div>
				<div class="ibx-formrow"><label class="ibx-formrow__label" for="caDays">${t('InboxAwayDays')}</label><div><div class="ibx-inline">${t('InboxAwayDaysBefore')} <input class="ibx-field ibx-field--narrow" type="number" min="1" max="30" inputmode="numeric" id="caDays" name="days" value="${x.days}" style="width:4rem;margin:0 .375rem"> ${t('InboxAwayDaysAfter')}</div>
					<div class="ibx-formrow__help">${t('InboxCommonAwayDaysHelp')}</div></div></div></div></section>
			<section class="ibx-section"><h2 class="ibx-section__title">${t('InboxNavAccounts')} <span class="ibx-muted ibx-js-cacount"></span></h2>
				<p class="ibx-section__help">${t('InboxCommonAwayBoxesHelp')}</p>
				${r.accounts.length > SEARCH_FROM && html`<div class="ibx-formrow"><input class="ibx-field ibx-field--medium ibx-js-cafilter" type="search" placeholder="${t('InboxCommonAwayFilter')}" aria-label="${t('InboxCommonAwayFilter')}" spellcheck="false"></div>`}
				${groups.map(([type, key, list]) => html`<fieldset class="ibx-capick"><legend>${t(key)} <button type="button" class="ibx-linkbtn" data-all="${type}"></button></legend><ul>${list.map(a => pickRow(a, r))}</ul></fieldset>`)}
				${!r.accounts.length && html`<p class="ibx-muted">${t('InboxNoAccount')}</p>`}</section></form>
			<div class="ibx-formfoot">${x.id > 0 && !on && html`<button type="button" class="ibx-btn ibx-btn--ghost ibx-js-cadel">${icon('delete')} ${t('InboxDelete')}</button>`}
				<span class="ibx-formfoot__spacer"></span>
				${!on && x.phase !== 'over' && html`<button type="button" class="ibx-btn ibx-js-casave">${t('InboxCommonAwaySaveDraft')}</button>`}
				<button type="button" class="ibx-btn ibx-btn--primary ibx-js-cacheck">${t(on ? 'InboxCommonAwayCheckSave' : 'InboxCommonAwayCheck')}</button></div></div>`;
		bind(main, r, x);
	}

	/** Above the form once turned on: how many are ready, and by name those that are not */
	function statesHtml(r) {
		const x = r.away;
		if (!x) {
			return '';
		}
		const wanted = r.accounts.filter(a => a.state);
		const ko = toWrite(r);
		if (!wanted.length && !ko.length) {
			return '';
		}
		const ready = wanted.filter(a => a.state === 'ok').length;
		const waiting = ko.length > 0 && ko.every(a => !a.still && a.state === 'pending');
		const help = a => (a.still ? t(a.protected ? 'InboxCommonAwayStillProtected' : 'InboxCommonAwayStillHelp') : t('InboxCommonAwayStateHelp_' + a.state)) + (a.error && a.state !== 'pending' ? ' (' + a.error + ')' : '');
		return html`<div class="ibx-notice ibx-notice--${ko.length ? (waiting ? 'info' : 'warning') : 'success'}" role="status">${icon(ko.length ? (waiting ? 'info' : 'warning') : 'check')}<div class="ibx-notice__text">
			${wanted.length > 0 && html`<b>${t('InboxCommonAwayReady', ready, wanted.length)}</b>`}
			${ko.length > 0 && html`<ul class="ibx-notice__list">${ko.map(a => html`<li><b>${boxName(a)}</b> ${stateBadge(a)} <span class="ibx-muted">${help(a)}</span>
				${a.protected && a.mine && I.protect.isLocked(a.id) && html` <button type="button" class="ibx-linkbtn" data-unlock="${a.id}">${t('InboxProtectUnlock')}</button>`}
				${!a.still && a.state === 'foreign' && html` <a href="#/settings/accounts/${a.id}/rules">${t('InboxRulesPanelSee')}</a>`}</li>`)}</ul>
				<button type="button" class="ibx-btn ibx-btn--sm ibx-js-caretry">${t('InboxRetry')}</button>`}</div></div>`;
	}

	function bind(main, r, x) {
		const form = $('.ibx-js-caform', main);
		const boxes = () => $$('[name="box"]', form);
		const count = () => {
			const n = boxes().filter(b => b.checked).length;
			$('.ibx-js-cacount', main).textContent = '(' + n + ')';
			$$('[data-all]', form).forEach(b => {
				const list = boxes().filter(y => y.dataset.type === b.dataset.all && !y.disabled);
				b.hidden = !list.length;
				b.textContent = t(list.length && list.every(y => y.checked) ? 'InboxCommonAwayNoneOf' : 'InboxCommonAwayAllOf');
			});
		};
		count();
		// Languages of the message
		const blocks = () => $$('.ibx-js-calang', form);
		const add = $('.ibx-js-calangadd', form);
		// Seen as the first mailbox picked sends it
		const sample = () => +(boxes().find(b => b.checked) || boxes()[0] || { value: 0 }).value;
		const live = (block, text, isHtml) => {
			block._field = I.settingsUi.awayField($('.ibx-js-awayfield', block), text, isHtml, y => post('commonaway', 'preview', { account: sample(), text: y }));
			main._awayFields.push(block._field);
		};
		blocks().forEach((b, i) => live(b, i ? x.texts[i - 1].text : x.text, !!x.html));
		const langs = () => {
			const n = blocks().length;
			$('.ibx-js-calangs', form).classList.toggle('is-several', n > 1);
			add.hidden = n > r.max_texts;
		};
		langs();
		add.addEventListener('click', () => {
			const used = blocks().map(b => $('[name="textlang"]', b).value);
			// The most useful first: English, else the first one not used yet
			const next = used.includes('en') ? Object.keys(r.languages).find(k => !used.includes(k)) : 'en';
			$('.ibx-js-calangs', form).insertAdjacentHTML('beforeend', textBlock(r, next, true).toString());
			langs();
			live(blocks().pop(), '', true);
			$('[name="textlang"]', blocks().pop()).focus();
		});
		form.addEventListener('click', e => {
			const del = e.target.closest('.ibx-js-calangdel');
			if (del) {
				const block = del.closest('.ibx-js-calang');
				block._field.destroy();
				block.remove();
				langs();
				add.focus();
			}
		});
		form.addEventListener('submit', e => e.preventDefault());
		form.addEventListener('change', count);
		form.addEventListener('click', e => {
			const all = e.target.closest('[data-all]');
			if (all) {
				const list = boxes().filter(y => y.dataset.type === all.dataset.all && !y.disabled);
				const check = !list.every(y => y.checked);
				list.forEach(y => {
					y.checked = check;
				});
				count();
			}
		});
		const filter = $('.ibx-js-cafilter', main);
		if (filter) {
			filter.addEventListener('input', () => {
				const q = filter.value.trim().toLowerCase();
				$$('[data-box]', form).forEach(li => {
					li.hidden = !!q && !li.dataset.box.includes(q);
				});
			});
		}
		const read = () => {
			const f = form.elements;
			// HTML as soon as one editor started; plain texts when none did
			const isHtml = blocks().some(b => b._field.isHtml());
			const list = blocks().map(b => ({ lang: $('[name="textlang"]', b).value, text: isHtml ? b._field.html() : b._field.value() }));
			return { id: x.id, html: isHtml ? 1 : 0, lang: list[0].lang, texts: list.slice(1), label: f.label.value.trim(), from: f.from.value, to: f.to.value, subject: f.subject.value.trim(), text: list[0].text,
				days: Math.max(1, Math.min(30, +f.days.value || 1)), accounts: boxes().filter(b => b.checked).map(b => +b.value) };
		};
		const refuse = (key, name) => {
			toast(t(key), { error: true });
			if (name) {
				form.elements[name].focus();
			}
		};
		/** A language written twice, or left empty: said here, with the field */
		const langKo = (v, on) => {
			const all = [v.lang].concat(v.texts.map(y => y.lang));
			let i = all.findIndex((k, n) => all.indexOf(k) !== n);
			const twice = i >= 0;
			i = twice || !on ? i : all.findIndex((k, n) => n > 0 && blocks()[n]._field.isEmpty());
			if (i < 0) {
				return false;
			}
			toast(t(twice ? 'InboxCommonAwaySameLang' : 'InboxCommonAwayNoTextLang', r.languages[all[i]]), { error: true });
			blocks()[i]._field.focus();
			return true;
		};
		const send = async (action, v) => {
			const res = await post('commonaway', action, v.texts ? Object.assign({}, v, { texts: JSON.stringify(v.texts) }) : v);
			if (!x.id) {
				history.replaceState(null, '', ROUTE + '/' + res.away.id);
			}
			paint(main, res);
			return res;
		};
		const save = $('.ibx-js-casave', main);
		if (save) {
			save.addEventListener('click', async () => {
				const v = read();
				if (!v.label) {
					refuse('InboxCommonAwayNoLabel', 'label');
					return;
				}
				if (langKo(v, false)) {
					return;
				}
				save.disabled = true;
				try {
					await send('save', v);
					toast(t('InboxCommonAwayDraftSaved'));
				} catch (err) {
					save.disabled = false;
					toast(err.message, { error: true });
				}
			});
		}
		$('.ibx-js-cacheck', main).addEventListener('click', () => {
			const v = read();
			if (!v.label) {
				refuse('InboxCommonAwayNoLabel', 'label');
			} else if (!v.from || !v.to || v.to < v.from) {
				refuse('InboxAwayBadDates', 'from');
			} else if (v.to < r.today) {
				refuse('InboxCommonAwayPast', 'to');
			} else if (blocks()[0]._field.isEmpty()) {
				refuse('InboxAwayNoText');
				blocks()[0]._field.focus();
			} else if (langKo(v, true)) {
				// told
			} else if (!v.accounts.length) {
				refuse('InboxCommonAwayNoAccount');
			} else {
				check(v);
			}
		});
		const names = ids => r.accounts.filter(a => ids.includes(a.id)).map(boxName).join(', ');
		/** Nothing is written on a server before this dialog is accepted */
		const check = async v => {
			const look = account => post('commonaway', 'preview', { account, text: v.text, lang: v.lang, texts: JSON.stringify(v.texts), accounts: v.accounts });
			let p = null;
			if (v.html) {
				try {
					p = await look(0);
				} catch (err) {
					toast(err.message, { error: true });
					return;
				}
				if (p.unknown.length || p.big.length) {
					toast(p.unknown.length ? t('InboxAwayBadVars', p.unknown.map(k => '__' + k + '__').join(', ')) : t('InboxAwayTooBig') + ' (' + names(p.big) + ')', { error: true });
					return;
				}
			}
			const apart = r.accounts.filter(a => !v.accounts.includes(a.id));
			const n = v.accounts.length;
			dialog({
				title: t('InboxCommonAwayCheckTitle', v.label),
				body: html`<p><b>${t('InboxCommonAwayCheckDates', day(v.from, true), day(v.to, true))}</b></p>
					<p>${t(n > 1 ? 'InboxCommonAwayCheckBoxes' : 'InboxCommonAwayCheckBox', n)}</p>
					${p && p.nosign.length > 0 && html`<div class="ibx-notice ibx-notice--warning">${icon('warning')}<div class="ibx-notice__text">${t('InboxAwayNoSign', names(p.nosign))}</div></div>`}
					${p && p.lostsign.length > 0 && html`<div class="ibx-notice ibx-notice--warning">${icon('warning')}<div class="ibx-notice__text">${t('InboxAwayLostSign', names(p.lostsign))}</div></div>`}
					${p && n > 1 && html`<div class="ibx-formrow"><label class="ibx-formrow__label" for="caSample">${t('InboxAwaySeenFrom')}</label><div><select class="ibx-field ibx-field--medium" data-combo id="caSample">${r.accounts.filter(a => v.accounts.includes(a.id)).map(a => html`<option value="${a.id}"${attr(a.id === p.account, 'selected')}>${boxName(a)}</option>`)}</select></div></div>`}
					<div class="ibx-camail"><div><span class="ibx-muted">${t('InboxAwaySubject')}</span> ${sampleSubject(v)}</div><div class="ibx-camail__text${p && ' is-html'}">${p ? raw(I.safeHtml(p.html)) : fullText(r, v)}</div></div>
					${apart.length > 0 && html`<details><summary>${t('InboxCommonAwayApart', apart.length)}</summary><p class="ibx-muted">${apart.map(boxName).join(', ')}</p></details>`}`.toString(),
				actions: [{ label: t(x.status === 1 && x.phase !== 'over' ? 'InboxSave' : 'InboxCommonAwayTurnOn'), primary: true, run: async () => {
					try {
						const res = await send('turnon', v);
						applyAll(main, res, toWrite(res));
					} catch (err) {
						// The dialog stays open, the form keeps what was typed
						toast(err.message, { error: true });
						return false;
					}
				} }],
				onOpen: d => {
					const pick = $('#caSample', d);
					if (pick) {
						pick.addEventListener('change', async () => {
							const id = +pick.value;
							try {
								const seen = await look(id);
								if (+pick.value === id) {
									$('.ibx-camail__text', d).innerHTML = I.safeHtml(seen.html);
								}
							} catch (err) {
								toast(err.message, { error: true });
							}
						});
					}
				},
			});
		};
		const off = $('.ibx-js-caoff', main);
		if (off) {
			off.addEventListener('click', async () => {
				const n = r.accounts.filter(a => a.state).length;
				if (!await confirmDialog({ title: t('InboxCommonAwayTurnOffTitle', x.label), text: t('InboxCommonAwayTurnOffText', n), confirm: t('InboxCommonAwayTurnOff'), danger: true })) {
					return;
				}
				try {
					const res = await send('turnoff', { id: x.id });
					await applyAll(main, res, toWrite(res));
				} catch (err) {
					toast(err.message, { error: true });
				}
			});
		}
		const del = $('.ibx-js-cadel', main);
		if (del) {
			del.addEventListener('click', async () => {
				if (!await confirmDialog({ title: t('InboxCommonAwayDeleteTitle', x.label), text: t('InboxCommonAwayDeleteText'), confirm: t('InboxDelete'), danger: true })) {
					return;
				}
				try {
					await post('commonaway', 'delete', { id: x.id });
					toast(t('InboxCommonAwayDeleted'));
					I.go(ROUTE);
				} catch (err) {
					toast(err.message, { error: true });
				}
			});
		}
		bindRetry(main, r);
	}

	function bindRetry(main, r) {
		const retry = $('.ibx-js-caretry', main);
		if (retry) {
			retry.addEventListener('click', () => applyAll(main, r, toWrite(r)));
		}
		// A protected mailbox he manages: unlocked here, then written
		$$('.ibx-js-castates [data-unlock]', main).forEach(b => b.addEventListener('click', async () => {
			if (await I.protect.openLock(+b.dataset.unlock)) {
				applyAll(main, r, toWrite(r).filter(a => a.id === +b.dataset.unlock));
			}
		}));
	}

	/** The mailboxes written one after the other: a slow or broken server does not stop the others */
	async function applyAll(main, r, list) {
		const zone = $('.ibx-js-castates', main);
		if (!zone || !list.length) {
			return;
		}
		// The buttons are at the bottom of the form, the states at the top
		zone.scrollIntoView({ block: 'center' });
		let done = 0;
		for (const a of list) {
			if (!zone.isConnected) {
				// Page left: the scheduled job writes the others
				break;
			}
			zone.innerHTML = html`<div class="ibx-notice ibx-notice--info" role="status">${icon('refresh')}<div class="ibx-notice__text">${t('InboxCommonAwayWriting', done + 1, list.length, boxName(a))}
				<div><progress max="${list.length}" value="${done}"></progress></div></div></div>`;
			try {
				const res = await post('commonaway', 'apply', { id: r.away.id, account: a.id });
				r.accounts = r.accounts.map(y => (y.id === a.id ? res.account : y));
			} catch (err) {
				r.accounts = r.accounts.map(y => (y.id === a.id ? Object.assign({}, y, { state: y.still ? '' : 'error', error: err.message }) : y));
			}
			done++;
		}
		changed();
		if (!zone.isConnected) {
			return;
		}
		zone.innerHTML = statesHtml(r);
		bindRetry(main, r);
		if (!toWrite(r).length) {
			toast(t(r.away.status === 1 ? 'InboxCommonAwayDone' : 'InboxCommonAwayOffDone'));
		}
	}

	// ---------- Tab Out of office of a mailbox ----------
	/** The common ones of this mailbox: read here, a manager of the mailbox may take it out */
	function boxPart(st) {
		const list = st.common || [];
		return list.map(x => html`<div class="ibx-notice ibx-notice--${x.in ? 'info' : 'warning'}">${icon('agenda')}<div class="ibx-notice__text">
			<b>${x.label}</b> ${t('InboxCommonAwayDates', day(x.from), day(x.to))} ${x.in && !x.still ? stateBadge(x) : ''}
			${x.still ? html`<div>${t('InboxCommonAwayStillHelp')}</div>` : html`<div class="ibx-muted">${t(x.in ? 'InboxCommonAwayBoxIn' : 'InboxCommonAwayBoxOut')}</div>`}
			<details><summary>${t('InboxAwayText')}</summary><div class="ibx-camail__text${x.html ? ' is-html' : ''}">${x.html ? raw(I.safeHtml(x.full)) : x.full}</div></details>
			${x.status === 1 && html`<button type="button" class="ibx-btn ibx-btn--sm" data-common="${x.id}" data-do="${x.in ? 'leave' : 'back'}">${t(x.in ? 'InboxCommonAwayLeave' : 'InboxCommonAwayBack')}</button>`}</div></div>`).join('');
	}
	function bindBoxPart(box, account, again) {
		$$('[data-common]', box).forEach(b => b.addEventListener('click', async () => {
			b.disabled = true;
			try {
				await post('commonaway', b.dataset.do, { id: +b.dataset.common, account: account.id });
				toast(t(b.dataset.do === 'leave' ? 'InboxCommonAwayLeaveDone' : 'InboxCommonAwayBackDone'));
				changed();
				again();
			} catch (err) {
				b.disabled = false;
				toast(err.message, { error: true });
			}
		}));
	}

	// ---------- Banner of the Mail space ----------
	/** One line per common out of office, whatever the number of mailboxes */
	function banner(accounts) {
		const today = new Date().toLocaleDateString('sv-SE');
		const map = new Map();
		accounts.forEach(a => (a.common_away || []).forEach(x => {
			const e = map.get(x.id) || Object.assign({ boxes: [] }, x);
			e.boxes.push(boxName(a));
			map.set(x.id, e);
		}));
		return [...map.values()].map(x => {
			const planned = x.from > today;
			const n = x.boxes.length;
			const text = n === 1 ? t(planned ? 'InboxCommonAwayNotePlannedOne' : 'InboxCommonAwayNoteOne', x.label, x.boxes[0], day(planned ? x.from : x.to))
				: t(planned ? 'InboxCommonAwayNotePlanned' : 'InboxCommonAwayNote', x.label, n, day(planned ? x.from : x.to));
			return html`<div class="ibx-awaynote" role="status">${icon('warning')}<span>${text}</span>
				${I.rights().common_away && html`<span class="ibx-awaynote__acts"><a class="ibx-linkbtn" href="${ROUTE}/${x.id}">${t('InboxEdit')}</a></span>`}</div>`;
		}).join('');
	}

	// ---------- Protected mailboxes ----------
	/**
	 * Their password is in this session only: what the scheduled job cannot write is written now, in silence, for those
	 * the user manages. When one is unlocked, then from time to time (a common out of office turned on by a colleague)
	 */
	let known = new Set();
	let timer = 0;
	async function writeUnlocked() {
		clearTimeout(timer);
		timer = setTimeout(() => {
			if (I.isLeader() && known.size) {
				writeUnlocked();
			}
		}, UNLOCKED_EVERY);
		try {
			if ((await post('commonaway', 'unlocked', {})).written) {
				changed();
			}
		} catch (err) {
			// Next time; its state says it in the common out of office
		}
	}
	Dolibarr.on('inbox:protect:state', () => {
		const now = new Set(I.protect.boxes().filter(b => b.unlocked).map(b => b.id));
		const more = [...now].some(id => !known.has(id));
		known = now;
		if (more) {
			writeUnlocked();
		}
	});

	I.commonAway = { render, boxPart, bindBoxPart, banner };
})();
