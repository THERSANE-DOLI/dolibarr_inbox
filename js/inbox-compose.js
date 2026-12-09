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
 * Writing windows of inbox (1.16.0, interface §8): new mail, reply, reply all, reply to the list, forward
 * (inline or as an attachment), draft reopened.
 * - Floating window at the bottom right (full screen on a phone), reduced into the dock, several side by side.
 * - The server keeps the writing (token): quote, headers of the answer, files of a forward and the signature are read
 *   there, never sent by this page. The page sends what the user typed only.
 * - Draft saved on the mail server 3 s after the last change, when the window is reduced or closed, when the tab
 *   goes to the background.
 * - Dolibarr.tools.inbox.compose({mode, mail, account, to, cc, subject}) opens one; hooks inbox:compose:open and
 *   inbox:compose:beforeSend (ctx.cancel = true and ctx.reason stop the sending).
 */
(function () {
	'use strict';

	const I = Dolibarr.tools.inbox;
	const { esc, t, th, ic, post, toast, dialog, confirmDialog, $, $$ } = I;
	const SAVE_MS = 3000;
	const params = Object.assign({}, I.ctxJson('INBOX_PARAMS_JSON', {}));
	Dolibarr.on('inbox:params:changed', p => Object.assign(params, p || {}));
	const writings = [];
	let seq = 0;

	// [command, icon, label, key, kind]: kind = split (colour tools), menu (an arrow opens a menu), toggle
	const TOOLS = [
		['undo', 'undo', 'InboxFmtUndo', 'Ctrl+Z'], ['redo', 'redo', 'InboxFmtRedo', 'Ctrl+Y'], null,
		['bold', 'fmt-bold', 'InboxFmtBold', 'Ctrl+B'], ['italic', 'fmt-italic', 'InboxFmtItalic', 'Ctrl+I'], ['underline', 'fmt-underline', 'InboxFmtUnderline', 'Ctrl+U'],
		['strike', 'fmt-strike', 'InboxFmtStrike', ''], null,
		['color', 'fmt-color', 'InboxFmtColor', '', 'split'], ['background', 'fmt-bg', 'InboxFmtBackground', '', 'split'], null,
		['align', 'fmt-align-left', 'InboxFmtAlign', '', 'menu'], ['bulletList', 'fmt-bullets', 'InboxFmtBullets', ''], ['orderedList', 'fmt-numbers', 'InboxFmtNumbers', ''],
		['quote', 'fmt-quote', 'InboxFmtQuote', ''], null,
		['link', 'link', 'InboxFmtLink', 'Ctrl+K'], ['table', 'fmt-table', 'InboxFmtTable', '', 'menu'], ['clearFormat', 'fmt-clear', 'InboxFmtClear', ''], null,
		['source', 'fmt-source', 'InboxFmtSource', '', 'toggle'], null,
		// Voice typing (1.28.0) and AI of the writing (1.27.0): shown only when allowed for the mailbox of the identity
		['dictate', 'mic', 'InboxDictate', '', 'toggle'], ['ai', 'magic', 'InboxAi', '', 'toggle'],
	];
	/** A button of the toolbar: flat icon, a small arrow when it opens a menu */
	function toolButton(x) {
		if (!x) {
			return '<span class="ibx-compose__sep" aria-hidden="true"></span>';
		}
		if (x[4] === 'split') {
			return splitButton(x);
		}
		const label = esc(t(x[2]) + (x[3] ? ' (' + x[3] + ')' : ''));
		const state = x[4] === 'menu' ? ' aria-haspopup="menu" aria-expanded="false"' : (['undo', 'redo', 'clearFormat', 'link'].includes(x[0]) ? '' : ' aria-pressed="false"');
		return '<button type="button" class="ibx-tbtn' + (x[4] === 'menu' ? ' ibx-tbtn--menu' : '') + '" data-cmd="' + x[0] + '"' + state + ' title="' + label + '" aria-label="' + esc(t(x[2])) + '">'
			+ '<span class="ibx-tbtn__icon">' + ic(x[1]) + '</span>' + (x[4] === 'menu' ? ic('chevron-down', 'ibx-tbtn__caret') : '') + '</button>';
	}
	/** Colours that every mail software shows the same (inline styles), readable on white */
	const COLORS = [['#1f2328', 'InboxColorBlack'], ['#5f6368', 'InboxColorGrey'], ['#b42318', 'InboxColorRed'], ['#b54708', 'InboxColorOrange'],
		['#027a48', 'InboxColorGreen'], ['#175cd3', 'InboxColorBlue'], ['#6941c6', 'InboxColorPurple']];
	const BACKGROUNDS = [['#fef08a', 'InboxColorYellow'], ['#bbf7d0', 'InboxColorGreen'], ['#bfdbfe', 'InboxColorBlue'], ['#fecdd3', 'InboxColorPink'], ['#e5e7eb', 'InboxColorGrey']];

	const size = I.size;
	function addressText(a) {
		return a.name ? a.name + ' <' + a.email + '>' : a.email;
	}
	function validEmail(s) {
		return /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/.test(s);
	}
	/** « Name <a@b.c>, d@e.f » => [{email, name}] */
	function parseList(text) {
		const out = [];
		String(text || '').split(/[,;\n](?=(?:[^"]*"[^"]*")*[^"]*$)/).forEach(part => {
			part = part.trim();
			if (!part) {
				return;
			}
			const m = part.match(/^(.*)<([^<>]+)>\s*$/);
			out.push(m ? { email: m[2].trim().toLowerCase(), name: m[1].trim().replace(/^["']|["']$/g, '') } : { email: part.toLowerCase(), name: '' });
		});
		return out;
	}
	/** « 2 tracking pictures taken out of the quote » (1.78.0), nothing when none */
	function quoteRemovedHtml(r) {
		const parts = [];
		if (r && r.trackers) {
			parts.push(th('InboxQuoteTrackersRemoved', r.trackers));
		}
		if (r && r.images) {
			parts.push(th('InboxQuoteImagesRemoved', r.images));
		}
		return parts.length ? '<div class="ibx-compose__quotenote ibx-muted">' + ic('remote-blocked') + ' <span>' + parts.join(' ') + '</span></div>' : '';
	}

	function srcdoc(html, own) {
		// The quote holds the mail answered: same rules as the reading, no script, no remote picture (audit INBX-021);
		// a signature of the company (own) may show its remote logo
		const csp = own ? '' : '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; font-src data:">';
		return '<!doctype html><html><head><meta charset="utf-8">' + csp + '<style>html{color-scheme:light}body{margin:8px;font:13px/1.45 Arial,Helvetica,sans-serif;color:#333;background:#fff;overflow-wrap:break-word}img{max-width:100%;height:auto}blockquote{margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex}</style></head><body>' + html + '</body></html>';
	}

	// ---------- Recipients field: chips + proposals (contacts, thirdparties, users, correspondents) ----------
	function recipients(w, kind, list) {
		const row = $('[data-kind="' + kind + '"]', w.dlg);
		const box = $('.ibx-rcpt', row);
		box.addEventListener('mousedown', e => {
			// A click on the empty part of the field puts the cursor in it (never on a chip)
			if (e.target === box) {
				e.preventDefault();
				input.focus();
			}
		});
		const input = $('.ibx-rcpt__input', box);
		const sug = $('.ibx-rcpt__sug', row);
		const items = list.slice();
		let found = [];
		let active = -1;
		let timer = 0;
		let qseq = 0;
		const filled = () => {
			row.toggleAttribute('data-filled', items.length > 0 || input.value !== '');
		};
		const paint = () => {
			filled();
			$$('.ibx-chip', box).forEach(c => c.remove());
			items.forEach((a, i) => {
				const c = document.createElement('span');
				const bad = !validEmail(a.email);
				c.className = 'ibx-chip' + (bad ? ' ibx-chip--bad' : '');
				c.title = a.email + (bad ? ' · ' + t('InboxComposeBadAddressOne') : '');
				c.innerHTML = '<span class="ibx-chip__label">' + esc(a.name || a.email) + '</span><button type="button" class="ibx-chip__x" data-i="' + i + '" aria-label="' + esc(t('InboxComposeRemoveRecipient', a.email)) + '">' + ic('close') + '</button>';
				box.insertBefore(c, input);
			});
		};
		const hide = () => {
			sug.hidden = true;
			sug.innerHTML = '';
			found = [];
			active = -1;
			input.setAttribute('aria-expanded', 'false');
		};
		const add = list2 => {
			list2.forEach(a => {
				if (a.email && !items.some(x => x.email === a.email)) {
					items.push(a);
				}
			});
			paint();
			w.changed();
		};
		// The field is emptied before the add: add() tells the window, which reads the recipients again
		const commit = () => {
			const v = input.value.trim();
			input.value = '';
			hide();
			if (v) {
				add(parseList(v));
			}
		};
		const pick = f => {
			input.value = '';
			hide();
			add([{ email: f.email, name: f.name }]);
		};
		const showSug = () => {
			if (!found.length) {
				hide();
				return;
			}
			sug.innerHTML = found.map((f, i) => '<li role="option" id="' + w.id + '-' + kind + '-o' + i + '" class="ibx-rcpt__opt' + (i === active ? ' is-active' : '') + '" aria-selected="' + (i === active) + '" data-i="' + i + '">'
				+ '<span class="ibx-rcpt__name">' + esc(f.name || f.email) + '</span> <span class="ibx-muted">' + esc(f.email) + (f.detail ? ' · ' + esc(f.detail) : '') + '</span></li>').join('');
			sug.hidden = false;
			input.setAttribute('aria-expanded', 'true');
			input.setAttribute('aria-activedescendant', active >= 0 ? w.id + '-' + kind + '-o' + active : '');
		};
		const ask = async q => {
			const mine = ++qseq;
			try {
				// The context ranks the proposals (1.99.0): the writing (its mail answered) and the addresses given
				const given = [w.to, w.cc, w.bcc].filter(Boolean).flatMap(f => f.list()).map(a => a.email).concat(items.map(a => a.email));
				const res = await post('compose', 'recipients', { q, compose: w.token, given: Array.from(new Set(given)) });
				if (mine === qseq && input.value.trim() === q && (q !== '' || document.activeElement === input)) {
					found = res.items || [];
					active = found.length && q !== '' ? 0 : -1;
					showSug();
				}
			} catch (e) {
				hide();
			}
		};
		input.addEventListener('input', () => {
			filled();
			clearTimeout(timer);
			const q = input.value.trim();
			if (/[,;]$/.test(input.value)) {
				commit();
				return;
			}
			if (q.length === 1) {
				hide();
				return;
			}
			timer = setTimeout(() => ask(q), 200);
		});
		input.addEventListener('focus', () => {
			// Empty field: the contacts of the thirdparty of the mail answered or of the recipients given, if any
			if (!input.value.trim()) {
				clearTimeout(timer);
				timer = setTimeout(() => ask(''), 100);
			}
		});
		input.addEventListener('keydown', e => {
			if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && found.length) {
				e.preventDefault();
				active = (active + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length;
				showSug();
			} else if ((e.key === 'Enter' || e.key === 'Tab') && active >= 0 && found[active]) {
				e.preventDefault();
				pick(found[active]);
			} else if (e.key === 'Enter' && input.value.trim()) {
				e.preventDefault();
				commit();
			} else if (e.key === 'Escape' && !sug.hidden) {
				e.preventDefault();
				e.stopPropagation();
				hide();
			} else if (e.key === 'Backspace' && !input.value && items.length) {
				items.pop();
				paint();
				w.changed();
			}
		});
		input.addEventListener('blur', () => setTimeout(() => {
			if (document.activeElement !== input) {
				commit();
			}
		}, 150));
		input.addEventListener('paste', e => {
			const text = (e.clipboardData || window.clipboardData).getData('text');
			if (/[,;\n]/.test(text)) {
				e.preventDefault();
				add(parseList(text));
			}
		});
		sug.addEventListener('mousedown', e => {
			const o = e.target.closest('[data-i]');
			if (o) {
				e.preventDefault();
				pick(found[+o.dataset.i]);
				input.focus();
			}
		});
		box.addEventListener('click', e => {
			const x = e.target.closest('.ibx-chip__x');
			if (x) {
				items.splice(+x.dataset.i, 1);
				paint();
				w.changed();
				input.focus();
			} else if (e.target === box) {
				input.focus();
			}
		});
		paint();
		return {
			// get() turns the text typed into chips (sending); list() and peek() never touch the field being typed
			get: () => {
				commit();
				return items.slice();
			},
			add,
			list: () => items.slice(),
			peek: () => {
				const v = input.value.trim();
				return items.concat(v ? parseList(v).filter(a => a.email && !items.some(x => x.email === a.email)) : []);
			},
			count: () => items.length + (input.value.trim() ? 1 : 0),
			clear: () => {
				const old = items.splice(0, items.length);
				input.value = '';
				paint();
				return old;
			},
			mark: bad => {
				$$('.ibx-chip', box).forEach((c, i) => c.classList.toggle('ibx-chip--bad', bad.includes(items[i].email) || !validEmail(items[i].email)));
			},
			focus: () => input.focus(),
		};
	}

	// ---------- The window ----------
	function titleOf(w) {
		const s = $('.ibx-js-subject', w.dlg).value.trim();
		return s || t(w.mode === 'new' || w.mode === 'draft' ? 'InboxNewMail' : (w.mode.indexOf('forward') === 0 ? 'InboxForward' : 'InboxReply'));
	}
	function identityOf(w) {
		return w.data.identities.find(i => i.id === +$('.ibx-js-from', w.dlg).value) || w.data.identities[0];
	}
	function paintSignature(w) {
		const box = $('.ibx-js-sig', w.dlg);
		const id = identityOf(w);
		const sig = id.signature || '';
		// A signature changed for this mail is in the text: the one of the identity is not added nor offered
		const edited = !!(w.editor && w.editor.hasSignature && w.editor.hasSignature());
		w.sigEditedShown = edited;
		box.hidden = !sig.trim() || !w.signature || edited;
		$('.ibx-js-sigadd', w.dlg).hidden = !sig.trim() || w.signature || edited;
		if (!box.hidden) {
			// No « -- » (1.53.5): only the text part of the mail writes it
			$('iframe', box).srcdoc = srcdoc(sig, true);
			$('.ibx-js-signame', box).textContent = t('InboxComposeSignatureOf', id.name || id.email);
		}
		// Identity changed since: the changed signature stays (never lost), the one of the new identity offered
		const swap = $('.ibx-js-sigswap', w.dlg);
		swap.hidden = !edited || w.sigEditedFor === id.id;
		if (!swap.hidden) {
			$('.ibx-js-sigswaptext', swap).textContent = t('InboxComposeSignatureNotFollowing');
			$('.ibx-js-sigswapbtn', swap).textContent = sig.trim() ? t('InboxComposeSignatureReplaceBy', id.name || id.email) : t('InboxComposeSignatureRemoveEdited');
		}
	}
	/** The signature of the identity put in the text, to change it for this mail only (1.95.0) */
	function signatureEdit(w) {
		const id = identityOf(w);
		if (!(id.signature || '').trim() || !w.editor.setSignature) {
			return;
		}
		w.editor.setSignature(id.signature);
		w.signature = false;
		w.sigEditedFor = id.id;
		paintSignature(w);
		w.changed();
		toast(t('InboxComposeSignatureEdited'), { action: t('InboxUndo'), onAction: () => {
			w.editor.removeSignature();
			w.signature = true;
			paintSignature(w);
			w.changed();
		} });
	}
	/**
	 * Frame of the signature or of the quote at the height of its content (1.53.5): no scroll inside it, the writing
	 * scrolls as a whole. Same origin without scripts (as the reading): nothing of the content runs, the height is read
	 */
	function fitFrame(f) {
		f.addEventListener('load', () => {
			let doc;
			try {
				doc = f.contentDocument;
			} catch (e) {
				return;
			}
			if (!doc || !doc.documentElement) {
				return;
			}
			const fit = () => {
				if (!f.hidden) {
					f.style.height = Math.max(24, Math.ceil(doc.documentElement.getBoundingClientRect().height)) + 'px';
				}
			};
			fit();
			// Pictures (the logo of a signature) change the height when they arrive
			Array.from(doc.images).forEach(img => {
				if (!img.complete) {
					img.addEventListener('load', fit);
					img.addEventListener('error', fit);
				}
			});
			if (window.ResizeObserver) {
				if (f.ibxRo) {
					f.ibxRo.disconnect();
				}
				f.ibxRo = new ResizeObserver(fit);
				f.ibxRo.observe(doc.documentElement);
			}
		});
	}
	/** Name of a file cut in its middle: the end (dates of screenshots, extension) stays readable */
	function attName(name) {
		if (name.length <= 18) {
			return '<span class="ibx-ellipsis">' + esc(name) + '</span>';
		}
		return '<span class="ibx-ellipsis">' + esc(name.slice(0, -10)) + '</span><span class="ibx-compose__atttail">' + esc(name.slice(-10)) + '</span>';
	}
	/** Count and weight of the attachments: the limit shows only near it, and the encoded weight refused by some servers */
	function attSummary(w) {
		const done = w.attachments.filter(a => !a.pending);
		const pending = w.attachments.length - done.length;
		const used = done.reduce((n, a) => n + (a.size || 0), 0);
		const max = w.data.max_size || 0;
		// The sent mail is in base64: about 4/3 of the files, and many servers refuse a mail over 25 MB
		const heavy = used * 4 / 3 > 25 * 1048576;
		const near = max && used >= max * 0.75;
		const count = w.attachments.length;
		// One file already shows its weight: the total only from two, or when the weight matters
		if (count < 2 && !near && !heavy) {
			return '';
		}
		const parts = [count === 1 ? t('InboxComposeAttCountOne') : t('InboxComposeAttCount', count), near ? t('InboxComposeAttOfMax', size(used), size(max)) : size(used)];
		if (pending) {
			parts.push(t('InboxComposeAttPending', pending));
		}
		const level = max && used >= max ? ' is-full' : (near || heavy ? ' is-near' : '');
		return '<li class="ibx-compose__atttotal' + level + '">' + esc(parts.join(' · '))
			+ (heavy ? '<span class="ibx-compose__attheavy">' + ic('warning') + esc(t('InboxComposeAttHeavy')) + '</span>' : '') + '</li>';
	}
	function paintAttachments(w) {
		const box = $('.ibx-js-atts', w.dlg);
		box.hidden = !w.attachments.length;
		// Counter on the paperclip: the attachments are there even when the list is out of sight
		const badge = $('.ibx-js-attcount', w.dlg);
		if (badge) {
			badge.hidden = !w.attachments.length;
			badge.textContent = w.attachments.length;
			$('.ibx-js-attachbtn', w.dlg).title = w.attachments.length ? t('InboxComposeAttachHave', w.attachments.length) : t('InboxComposeAttach');
		}
		box.innerHTML = w.attachments.map(a => '<li class="ibx-compose__att' + (a.scan === 'infected' ? ' is-bad' : '') + (a.pending ? ' is-pending' : '') + '">' + ic(a.pending ? 'send-later' : 'attachment')
			// The name opens the file in the viewer (1.82.0): the very file that leaves with the mail, checked
			+ (a.pending || a.scan === 'infected' || !I.viewComposeFiles ? '<span class="ibx-compose__attname is-static" title="' + esc(a.name) + '">' + attName(a.name) + '</span>'
				: '<button type="button" class="ibx-compose__attname ibx-js-attview" data-id="' + esc(a.id) + '" title="' + esc(t('InboxComposeViewFile', a.name)) + '">' + attName(a.name) + '</button>')
			+ '<span class="ibx-muted ibx-compose__attsize">' + esc(a.pending ? t('InboxComposeUploading') : size(a.size)) + '</span>'
			+ (a.pending ? '' : '<button type="button" class="ibx-btn ibx-btn--icon ibx-btn--sm ibx-js-unattach" data-id="' + esc(a.id) + '" aria-label="' + esc(t('InboxComposeRemoveFile', a.name)) + '">' + ic('close') + '</button>') + '</li>').join('')
			+ attSummary(w);
	}
	function status(w, text, error) {
		const s = $('.ibx-js-status', w.dlg);
		s.textContent = text;
		s.classList.toggle('ibx-compose__status--error', !!error);
	}
	function front(w) {
		writings.forEach(x => x.dlg.classList.toggle('is-front', x === w));
	}
	function dockBox() {
		let d = $('.ibx-dock');
		if (!d) {
			d = document.createElement('div');
			d.className = 'ibx-dock';
			document.body.appendChild(d);
		}
		return d;
	}
	function minimize(w) {
		w.dlg.close();
		w.dock = document.createElement('button');
		w.dock.type = 'button';
		w.dock.className = 'ibx-dock__item ibx-dock__item--compose';
		w.dock.innerHTML = ic('compose') + '<span class="ibx-dock__label ibx-ellipsis">' + esc(titleOf(w)) + '</span>'
			+ (w.attachments.length ? '<span class="ibx-dock__atts" title="' + esc(t('InboxComposeAttachHave', w.attachments.length)) + '">' + ic('attachment') + w.attachments.length + '</span>' : '');
		w.dock.addEventListener('click', () => restore(w));
		dockBox().appendChild(w.dock);
		save(w);
	}
	function restore(w) {
		if (w.dock) {
			w.dock.remove();
			w.dock = null;
		}
		if (!w.dlg.open) {
			w.dlg.show();
		}
		front(w);
		w.editor.focus('end');
	}
	/** Windows side by side from the right; the older ones reduced when there is no room left */
	function savedSize() {
		let size = {};
		try {
			size = JSON.parse(params.compose_size || '{}') || {};
		} catch (e) {
			size = {};
		}
		return { w: +size.w || 560, h: +size.h || 576 };
	}
	function place() {
		const def = savedSize();
		const docked = writings.filter(w => w.dlg.open && !w.dlg.classList.contains('ibx-window--maximized') && !w.moved);
		let right = 16;
		// The newest on the right; an older one that has no room left goes to the dock
		docked.slice().reverse().forEach((w, i) => {
			const width = Math.min(w.width || def.w, window.innerWidth - 32);
			if (i > 0 && right + width > window.innerWidth - 64) {
				minimize(w);
				return;
			}
			w.dlg.style.width = width + 'px';
			w.dlg.style.height = Math.min(w.height || def.h, window.innerHeight - 16) + 'px';
			w.dlg.style.right = right + 'px';
			right += width + 12;
		});
	}

	/** The draft keeps the text being typed without making a chip of it; the sending (final) makes the chips */
	function data(w, final) {
		const r = k => (final ? w[k].get() : w[k].peek());
		return {
			compose: w.token,
			identity: +$('.ibx-js-from', w.dlg).value,
			to: r('to'),
			cc: r('cc'),
			bcc: r('bcc'),
			subject: $('.ibx-js-subject', w.dlg).value,
			html: w.sourceMode ? $('.ibx-compose__source', w.dlg).value : w.editor.getHtml(),
			quote: w.quote ? 1 : 0,
			signature: w.signature ? 1 : 0,
			receipt: w.receipt ? 1 : 0,
			new_thread: w.newThread && isReplyW(w) ? 1 : 0,
		};
	}

	// ---------- New conversation (1.139.0): an answer sent without the headers of an answer ----------
	/** An answer (not a forward, not a new mail), also when it comes back as a draft */
	function isReplyW(w) {
		return ['reply', 'replyall', 'replylist'].includes(w.data.source ? w.data.source.mode : w.mode);
	}
	/**
	 * Same rule as the server (InboxThreader::sameSubject): letters and digits only, one contained in the other, a
	 * reference in common, or the same numbers and a typo
	 */
	function subjectKey(v) {
		let x = String(v || '').trim();
		const prefix = /^\s*(?:re|r|tr|fw|fwd|aw|wg|sv|vs|antw|rif|rv|enc|réf|ref)\s*(?:\[\d+\]|\(\d+\))?\s*:\s*/iu;
		while (prefix.test(x)) {
			x = x.replace(prefix, '');
		}
		return x.replace(/\s+/g, ' ').trim().toLowerCase();
	}
	/** Characters in common of two texts, as similar_text() of PHP (longest common part, then each side of it) */
	function similarChars(a, b) {
		let max = 0;
		let pa = 0;
		let pb = 0;
		for (let i = 0; i < a.length; i++) {
			for (let j = 0; j < b.length; j++) {
				let k = 0;
				while (i + k < a.length && j + k < b.length && a[i + k] === b[j + k]) {
					k++;
				}
				if (k > max) {
					max = k;
					pa = i;
					pb = j;
				}
			}
		}
		return max ? max + similarChars(a.slice(0, pa), b.slice(0, pb)) + similarChars(a.slice(pa + max), b.slice(pb + max)) : 0;
	}
	function sameSubject(a, b) {
		const na = subjectKey(a);
		const nb = subjectKey(b);
		const x = na.replace(/[^\p{L}\p{N}]+/gu, '');
		const y = nb.replace(/[^\p{L}\p{N}]+/gu, '');
		if (x === '' || y === '' || x === y || x.includes(y) || y.includes(x)) {
			return true;
		}
		const refs = s => (s.match(/[\p{L}\p{N}][\p{L}\p{N}\-/]{4,}/gu) || []).filter(w => (w.match(/\d/g) || []).length >= 4);
		const rb = refs(nb);
		if (refs(na).some(r => rb.includes(r))) {
			return true;
		}
		const nums = s => [...new Set(s.match(/\d+/g) || [])].sort().join(',');
		if (nums(x) !== nums(y)) {
			return false;
		}
		return similarChars(x, y) * 2 * 100 / (x.length + y.length) >= 85;
	}
	/** Under the subject: the option offered when the subject of an answer changed, or said when it is on */
	function paintNewThread(w) {
		const box = $('.ibx-js-newthread', w.dlg);
		if (!box) {
			return;
		}
		const changed = !sameSubject(w.firstSubject, $('.ibx-js-subject', w.dlg).value);
		if (!isReplyW(w) || (!w.newThread && !changed)) {
			box.hidden = true;
			return;
		}
		box.hidden = false;
		box.innerHTML = String(w.newThread
			? I.html`${I.raw(ic('thread'))} <span>${t('InboxComposeNewThreadOn')}</span> <button type="button" class="ibx-linkbtn ibx-js-newthreadoff">${t('InboxComposeNewThreadOff')}</button>`
			: I.html`${I.raw(ic('thread'))} <span>${t('InboxComposeNewThreadAsk')}</span> <button type="button" class="ibx-linkbtn ibx-js-newthreadon">${t('InboxComposeNewThread')}</button>`);
	}
	function setNewThread(w, on) {
		w.newThread = on;
		paintNewThread(w);
		w.changed();
	}
	function hasContent(w) {
		// The default template not changed (1.118.0) is no content: such a writing closes without a draft
		const dflt = !!(w.defaultTpl && w.defaultTpl.id && untouched(w));
		const subject = $('.ibx-js-subject', w.dlg).value.trim();
		return w.to.count() + w.cc.count() + w.bcc.count() > 0 || (subject !== '' && !(dflt && w.tpl && subject === w.tpl.subject.trim()))
			|| (w.sourceMode ? $('.ibx-compose__source', w.dlg).value.trim() !== '' : !w.editor.isEmpty() && !dflt) || w.attachments.length > 0;
	}

	async function save(w, force) {
		clearTimeout(w.saveTimer);
		if (w.closed || w.sending || (!w.dirty && !force) || (!hasContent(w) && !w.data.draft && !w.saved)) {
			return;
		}
		if (w.saving) {
			w.again = true;
			return;
		}
		w.saving = true;
		w.dirty = false;
		status(w, t('InboxComposeSaving'));
		try {
			await post('compose', 'save', data(w));
			w.saved = true;
			const now = new Date();
			status(w, t('InboxComposeSaved', String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0')));
		} catch (err) {
			w.dirty = true;
			status(w, err.message, true);
		}
		w.saving = false;
		if (w.again) {
			w.again = false;
			save(w);
		}
	}

	function finish(w) {
		w.closed = true;
		dictateStop(w);
		clearTimeout(w.saveTimer);
		w.editor.destroy();
		w.dlg.remove();
		if (w.dock) {
			w.dock.remove();
		}
		writings.splice(writings.indexOf(w), 1);
		place();
		popupDone();
	}

	/** Close: the draft kept on the server when something was typed */
	async function close(w) {
		if (w.dirty && hasContent(w)) {
			await save(w, true);
		}
		const empty = !hasContent(w) && !w.data.draft;
		try {
			await post('compose', 'close', { compose: w.token, discard: empty ? 1 : 0 });
		} catch (e) {
			// Already closed elsewhere: nothing to keep
		}
		if (!empty && w.saved) {
			toast(t('InboxComposeKeptInDrafts'));
		}
		finish(w);
	}

	async function discard(w) {
		if (hasContent(w) || w.data.draft) {
			const ok = await confirmDialog({ title: t('InboxComposeDiscardTitle'), text: t('InboxComposeDiscardText'), confirm: t('InboxComposeDiscard'), danger: true });
			if (!ok) {
				return;
			}
		}
		w.closed = true;
		dictateStop(w);
		try {
			await post('compose', 'close', { compose: w.token, discard: 1 });
		} catch (e) {
			// nothing to remove
		}
		finish(w);
		toast(t('InboxComposeDiscarded'));
	}

	async function send(w, opts) {
		opts = opts || {};
		if (w.sending) {
			return;
		}
		if (w.attachments.some(a => a.pending)) {
			status(w, t('InboxComposeWaitUpload'), true);
			return;
		}
		const d = data(w, true);
		if (!d.to.length && !d.cc.length && !d.bcc.length) {
			status(w, t('InboxComposeNoRecipient'), true);
			w.to.focus();
			return;
		}
		const bad = d.to.concat(d.cc, d.bcc).filter(a => !validEmail(a.email)).map(a => a.email);
		if (bad.length) {
			status(w, t('InboxComposeBadAddress', bad.join(', ')), true);
			[w.to, w.cc, w.bcc].forEach(r => r.mark(bad));
			return;
		}
		if (!d.subject.trim()) {
			const ok = await confirmDialog({ title: t('InboxComposeNoSubjectTitle'), text: t('InboxComposeNoSubjectText'), confirm: t('InboxComposeSendAnyway') });
			if (!ok) {
				$('.ibx-js-subject', w.dlg).focus();
				return;
			}
		}
		if (!await guards(w, d)) {
			return;
		}
		d.at = opts.at || 0;
		// Protected mailbox, scheduled (1.89.0): what to do when no page is open at the date
		d.catchup = opts.catchup || '';
		d.record = $$('.ibx-js-record:checked', w.dlg).map(c => c.value);
		const ctx = { writing: { mode: w.mode, source: w.source }, data: d, cancel: false, reason: '' };
		try {
			if (Dolibarr.executeHookAwait) {
				await Dolibarr.executeHookAwait('inbox:compose:beforeSend', ctx);
			} else {
				Dolibarr.executeHook('inbox:compose:beforeSend', ctx);
			}
		} catch (e) {
			ctx.cancel = true;
			ctx.reason = e.message;
		}
		if (ctx.cancel) {
			status(w, ctx.reason || t('InboxComposeRefused'), true);
			return;
		}
		w.sending = true;
		clearTimeout(w.saveTimer);
		const btn = $('.ibx-js-send', w.dlg);
		btn.setAttribute('aria-disabled', 'true');
		status(w, t('InboxComposeSending'));
		w.dlg.setAttribute('aria-busy', 'true');
		try {
			const res = await post('compose', 'send', Object.assign({}, ctx.data, opts.force ? { force: 1 } : {}));
			if (res.conflict) {
				// A colleague answered the same mail since this writing was opened (1.77.0): nothing sent
				w.sending = false;
				btn.removeAttribute('aria-disabled');
				w.dlg.removeAttribute('aria-busy');
				status(w, '');
				paintConflict(w, res.conflict, opts);
				return;
			}
			w.closed = true;
			dictateStop(w);
			finish(w);
			if (res.live && res.scheduled) {
				// Protected mailbox (1.89.0): the mail waits in Drafts on the mail server with its date
				toast(t('InboxProtectScheduledDone', new Date(res.send_at * 1000).toLocaleString(I.locale())));
			} else if (res.queued) {
				sendBar(res);
			} else {
				sentDone(res);
				Dolibarr.executeHook('inbox:compose:sent', { message_id: res.message_id, account: res.account, mode: w.mode, source: w.source });
			}
		} catch (err) {
			w.sending = false;
			btn.removeAttribute('aria-disabled');
			w.dlg.removeAttribute('aria-busy');
			status(w, err.message + (err.data && err.data.detail ? ' (' + err.data.detail + ')' : ''), true);
			if (err.code === 'bad_address' || err.code === 'smtp_recipient') {
				[w.to, w.cc, w.bcc].forEach(r => r.mark(String(err.data.detail || err.message).toLowerCase().match(/[^\s,()<>]+@[^\s,()<>]+/g) || []));
			}
			if (err.code === 'not_found') {
				// The writing is gone from the server (another session, purge): what was typed stays here to copy
				$('.ibx-js-send', w.dlg).setAttribute('aria-disabled', 'true');
			}
		}
	}

	/** « Paul answered at 10:42 »: see his answer, or send anyway (never blocking) */
	function paintConflict(w, c, opts) {
		const box = $('.ibx-js-conflict', w.dlg);
		const when = c.date ? new Date(c.date * 1000).toLocaleTimeString(I.locale(), { hour: '2-digit', minute: '2-digit' }) : '';
		const who = c.author_name ? t(c.queued ? 'InboxComposeConflictQueued' : 'InboxComposeConflict', c.author_name, when) : t('InboxComposeConflictOther', when);
		box.innerHTML = ic('warning') + '<span>' + esc(who) + '</span>'
			+ (c.mail ? '<button type="button" class="ibx-btn ibx-btn--sm ibx-js-conflictsee">' + th('InboxComposeConflictSee') + '</button>' : '')
			+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-js-conflictsend">' + th('InboxComposeConflictSend') + '</button>';
		box.hidden = false;
		const see = $('.ibx-js-conflictsee', box);
		if (see) {
			see.addEventListener('click', () => Dolibarr.executeHook('inbox:mail:goto', { folder: c.folder, mail: c.mail }));
		}
		$('.ibx-js-conflictsend', box).addEventListener('click', () => {
			box.hidden = true;
			send(w, Object.assign({}, opts, { force: true }));
		});
		box.focus();
	}

	// ---------- Before the sending: the usual slips (1.17.0, B16, B17, B18) ----------
	/** An answer from another mailbox than the one that got the mail: said in the window, never blocking */
	function paintBoxWarning(w) {
		const box = $('.ibx-js-boxwarn', w.dlg);
		const src = w.data.source;
		const id = identityOf(w);
		const other = src && src.account && id && id.account !== src.account && src.mailbox;
		box.hidden = !other;
		if (other) {
			box.innerHTML = ic('warning') + '<span>' + esc(t('InboxComposeOtherMailbox', id.mailbox, src.mailbox)) + '</span>';
		}
	}
	/** Attachment announced but none attached; many recipients that see each other. True: send. */
	async function guards(w, d) {
		// Variables of a template still without value: listed, sending possible after confirmation
		const empty = Array.from(new Set((w.editor.variables ? w.editor.variables() : []).filter(v => v.value === '').map(v => v.key)
			.concat((d.subject.match(/__([A-Z0-9_]+)__/g) || []).map(x => x.slice(2, -2)))));
		if (empty.length) {
			const ok = await confirmDialog({ title: t('InboxVarsEmptyTitle', empty.length), text: t('InboxVarsEmptyText', empty.join(', ')), confirm: t('InboxComposeSendAnyway') });
			if (!ok) {
				w.editor.focus();
				return false;
			}
		}
		const words = String(t('InboxAttachWords')).toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
		const text = (w.sourceMode ? ($('.ibx-compose__source', w.dlg).value || '').replace(/<[^>]+>/g, ' ') : (w.editor.getText ? w.editor.getText() : '')).toLowerCase();
		if (!w.attachments.length && words.some(x => text.includes(x))) {
			const ok = await confirmDialog({ title: t('InboxGuardAttachTitle'), text: t('InboxGuardAttachText'), confirm: t('InboxComposeSendAnyway') });
			if (!ok) {
				$('.ibx-js-file', w.dlg).closest('label').focus();
				return false;
			}
		}
		const visible = d.to.length + d.cc.length;
		if (visible > 10) {
			const choice = await new Promise(resolve => {
				let done = false;
				const dlg = dialog({
					title: t('InboxGuardManyTitle', visible),
					body: '<p>' + esc(t('InboxGuardManyText', visible)) + '</p>',
					actions: [
						{ label: t('InboxGuardManyBcc'), run: () => {
							done = true;
							resolve('bcc');
						} },
						{ label: t('InboxComposeSendAnyway'), primary: true, run: () => {
							done = true;
							resolve('send');
						} },
					],
				});
				dlg.addEventListener('close', () => {
					if (!done) {
						resolve('');
					}
				});
			});
			if (!choice) {
				return false;
			}
			if (choice === 'bcc') {
				// Everyone in hidden copy, the mailbox itself as the visible recipient
				const me = identityOf(w);
				const all = w.to.clear().concat(w.cc.clear());
				w.bcc.add(all);
				w.to.add([{ email: me.email, name: me.name || '' }]);
				$('[data-kind="bcc"]', w.dlg).hidden = false;
				$('[data-show="bcc"]', w.dlg).hidden = true;
				d.to = w.to.get();
				d.cc = [];
				d.bcc = w.bcc.get();
			}
		}
		return true;
	}

	// ---------- Later: tomorrow 8:00, Monday 8:00, a date chosen ----------
	function laterMenu(w, anchor) {
		const at = (days, hour) => {
			const dt = new Date();
			dt.setDate(dt.getDate() + days);
			dt.setHours(hour, 0, 0, 0);
			return dt;
		};
		const tomorrow = at(1, 8);
		const monday = at(((8 - new Date().getDay()) % 7) || 7, 8);
		const fmt = dt => dt.toLocaleString(I.ctx('MAIN_LANG_DEFAULT', 'en_US').replace('_', '-'), { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
		popMenu(anchor, [
			{ header: t('InboxSendLater') },
			{ label: t('InboxSendTomorrow', fmt(tomorrow)), icon: 'send-later', run: () => sendAt(w, Math.floor(tomorrow.getTime() / 1000)) },
			{ label: t('InboxSendMonday', fmt(monday)), icon: 'send-later', run: () => sendAt(w, Math.floor(monday.getTime() / 1000)) },
			{ label: t('InboxSendChoose'), icon: 'agenda', run: () => chooseDate(w) },
		]);
	}
	function chooseDate(w) {
		const pad = n => String(n).padStart(2, '0');
		const local = dt => dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate()) + 'T' + pad(dt.getHours()) + ':' + pad(dt.getMinutes());
		const min = new Date(Date.now() + 5 * 60000);
		const start = new Date(Date.now() + 3600000);
		start.setMinutes(0, 0, 0);
		dialog({
			title: t('InboxSendChoose'),
			body: '<label class="ibx-formrow__label" for="ibx-send-at">' + th('InboxSendAt') + '</label><input type="datetime-local" class="ibx-field" id="ibx-send-at" min="' + local(min) + '" value="' + local(start) + '">',
			actions: [{ label: t('InboxSendSchedule'), primary: true, run: d => {
				const v = $('#ibx-send-at', d).value;
				const dt = v ? new Date(v) : null;
				if (!dt || isNaN(dt.getTime()) || dt.getTime() < Date.now() + 60000) {
					$('#ibx-send-at', d).focus();
					return false;
				}
				sendAt(w, Math.floor(dt.getTime() / 1000));
			} }],
			onOpen: d => $('#ibx-send-at', d).focus(),
		});
	}
	/**
	 * Send at a date. A protected mailbox (1.89.0, analyse-boites-protegees §7.2): the server alone cannot send, the
	 * mail leaves only if a page of Dolibarr is open at the date; told first, with what to do otherwise (ask by
	 * default: a mail sent days later may do more harm than good)
	 */
	function sendAt(w, at) {
		const acc = identityOf(w).account;
		if (!I.protect || !I.protect.byId(acc)) {
			send(w, { at });
			return;
		}
		dialog({
			title: t('InboxSendLater'),
			body: '<div class="ibx-notice ibx-notice--info">' + ic('lock') + '<div class="ibx-notice__text">' + th('InboxProtectScheduleWarning') + '</div></div>'
				+ '<fieldset class="ibx-fieldset"><legend>' + th('InboxProtectCatchupLegend') + '</legend>'
				+ '<label class="ibx-check"><input type="radio" name="ibx-catchup" value="ask" checked> ' + th('InboxProtectCatchupAsk') + '</label>'
				+ '<label class="ibx-check"><input type="radio" name="ibx-catchup" value="send"> ' + th('InboxProtectCatchupSend') + '</label></fieldset>',
			actions: [{ label: t('InboxSendSchedule'), primary: true, run: d => {
				const v = ($('input[name="ibx-catchup"]:checked', d) || {}).value || 'ask';
				send(w, { at, catchup: v });
			} }],
		});
	}

	// ---------- Bar of the sending: « Sending in 8 s · Undo · Send now · Record on PR… ? » ----------
	function sendBars() {
		let box = $('.ibx-sendbars');
		if (!box) {
			box = document.createElement('div');
			box.className = 'ibx-sendbars';
			box.setAttribute('role', 'status');
			box.setAttribute('aria-live', 'polite');
			// In the column of the toasts when there is one: stacked under them instead of drawn over them
			($('#ibx-toasts') || document.body).appendChild(box);
		}
		return box;
	}
	const bars = new Map();
	function sendBar(res) {
		const id = res.queued;
		if (bars.has(id)) {
			return;
		}
		const el = document.createElement('div');
		el.className = 'ibx-sendbar';
		sendBars().appendChild(el);
		const b = { id, el, at: res.send_at * 1000, scheduled: !!res.scheduled, pieces: res.pieces || [], recorded: (res.record || []).map(r => r.type + ':' + r.id), subject: res.subject || '', timer: 0 };
		bars.set(id, b);
		paintBar(b);
		if (!b.scheduled) {
			b.timer = setInterval(() => {
				if (Date.now() >= b.at) {
					clearInterval(b.timer);
					dispatch(b);
				} else {
					paintBar(b);
				}
			}, 500);
		} else {
			setTimeout(() => removeBar(b), 10000);
		}
	}
	function recordButton(b) {
		const left = b.pieces.filter(pc => !b.recorded.includes(pc.type + ':' + pc.id));
		if (!left.length) {
			return '';
		}
		return '<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--ghost ibx-js-barrecord">' + ic('event-new') + ' ' + esc(left.length === 1 ? t('InboxRecordOnOne', left[0].kind + ' ' + left[0].ref) : t('InboxRecordOnMany', left.length)) + '</button>';
	}
	function paintBar(b) {
		const subject = '<span class="ibx-sendbar__subject ibx-ellipsis">' + esc(b.subject || t('InboxNoSubject')) + '</span>';
		if (b.state === 'sent') {
			b.el.innerHTML = ic('check') + '<span class="ibx-sendbar__text">' + esc(t(b.copy === 0 ? 'InboxComposeSentNoCopy' : 'InboxComposeSent')) + '</span>' + subject + recordButton(b);
		} else if (b.state === 'error') {
			b.el.innerHTML = ic('warning') + '<span class="ibx-sendbar__text">' + esc(b.error) + '</span>' + subject
				+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-js-barundo">' + th('InboxOutboxReopen') + '</button>';
		} else if (b.scheduled) {
			b.el.innerHTML = ic('send-later') + '<span class="ibx-sendbar__text">' + esc(t('InboxSendScheduled', new Date(b.at).toLocaleString(I.locale()))) + '</span>' + subject
				+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-js-barundo">' + th('InboxSendUnschedule') + '</button>';
		} else {
			const left = Math.max(0, Math.ceil((b.at - Date.now()) / 1000));
			b.el.innerHTML = ic('sent') + '<span class="ibx-sendbar__text">' + esc(b.sending ? t('InboxComposeSending') : t('InboxSendIn', left)) + '</span>' + subject
				+ (b.sending ? '' : '<button type="button" class="ibx-btn ibx-btn--sm ibx-js-barundo">' + th('InboxUndo') + '</button><button type="button" class="ibx-btn ibx-btn--sm ibx-btn--primary ibx-js-barnow">' + th('InboxSendNow') + '</button>') + recordButton(b)
				// Protected mailbox (1.89.0): the delay lives in this page, closing it sends at once
				+ (b.id < 0 && !b.sending ? '<span class="ibx-sendbar__hint ibx-muted">' + th('InboxProtectCloseSends') + '</span>' : '');
		}
		// Closable once nothing is pending (the countdown drives the sending: no cross there)
		if (b.state === 'sent' || b.state === 'error' || b.scheduled) {
			b.el.insertAdjacentHTML('beforeend', '<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--icon ibx-sendbar__close ibx-js-barclose" aria-label="' + th('InboxCloseWindow') + '" title="' + th('InboxCloseWindow') + '">' + ic('close') + '</button>');
		}
		b.el.onclick = e => {
			if (e.target.closest('.ibx-js-barclose')) {
				removeBar(b);
			} else if (e.target.closest('.ibx-js-barundo')) {
				undo(b);
			} else if (e.target.closest('.ibx-js-barnow')) {
				clearInterval(b.timer);
				dispatch(b);
			} else if (e.target.closest('.ibx-js-barrecord')) {
				recordFromBar(b, e.target.closest('.ibx-js-barrecord'));
			}
		};
	}
	/**
	 * The page closes (1.89.0): the mails of the protected mailboxes still in their delay leave at once, the server
	 * alone could not send them later (navigator.sendBeacon carries the cookie of the session). « hidden » counts only
	 * on a phone, where it is the last sure event; on a computer it is a mere change of tab.
	 */
	function flushLive() {
		bars.forEach(b => {
			if (b.id >= 0 || b.scheduled || b.sending || b.state === 'sent' || b.state === 'error' || !navigator.sendBeacon) {
				return;
			}
			const form = new FormData();
			form.append('action', 'dispatch');
			form.append('id', String(b.id));
			form.append('beacon', '1');
			form.append('token', I.token());
			if (navigator.sendBeacon(I.ctx('INBOX_AJAX_URL', '') + 'compose.php', form)) {
				clearInterval(b.timer);
				b.sending = true;
			}
		});
	}
	window.addEventListener('pagehide', flushLive);
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'hidden' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
			flushLive();
		}
	});
	function removeBar(b) {
		clearInterval(b.timer);
		b.el.remove();
		bars.delete(b.id);
		popupDone();
	}
	async function dispatch(b) {
		b.sending = true;
		paintBar(b);
		try {
			const res = await post('compose', 'dispatch', { id: b.id });
			b.state = 'sent';
			b.copy = res.sent_copy;
			b.recorded = b.recorded.concat(res.recorded || []);
			Dolibarr.executeHook('inbox:compose:sent', { message_id: res.message_id, account: res.account });
		} catch (err) {
			if (err.code === 'already_sent') {
				// Sent by the scheduled job meanwhile
				b.state = 'sent';
			} else {
				b.state = 'error';
				b.error = err.message;
			}
		}
		b.sending = false;
		paintBar(b);
		if (b.state === 'sent') {
			setTimeout(() => removeBar(b), recordButton(b) ? 12000 : 5000);
		}
	}
	async function undo(b) {
		clearInterval(b.timer);
		try {
			const d = await post('compose', 'cancel', { id: b.id });
			removeBar(b);
			compose({ restore: d });
		} catch (err) {
			if (err.code === 'already_sent') {
				b.state = 'sent';
				paintBar(b);
				toast(t('InboxOutboxAlreadySent'), { error: true });
			} else {
				toast(err.message, { error: true });
			}
		}
	}
	async function recordFromBar(b, anchor) {
		const left = b.pieces.filter(pc => !b.recorded.includes(pc.type + ':' + pc.id));
		const go = async keys => {
			try {
				const res = await post('compose', 'record', { id: b.id, pieces: keys });
				b.recorded = b.recorded.concat(res.recorded || keys);
				toast(t('InboxRecorded', left.filter(pc => keys.includes(pc.type + ':' + pc.id)).map(pc => pc.ref).join(', ')));
				paintBar(b);
			} catch (err) {
				toast(err.message, { error: true });
			}
		};
		if (left.length === 1) {
			go([left[0].type + ':' + left[0].id]);
			return;
		}
		popMenu(anchor, left.map(pc => ({ label: pc.kind + ' ' + pc.ref, icon: 'event-new', run: () => go([pc.type + ':' + pc.id]) })).concat([{ sep: true }, { label: t('InboxRecordAll'), icon: 'event-new', run: () => go(left.map(pc => pc.type + ':' + pc.id)) }]));
	}
	/** Sent at once: said, and the record on a piece offered when there is one */
	function sentDone(res) {
		if ((res.pieces || []).length) {
			const b = { id: res.outbox, el: null, pieces: res.pieces, recorded: res.recorded || [], subject: res.subject || '', state: 'sent', copy: res.sent_copy };
			b.el = document.createElement('div');
			b.el.className = 'ibx-sendbar';
			sendBars().appendChild(b.el);
			bars.set(b.id, b);
			paintBar(b);
			setTimeout(() => removeBar(b), 12000);
			return;
		}
		toast(res.sent_copy ? t('InboxComposeSent') : t('InboxComposeSentNoCopy'), res.sent_copy ? {} : { error: true, duration: 10000 });
	}

	// ---------- Mails waiting (scheduled, failed): bar of the Drafts folder, list ----------
	async function outboxDialog() {
		let items = [];
		try {
			items = (await post('compose', 'outbox', {})).items || [];
		} catch (err) {
			toast(err.message, { error: true });
			return;
		}
		const row = it => '<tr data-id="' + it.id + '"><td><b class="ibx-ellipsis">' + esc(it.subject || t('InboxNoSubject')) + '</b><div class="ibx-muted ibx-ellipsis">' + esc(it.to) + '</div></td>'
			+ '<td>' + (it.status < 0 ? '<span class="ibx-text-danger">' + ic('warning') + ' ' + esc(t('InboxOutboxFailed')) + '</span><div class="ibx-muted">' + esc(it.error) + '</div>' : esc(new Date(it.send_at * 1000).toLocaleString(I.locale()))) + '</td>'
			+ '<td class="ibx-table__actions"><button type="button" class="ibx-btn ibx-btn--sm" data-act="edit">' + th('InboxOutboxReopen') + '</button> '
			+ (it.status === 0 ? '<button type="button" class="ibx-btn ibx-btn--sm" data-act="now">' + th('InboxSendNow') + '</button>' : '') + '</td></tr>';
		const dlg = dialog({
			title: t('InboxOutboxTitle'),
			wide: true,
			body: items.length ? '<table class="ibx-table"><thead><tr><th>' + th('InboxSubject') + '</th><th>' + th('InboxOutboxWhen') + '</th><th></th></tr></thead><tbody>' + items.map(row).join('') + '</tbody></table>'
				: '<div class="ibx-empty">' + ic('sent', 'ibx-empty__icon') + '<div>' + th('InboxOutboxEmpty') + '</div></div>',
			noCancel: true,
			actions: [{ label: t('InboxCloseWindow'), primary: true, run: () => true }],
		});
		dlg.addEventListener('click', async e => {
			const b = e.target.closest('[data-act]');
			if (!b) {
				return;
			}
			const id = +b.closest('[data-id]').dataset.id;
			try {
				if (b.dataset.act === 'edit') {
					const d = await post('compose', 'cancel', { id });
					dlg.close();
					compose({ restore: d });
				} else {
					await post('compose', 'dispatch', { id });
					b.closest('tr').remove();
					toast(t('InboxComposeSent'));
					Dolibarr.executeHook('inbox:compose:sent', {});
				}
				Dolibarr.executeHook('inbox:outbox:changed', {});
			} catch (err) {
				toast(err.message, { error: true });
			}
		});
	}
	async function outboxBar(ctx) {
		const bar = ctx && ctx.el ? $('.ibx-js-outboxbar', ctx.el) : null;
		if (!bar) {
			return;
		}
		bar.hidden = true;
		if (ctx.role !== 'drafts') {
			return;
		}
		let items = [];
		try {
			items = (await post('compose', 'outbox', {})).items || [];
		} catch (e) {
			return;
		}
		const waiting = items.filter(it => it.scheduled || it.status < 0);
		if (!waiting.length) {
			return;
		}
		const failed = waiting.filter(it => it.status < 0).length;
		bar.innerHTML = ic(failed ? 'warning' : 'send-later') + '<div class="ibx-banner__text">' + esc(failed ? t('InboxOutboxBarFailed', waiting.length, failed) : t('InboxOutboxBar', waiting.length)) + '</div>'
			+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-js-outboxopen">' + th('InboxOutboxSee') + '</button>';
		bar.hidden = false;
		$('.ibx-js-outboxopen', bar).onclick = () => outboxDialog();
	}
	Dolibarr.on('inbox:folder:open', ctx => outboxBar(ctx));

	/*
	 * mailto: links opened in inbox (1.123.0). Three ways in: the address index.php?mailto= (handler of the browser
	 * asked from My account or from the offer below, or first start of the installed application), and launchQueue:
	 * with launch_handler focus-existing, Chrome brings the open window of the application forward without loading
	 * the address again, the link comes only there.
	 */
	const MAILTO_OFFER_KEY = 'inbox-mailto-offer:' + I.ctx('INBOX_URL', location.pathname);
	const mailtoOf = url => {
		try {
			return new URL(url, location.href).searchParams.get('mailto') || '';
		} catch (e) {
			return '';
		}
	};
	const openMailto = mt => {
		if (mt && I.ctx('INBOX_CAN_SEND', false)) {
			I.composeMailto(/^mailto:/i.test(mt) ? mt : 'mailto:' + mt);
		}
	};
	const mailtoRemember = value => {
		try {
			localStorage.setItem(MAILTO_OFFER_KEY, value);
		} catch (e) {
			// private window: offered again next time, harmless
		}
	};
	/** Ask the browser to send the mailto: links here (a click of the user is needed); the offer is not shown again */
	I.registerMailto = () => {
		navigator.registerProtocolHandler('mailto', location.origin + location.pathname + '?mailto=%s');
		mailtoRemember('asked');
		toast(t('InboxMailtoAsked'));
	};
	/**
	 * Offer, once per browser, to open the mailto: links in inbox: without it nobody finds the button of My account,
	 * and the browser never asks by itself. Not in the installed application (its manifest has the handler, Chrome
	 * asks at the first link), not without a place to remember the answer (it would come back at every start)
	 */
	function mailtoOffer() {
		if (!I.ctx('INBOX_CAN_SEND', false) || !window.isSecureContext || !navigator.registerProtocolHandler
			|| (window.matchMedia && window.matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay)').matches)
			|| $('.ibx-updatebar')) {
			return;
		}
		try {
			if (localStorage.getItem(MAILTO_OFFER_KEY)) {
				return;
			}
		} catch (e) {
			return;
		}
		const bar = document.createElement('div');
		bar.className = 'ibx-updatebar';
		bar.setAttribute('role', 'status');
		bar.innerHTML = I.html`${I.raw(ic('mail'))}<span>${t('InboxMailtoOffer')}</span>`
			+ I.html`<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--primary ibx-js-mailtoyes">${t('InboxMailtoRegister')}</button>`
			+ I.html`<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--icon ibx-js-mailtono" aria-label="${t('InboxMailtoOfferNo')}" title="${t('InboxMailtoOfferNo')}">${I.raw(ic('close'))}</button>`;
		$('.ibx-js-mailtoyes', bar).addEventListener('click', () => {
			bar.remove();
			try {
				I.registerMailto();
			} catch (err) {
				toast(err.message, { error: true });
			}
		});
		$('.ibx-js-mailtono', bar).addEventListener('click', () => {
			bar.remove();
			mailtoRemember('no');
			toast(t('InboxMailtoOfferLater'));
		});
		document.body.appendChild(bar);
	}

	// After a reload: the mails still in their delay get their bar back
	Dolibarr.on('inbox:app:ready', async () => {
		// A mailto: link given to inbox by the browser (index.php?mailto=...): written here
		const first = mailtoOf(location.href);
		if (first) {
			history.replaceState(null, '', location.pathname + location.hash);
			openMailto(first);
		}
		if ('launchQueue' in window && !I.mailtoQueued) {
			I.mailtoQueued = true;
			// The first launch of the application also comes here with the same address: written once
			let skip = first;
			setTimeout(() => {
				skip = '';
			}, 10000);
			window.launchQueue.setConsumer(p => {
				const mt = p && p.targetURL ? mailtoOf(p.targetURL) : '';
				// Any other link of inbox handed to the open window (1.174.0: the entry of the top menu of Dolibarr,
				// with « Open supported links » of the application): the window comes forward, its screen kept,
				// unless the link names one (#/...)
				if (!mt && p && p.targetURL) {
					// Asked as a tab or a window by the menu, Chrome sent it here: said (js/inbox.js)
					I.launchedWith(p.targetURL);
					try {
						const hash = new URL(p.targetURL, location.href).hash;
						if (hash && hash.length > 2 && hash !== location.hash) {
							location.hash = hash;
						}
					} catch (e) {
						// not an address: nothing to show
					}
					return;
				}
				if (skip && mt === skip) {
					skip = '';
					return;
				}
				openMailto(mt);
			});
		}
		if (!first) {
			mailtoOffer();
		}
		try {
			const items = (await post('compose', 'outbox', {})).items || [];
			items.filter(it => it.status === 0 && !it.scheduled).forEach(it => sendBar({ queued: it.id, send_at: it.send_at, subject: it.subject }));
		} catch (e) {
			// the bar only
		}
	});
	I.outboxDialog = outboxDialog;

	async function addFiles(w, files) {
		for (const file of Array.from(files || [])) {
			const used = w.attachments.reduce((n, a) => n + (a.size || 0), 0);
			if (used + file.size > w.data.max_size) {
				toast(t('InboxComposeTooBigFile', file.name, size(w.data.max_size)), { error: true });
				continue;
			}
			const tmp = { id: 'p' + (++seq), name: file.name, size: file.size, pending: true };
			w.attachments.push(tmp);
			paintAttachments(w);
			try {
				const res = await I.upload('compose', 'upload', { compose: w.token }, file);
				Object.assign(tmp, res.attachment, { pending: false });
				w.changed();
			} catch (err) {
				w.attachments.splice(w.attachments.indexOf(tmp), 1);
				toast(file.name + ' : ' + err.message, { error: true });
			}
			paintAttachments(w);
		}
	}

	function linkDialog(w) {
		const current = w.editor.linkAt ? w.editor.linkAt() : '';
		const d = dialog({
			title: t('InboxFmtLink'),
			body: '<label class="ibx-formrow__label" for="ibx-link-url">' + th('InboxComposeLinkUrl') + '</label><input id="ibx-link-url" class="ibx-field" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://" value="' + esc(current) + '">',
			actions: (current ? [{ label: t('InboxFmtUnlink'), run: () => w.editor.exec('unlink') }] : []).concat([{ label: t('InboxSave'), primary: true, run: d => {
				const v = $('#ibx-link-url', d).value.trim();
				if (v && !/^(https?:\/\/|mailto:|tel:)/i.test(v)) {
					w.editor.exec('link', 'https://' + v);
				} else {
					w.editor.exec('link', v);
				}
			} }]),
			onOpen: d => $('#ibx-link-url', d).focus(),
		});
		// From the bubble of a phone: once closed, the text gets the focus back and the bubble comes back at its level
		if (w.bubbleHold) {
			const level = w.bubbleLevel;
			d.addEventListener('close', () => {
				w.editor.focus();
				setTimeout(() => {
					w.bubbleLevel = level;
					bubble(w);
				}, 50);
			});
		}
	}

	/**
	 * HTML source of the text, to read it, change it or paste HTML in it; back to the formatted text with the same
	 * button (the editor keeps what it knows how to show; the server cleans the HTML anyway)
	 */
	function toggleSource(w) {
		const dlg = w.dlg;
		const ed = $('.ibx-js-editor', dlg);
		const btn = $('[data-cmd="source"]', dlg);
		if (!w.sourceMode) {
			const ta = document.createElement('textarea');
			ta.className = 'ibx-compose__source';
			ta.spellcheck = false;
			ta.setAttribute('aria-label', t('InboxFmtSource'));
			// One block per line, to be read
			ta.value = w.editor.getHtml().replace(/(<\/(p|div|h[1-6]|ul|ol|li|blockquote|table|tr|thead|tbody)>)/g, m => m + '\n').replace(/(<(ul|ol|table|thead|tbody|tr)>)/g, m => m + '\n');
			ta.addEventListener('input', () => w.changed());
			ed.after(ta);
			ed.hidden = true;
			w.sourceMode = true;
			ta.focus();
		} else {
			const ta = $('.ibx-compose__source', dlg);
			w.editor.setHtml(ta.value);
			ta.remove();
			ed.hidden = false;
			w.sourceMode = false;
			w.editor.focus('end');
			w.changed();
		}
		btn.setAttribute('aria-pressed', String(w.sourceMode));
		$$('.ibx-compose__tools [data-cmd]', dlg).forEach(b => {
			if (b !== btn) {
				if (w.sourceMode) {
					b.setAttribute('aria-disabled', 'true');
				} else {
					b.removeAttribute('aria-disabled');
				}
			}
		});
	}

	// ---------- Colours: split buttons, palette, recent colours (kept in the settings of the user) ----------
	const COLOR_DEFAULT = { color: '#b42318', background: '#fef08a' };
	function colorState() {
		let c = {};
		try {
			c = JSON.parse(params.compose_colors || '{}') || {};
		} catch (e) {
			c = {};
		}
		return {
			color: c.color || COLOR_DEFAULT.color,
			background: c.background || COLOR_DEFAULT.background,
			recent_color: Array.isArray(c.recent_color) ? c.recent_color.slice(0, 5) : [],
			recent_background: Array.isArray(c.recent_background) ? c.recent_background.slice(0, 5) : [],
		};
	}
	function rememberColor(kind, value, custom) {
		const c = colorState();
		c[kind] = value;
		if (custom) {
			const key = 'recent_' + kind;
			c[key] = [value].concat(c[key].filter(v => v !== value)).slice(0, 5);
		}
		params.compose_colors = JSON.stringify(c);
		post('userparam', 'set', { param: 'compose_colors', value: params.compose_colors }).catch(() => {});
		writings.forEach(paintColorButtons);
	}
	function splitButton(x) {
		return '<span class="ibx-splitbtn" data-split="' + x[0] + '">'
			+ '<button type="button" class="ibx-tbtn ibx-splitbtn__main" data-cmd="' + x[0] + 'Apply" aria-pressed="false" title="' + esc(t(x[2])) + '" aria-label="' + esc(t(x[2])) + '">'
			+ ic(x[1]) + '<span class="ibx-splitbtn__bar" aria-hidden="true"></span></button>'
			+ '<button type="button" class="ibx-splitbtn__arrow" data-cmd="' + x[0] + '" aria-haspopup="menu" aria-expanded="false" title="' + esc(t(x[0] === 'color' ? 'InboxFmtColorMore' : 'InboxFmtBackgroundMore')) + '" aria-label="' + esc(t(x[0] === 'color' ? 'InboxFmtColorMore' : 'InboxFmtBackgroundMore')) + '">' + ic('chevron-down') + '</button></span>';
	}
	/** The bar shows the colour a click puts; the button is pressed when the selection has a colour already */
	function paintColorButtons(w) {
		if (!w.dlg) {
			return;
		}
		const c = colorState();
		['color', 'background'].forEach(kind => {
			const main = $('[data-split="' + kind + '"] .ibx-splitbtn__main', w.dlg);
			if (!main) {
				return;
			}
			$('.ibx-splitbtn__bar', main).style.background = c[kind];
			const current = w.editor && w.editor.styleOf ? w.editor.styleOf(kind) : '';
			main.setAttribute('aria-pressed', String(!!current));
			const label = t(kind === 'color' ? 'InboxFmtColor' : 'InboxFmtBackground');
			main.title = current ? t('InboxFmtColorRemove', label) : t('InboxFmtColorApply', label);
		});
	}
	/** Palette: automatic, colours of base, recent ones, any colour (picker of the system) */
	function colorMenu(w, anchor, kind) {
		const c = colorState();
		const base = kind === 'color' ? COLORS : BACKGROUNDS;
		const current = (w.editor.styleOf ? w.editor.styleOf(kind) : '') || '';
		const sw = (value, label) => '<button type="button" class="ibx-colorpick__sw' + (current && current.toLowerCase() === value.toLowerCase() ? ' is-current' : '') + '" data-color="' + esc(value) + '" title="' + esc(label) + '" aria-label="' + esc(label) + '"></button>';
		const box = document.createElement('div');
		box.className = 'ibx-menu ibx-colorpick';
		box.setAttribute('role', 'dialog');
		box.setAttribute('aria-label', t(kind === 'color' ? 'InboxFmtColor' : 'InboxFmtBackground'));
		// Three parts: automatic, colours (base, recent), any colour
		box.innerHTML = '<button type="button" class="ibx-menu__item" data-color=""><span class="ibx-menu__icon ibx-swatch ibx-swatch--none"></span><span class="ibx-menu__label">' + esc(t(kind === 'color' ? 'InboxColorAuto' : 'InboxColorNone')) + '</span></button>'
			+ '<div class="ibx-menu__sep" role="separator"></div><div class="ibx-colorpick__row">' + base.map(b => sw(b[0], t(b[1]))).join('') + '</div>'
			+ (c['recent_' + kind].length ? '<div class="ibx-colorpick__title">' + esc(t('InboxColorRecent')) + '</div><div class="ibx-colorpick__row">' + c['recent_' + kind].map(v => sw(v, v)).join('') + '</div>' : '')
			+ '<div class="ibx-menu__sep" role="separator"></div><label class="ibx-menu__item ibx-colorpick__other">' + ic('catalogue', 'ibx-menu__icon') + '<span class="ibx-menu__label">' + esc(t('InboxColorOther')) + '</span>'
			+ '<input type="color" class="ibx-sr-only" value="' + esc(current && /^#[0-9a-f]{6}$/i.test(current) ? current : c[kind]) + '"></label>';
		$$('.ibx-colorpick__sw', box).forEach(el => {
			el.style.background = el.dataset.color;
		});
		document.body.appendChild(box);
		const r0 = anchor.getBoundingClientRect();
		box.style.position = 'fixed';
		box.style.zIndex = 90;
		box.style.left = Math.max(8, Math.min(r0.left, window.innerWidth - box.offsetWidth - 8)) + 'px';
		box.style.top = (r0.bottom + box.offsetHeight + 8 > window.innerHeight ? Math.max(8, r0.top - box.offsetHeight - 4) : r0.bottom + 4) + 'px';
		const done = () => {
			box.remove();
			document.removeEventListener('pointerdown', off, true);
			anchor.setAttribute('aria-expanded', 'false');
		};
		const off = e => {
			if (!box.contains(e.target)) {
				done();
			}
		};
		const apply = (value, custom) => {
			// From the bubble of a phone: the text gets the focus back first (selection kept), so the bubble seen again by
			// the change of the text stays at its level
			// (the focus of the editor may come a frame later: the level is set again once it is there)
			const hold = w.bubbleHold;
			const level = w.bubbleLevel;
			if (hold) {
				w.editor.focus();
			}
			w.editor.exec(kind, value);
			if (value) {
				rememberColor(kind, value, custom);
			}
			paintColorButtons(w);
			if (hold) {
				setTimeout(() => {
					w.bubbleLevel = level;
					bubble(w);
				}, 50);
			}
		};
		anchor.setAttribute('aria-expanded', 'true');
		document.addEventListener('pointerdown', off, true);
		box.addEventListener('click', e => {
			const b = e.target.closest('button[data-color]');
			if (b) {
				done();
				apply(b.dataset.color, !base.some(x => x[0] === b.dataset.color) && b.dataset.color !== '');
			}
		});
		// Any colour: the picker of the system, applied when chosen
		$('input[type="color"]', box).addEventListener('change', e => {
			const v = e.target.value;
			done();
			apply(v, true);
		});
		box.addEventListener('keydown', e => {
			if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				done();
				anchor.focus();
			}
		});
		$('button', box).focus();
	}

	// ---------- Context menu of the text (tables, keyboard) and bar over a selection (decided 2026-11-07) ----------
	/** An anchor at a point, for the menus opened from the pointer or the caret */
	function pointAnchor(w, x, y) {
		return { getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y }), setAttribute() {}, focus: () => w.editor.focus() };
	}
	function formatItems(w, x, y) {
		const ed = w.editor;
		return [
			{ label: t('InboxFmtBold'), icon: 'fmt-bold', key: 'Ctrl+B', checked: ed.isActive('bold'), run: () => ed.exec('bold') },
			{ label: t('InboxFmtItalic'), icon: 'fmt-italic', key: 'Ctrl+I', checked: ed.isActive('italic'), run: () => ed.exec('italic') },
			{ label: t('InboxFmtUnderline'), icon: 'fmt-underline', key: 'Ctrl+U', checked: ed.isActive('underline'), run: () => ed.exec('underline') },
			{ label: t('InboxFmtStrike'), icon: 'fmt-strike', checked: ed.isActive('strike'), run: () => ed.exec('strike') },
			{ label: t('InboxFmtColor'), icon: 'fmt-color', sub: true, run: () => colorMenu(w, pointAnchor(w, x, y), 'color') },
			{ label: t('InboxFmtBackground'), icon: 'fmt-bg', sub: true, run: () => colorMenu(w, pointAnchor(w, x, y), 'background') },
			{ label: t('InboxFmtLink'), icon: 'link', key: 'Ctrl+K', run: () => linkDialog(w) },
			{ label: t('InboxFmtClear'), icon: 'fmt-clear', run: () => ed.exec('clearFormat') },
		];
	}
	function tableItems(w) {
		const ed = w.editor;
		return [
			{ header: t('InboxTableStyles') },
			{ label: t('InboxTableStyle_grid'), icon: 'table-style-grid', run: () => ed.tableStyle('grid') },
			{ label: t('InboxTableStyle_lines'), icon: 'table-style-lines', run: () => ed.tableStyle('lines') },
			{ label: t('InboxTableStyle_header'), icon: 'table-style-header', run: () => ed.tableStyle('header') },
			{ label: t('InboxTableStyle_none'), icon: 'table-style-none', run: () => ed.tableStyle('none') },
			{ sep: true },
			{ label: t('InboxTableProps'), icon: 'table-props', run: () => tablePropsDialog(w) },
			{ label: t('InboxCellProps'), icon: 'cell-props', run: () => cellPropsDialog(w) },
			{ sep: true },
			{ label: t('InboxFmtTableRowBefore'), icon: 'table-row', run: () => ed.exec('tableRowBefore') },
			{ label: t('InboxFmtTableRow'), icon: 'table-row', run: () => ed.exec('tableRow') },
			{ label: t('InboxFmtTableColumnBefore'), icon: 'table-col', run: () => ed.exec('tableColumnBefore') },
			{ label: t('InboxFmtTableColumn'), icon: 'table-col', run: () => ed.exec('tableColumn') },
			{ label: t('InboxFmtTableMerge'), icon: 'fmt-table', run: () => ed.exec('tableMerge') },
			{ label: t('InboxFmtTableHeader'), icon: 'fmt-bold', run: () => ed.exec('tableHeader') },
			{ label: t('InboxFmtTableHeaderColumn'), icon: 'fmt-bold', run: () => ed.exec('tableHeaderColumn') },
			{ sep: true },
			{ label: t('InboxFmtTableRowDelete'), icon: 'table-row-del', run: () => ed.exec('tableRowDelete') },
			{ label: t('InboxFmtTableColumnDelete'), icon: 'table-col-del', run: () => ed.exec('tableColumnDelete') },
			{ label: t('InboxFmtTableDelete'), icon: 'table-del', danger: true, run: () => ed.exec('tableDelete') },
		];
	}
	/** Table button: « Insert a table » out of a table (no arrow), the menu of the table in one */
	function paintTableButton(w) {
		const b = $('[data-cmd="table"]', w.dlg);
		if (!b || !w.editor || !w.editor.isActive) {
			return;
		}
		const inTable = w.editor.isActive('table');
		if (b.classList.contains('ibx-tbtn--menu') === inTable) {
			return;
		}
		b.classList.toggle('ibx-tbtn--menu', inTable);
		$('.ibx-tbtn__caret', b).hidden = !inTable;
		if (inTable) {
			b.setAttribute('aria-haspopup', 'menu');
			b.setAttribute('aria-expanded', 'false');
		} else {
			b.removeAttribute('aria-haspopup');
			b.removeAttribute('aria-expanded');
		}
		const label = t(inTable ? 'InboxFmtTable' : 'InboxFmtTableInsert');
		b.title = label;
		b.setAttribute('aria-label', label);
	}

	/** A mini table drawn with the settings (preview of the dialogs) */
	function previewTable(box, p) {
		const line = p.borderWidth + 'px solid ' + p.borderColor;
		const table = $('table', box);
		table.style.width = p.width === 'full' ? '100%' : 'auto';
		table.style.marginLeft = p.align === 'center' ? 'auto' : '0';
		table.style.marginRight = p.align === 'center' ? 'auto' : '0';
		$$('td', box).forEach((td, i) => {
			const row = Math.floor(i / 3);
			td.style.border = p.frame === 'all' ? line : '0';
			td.style.borderBottom = p.frame === 'none' ? '0' : line;
			td.style.padding = p.padding + 'px';
			td.style.background = p.stripes && row % 2 === 1 ? '#f6f8fa' : '';
		});
	}
	const choice = (name, value, options) => '<span class="ibx-seg" role="radiogroup">' + options.map(o => '<label class="ibx-seg__opt"><input type="radio" name="' + name + '" value="' + o[0] + '"' + (String(o[0]) === String(value) ? ' checked' : '') + '><span>' + esc(t(o[1])) + '</span></label>').join('') + '</span>';
	/** Properties of the table: borders, spacing, width, alignment, stripes; preview, applied at once on « Apply » */
	function tablePropsDialog(w) {
		const p = w.editor.tableInfo();
		if (!p) {
			return;
		}
		const row = (label, html) => '<div class="ibx-formrow"><span class="ibx-formrow__label">' + esc(t(label)) + '</span><div>' + html + '</div></div>';
		dialog({
			title: t('InboxTableProps'),
			body: '<div class="ibx-form ibx-tableprops">'
				+ row('InboxTableBorders', choice('frame', p.frame, [['all', 'InboxTableBorders_all'], ['h', 'InboxTableBorders_h'], ['none', 'InboxTableBorders_none']]))
				+ row('InboxTableBorderLine', choice('borderWidth', p.borderWidth, [[1, 'InboxTableBorderThin'], [2, 'InboxTableBorderThick']]) + ' <input type="color" name="borderColor" class="ibx-color" aria-label="' + th('InboxTableBorderColor') + '" value="' + esc(/^#[0-9a-f]{6}$/i.test(p.borderColor) ? p.borderColor : '#d0d5dd') + '">')
				+ row('InboxTableSpacing', choice('padding', p.padding, [[3, 'InboxTableSpacing_tight'], [6, 'InboxTableSpacing_normal'], [10, 'InboxTableSpacing_wide']]))
				+ row('InboxTableWidth', choice('width', p.width, [['auto', 'InboxTableWidth_auto'], ['full', 'InboxTableWidth_full']]))
				+ row('InboxTableAlign', choice('align', p.align, [['left', 'InboxFmtAlign_left'], ['center', 'InboxFmtAlign_center']]))
				+ row('InboxTableStripes', '<label class="ibx-check"><input type="checkbox" name="stripes"' + (p.stripes ? ' checked' : '') + '> ' + th('InboxTableStripesHelp') + '</label>')
				+ '<div class="ibx-tableprops__preview" aria-hidden="true"><table><tbody>' + '<tr><td>A</td><td>B</td><td>C</td></tr>'.repeat(3) + '</tbody></table></div></div>',
			actions: [{ label: t('InboxApply'), primary: true, run: d => w.editor.tableProps(read(d)) }],
			onOpen: d => {
				previewTable($('.ibx-tableprops__preview', d), read(d));
				d.addEventListener('input', () => previewTable($('.ibx-tableprops__preview', d), read(d)));
			},
		});
		function read(d) {
			const v = n => ($('[name="' + n + '"]:checked', d) || {}).value;
			return { frame: v('frame'), borderWidth: +v('borderWidth'), borderColor: $('[name="borderColor"]', d).value, padding: +v('padding'), width: v('width'), align: v('align'), stripes: $('[name="stripes"]', d).checked };
		}
	}
	/**
	 * Borders of a cell: a square whose sides are switched one by one (each side a button, aria-pressed), and three
	 * shortcuts under it. The sides chosen are in data-sides (letters t r b l), data-dirty once touched.
	 */
	function borderBox(sides) {
		const side = (k, label) => '<button type="button" class="ibx-borderbox__side ibx-borderbox__side--' + k + '" data-side="' + k + '" aria-pressed="' + sides.includes(k) + '" title="' + esc(t(label)) + '" aria-label="' + esc(t(label)) + '"></button>';
		return '<div class="ibx-borderbox__wrap"><div class="ibx-borderbox" role="group" aria-label="' + th('InboxTableBorders') + '" data-sides="' + esc(sides) + '">'
			+ side('t', 'InboxBorderTop') + side('r', 'InboxBorderRight') + side('b', 'InboxBorderBottom') + side('l', 'InboxBorderLeft')
			+ '<span class="ibx-borderbox__cell" aria-hidden="true">Aa</span></div>'
			+ '<div class="ibx-borderbox__quick">'
			+ [['trbl', 'InboxTableBorders_all'], ['', 'InboxTableBorders_none'], ['b', 'InboxTableBorders_bottom']].map(q => '<button type="button" class="ibx-btn ibx-btn--sm" data-quick="' + q[0] + '">' + th(q[1]) + '</button>').join('')
			+ '</div></div>';
	}
	function bindBorderBox(box) {
		const set = value => {
			box.dataset.sides = value;
			box.dataset.dirty = '1';
			$$('[data-side]', box).forEach(b => b.setAttribute('aria-pressed', String(value.includes(b.dataset.side))));
		};
		box.addEventListener('click', e => {
			const b = e.target.closest('[data-side]');
			if (b) {
				const cur = box.dataset.sides;
				const k = b.dataset.side;
				set('trbl'.split('').filter(x => (x === k ? !cur.includes(x) : cur.includes(x))).join(''));
			}
		});
		box.parentNode.addEventListener('click', e => {
			const q = e.target.closest('[data-quick]');
			if (q) {
				set(q.dataset.quick);
			}
		});
	}

	/** Properties of the cells selected (or the cell of the cursor): background, alignment, borders */
	function cellPropsDialog(w) {
		const c = w.editor.cellInfo();
		const bg = c.background || '';
		const row = (label, html) => '<div class="ibx-formrow"><span class="ibx-formrow__label">' + esc(t(label)) + '</span><div>' + html + '</div></div>';
		const swatches = [['', 'InboxColorNone']].concat(BACKGROUNDS, [['#eef2f7', 'InboxColorGrey'], ['#f6f8fa', 'InboxColorLight']]);
		dialog({
			title: t('InboxCellProps'),
			body: '<div class="ibx-form">'
				+ row('InboxCellBackground', '<span class="ibx-colorpick__row ibx-cellbg">' + swatches.map(s => '<button type="button" class="ibx-colorpick__sw' + (s[0] === '' ? ' ibx-swatch--none' : '') + (s[0].toLowerCase() === bg.toLowerCase() ? ' is-current' : '') + '" data-color="' + s[0] + '" title="' + esc(t(s[1])) + '" aria-label="' + esc(t(s[1])) + '" aria-pressed="' + (s[0].toLowerCase() === bg.toLowerCase()) + '"></button>').join('')
					+ '<input type="color" class="ibx-color" name="custom" aria-label="' + th('InboxColorOther') + '" value="' + esc(/^#[0-9a-f]{6}$/i.test(bg) ? bg : '#ffffff') + '"></span>')
				+ row('InboxCellType', choice('header', c.header ? 'header' : 'cell', [['cell', 'InboxCellType_cell'], ['header', 'InboxCellType_header']]))
				+ row('InboxCellAlign', choice('textAlign', c.textAlign || 'left', [['left', 'InboxFmtAlign_left'], ['center', 'InboxFmtAlign_center'], ['right', 'InboxFmtAlign_right']]))
				+ row('InboxCellVAlign', choice('verticalAlign', c.verticalAlign || 'top', [['top', 'InboxCellVAlign_top'], ['middle', 'InboxCellVAlign_middle'], ['bottom', 'InboxCellVAlign_bottom']]))
				+ row('InboxTableBorders', borderBox(c.frame))
				+ '</div>',
			actions: [{ label: t('InboxApply'), primary: true, run: d => {
				const v = n => ($('[name="' + n + '"]:checked', d) || {}).value;
				const pressed = $('.ibx-cellbg [aria-pressed="true"]', d);
				const p = { header: v('header') === 'header', background: d._custom || (pressed ? pressed.dataset.color || null : c.background || null), textAlign: v('textAlign'), verticalAlign: v('verticalAlign') };
				// The borders change only when the square was touched (several cells keep theirs otherwise)
				const bb = $('.ibx-borderbox', d);
				if (bb.dataset.dirty) {
					p.frame = bb.dataset.sides;
				}
				w.editor.cellProps(p);
			} }],
			onOpen: d => {
				bindBorderBox($('.ibx-borderbox', d));
				$$('.ibx-cellbg [data-color]', d).forEach(el => {
					if (el.dataset.color) {
						el.style.background = el.dataset.color;
					}
				});
				$('.ibx-cellbg', d).addEventListener('click', e => {
					const b = e.target.closest('[data-color]');
					if (b) {
						d._custom = '';
						$$('.ibx-cellbg [data-color]', d).forEach(x => {
							x.setAttribute('aria-pressed', String(x === b));
							x.classList.toggle('is-current', x === b);
						});
					}
				});
				$('[name="custom"]', d).addEventListener('input', e => {
					d._custom = e.target.value;
					$$('.ibx-cellbg [data-color]', d).forEach(x => {
						x.setAttribute('aria-pressed', 'false');
						x.classList.remove('is-current');
					});
				});
			},
		});
	}

	/** Menu of inbox in the text: the table first when the cursor is in one, then the formatting */
	function textMenu(w, x, y) {
		const items = (w.editor.isActive('table') ? tableItems(w).concat([{ sep: true }]) : []).concat(formatItems(w, x, y), [{ sep: true }, { note: t('InboxBrowserMenuSpellHint') }]);
		popMenu(pointAnchor(w, x, y), items, { x, y });
	}
	// ---------- Voice typing (1.28.0): js/inbox-dictation.js ----------
	function dictateStop(w) {
		if (I.dictation) {
			I.dictation.stop(w);
		}
	}
	function dictateToggle(w) {
		if (I.dictation) {
			I.dictation.toggle(w, identityOf(w).account);
		}
	}
	function paintDictateButton(w) {
		const b = $('[data-cmd="dictate"]', w.dlg);
		if (I.dictation) {
			I.dictation.paintButton(w, identityOf(w).account);
		} else if (b) {
			b.hidden = true;
		}
	}

	// ---------- AI of the writing (1.27.0, analyse-ia-redaction.md) ----------
	/** The button follows the mailbox of the identity: allowed there, else hidden (and its panel closed) */
	function paintAiButton(w) {
		const b = $('[data-cmd="ai"]', w.dlg);
		if (!b) {
			return;
		}
		const ok = !!(w.data.ai && w.data.ai.accounts.includes(identityOf(w).account));
		b.hidden = !ok;
		const sep = b.previousElementSibling;
		if (sep && sep.classList.contains('ibx-compose__sep')) {
			sep.hidden = !ok;
		}
		if (!ok && !$('.ibx-js-ai', w.dlg).hidden) {
			aiToggle(w, false);
		}
	}
	function aiToggle(w, on) {
		const box = $('.ibx-js-ai', w.dlg);
		const show = on === undefined ? box.hidden : on;
		box.hidden = !show;
		const b = $('[data-cmd="ai"]', w.dlg);
		if (b) {
			b.setAttribute('aria-pressed', String(show));
		}
		if (show) {
			if (!box.dataset.done) {
				aiPaint(w, box);
			}
			const first = $('.ibx-js-aiprompt', box);
			if (first && box.dataset.mode === 'write') {
				first.focus();
			}
		} else {
			w.editor.focus();
		}
	}
	function aiPaint(w, box) {
		box.dataset.done = '1';
		box.dataset.mode = box.dataset.mode || 'write';
		const withMail = !!(w.source && w.data.ai && w.data.ai.mail);
		const uiLang = (I.ctx('MAIN_LANG_DEFAULT', 'fr_FR') || 'fr_FR');
		const langs = ['fr_FR', 'en_US', 'de_DE', 'it_IT', 'es_ES', 'nl_NL', 'pt_PT'];
		let names = null;
		try {
			names = new Intl.DisplayNames([uiLang.replace('_', '-')], { type: 'language' });
		} catch (e) {
			names = null;
		}
		const langName = c => (names ? names.of(c.slice(0, 2)) : c);
		const defLang = uiLang.slice(0, 2) === 'fr' ? 'en_US' : 'fr_FR';
		const mode = (id, key) => '<label class="ibx-seg__opt"><input type="radio" name="' + w.id + '-aimode" value="' + id + '"' + (box.dataset.mode === id ? ' checked' : '') + '><span>' + th(key) + '</span></label>';
		box.innerHTML = '<div class="ibx-ai__head">' + ic('magic', 'ibx-ai__icon')
			+ '<div class="ibx-seg" role="radiogroup" aria-label="' + th('InboxAi') + '">' + mode('write', 'InboxAiWrite') + mode('correct', 'InboxAiCorrect') + mode('rephrase', 'InboxAiRephrase') + mode('translate', 'InboxAiTranslate') + '</div>'
			+ '<span class="ibx-ai__spacer"></span><button type="button" class="ibx-btn ibx-btn--icon ibx-btn--sm ibx-btn--ghost ibx-js-aiclose" title="' + th('InboxAiClose') + '" aria-label="' + th('InboxAiClose') + '">' + ic('close') + '</button></div>'
			+ '<div class="ibx-ai__pane" data-pane="write"><label class="ibx-sr-only" for="' + w.id + '-aiprompt">' + th('InboxAiPrompt') + '</label>'
			+ '<textarea class="ibx-field ibx-ai__prompt ibx-js-aiprompt" id="' + w.id + '-aiprompt" rows="2" maxlength="2000" placeholder="' + th('InboxAiPromptPlaceholder') + '"></textarea>'
			+ '<div class="ibx-ai__row">' + (withMail ? '<label class="ibx-check"><input type="checkbox" class="ibx-js-aimail" checked> ' + th('InboxAiWithMail') + '</label>' : '')
			+ '<span class="ibx-ai__spacer"></span><button type="button" class="ibx-btn ibx-btn--primary ibx-btn--sm ibx-js-airun" data-kind="write">' + th('InboxAiGenerate') + '</button></div></div>'
			+ '<div class="ibx-ai__pane" data-pane="correct"><div class="ibx-ai__row"><p class="ibx-ai__hint">' + th('InboxAiCorrectHint') + '</p>'
			+ '<span class="ibx-ai__spacer"></span><button type="button" class="ibx-btn ibx-btn--primary ibx-btn--sm ibx-js-airun" data-kind="rephrase" data-style="correct">' + th('InboxAiCorrect') + '</button></div></div>'
			+ '<div class="ibx-ai__pane" data-pane="rephrase"><p class="ibx-ai__hint">' + th('InboxAiOnSelection') + '</p><div class="ibx-ai__row">'
			+ ['shorter', 'formal', 'warm'].map(s => '<button type="button" class="ibx-btn ibx-btn--sm ibx-js-airun" data-kind="rephrase" data-style="' + s + '">' + th('InboxAiStyle_' + s) + '</button>').join('') + '</div></div>'
			+ '<div class="ibx-ai__pane" data-pane="translate"><p class="ibx-ai__hint">' + th('InboxAiOnSelection') + '</p><div class="ibx-ai__row">'
			+ '<label for="' + w.id + '-ailang">' + th('InboxAiLang') + '</label><select class="ibx-field ibx-field--medium ibx-js-ailang" data-combo id="' + w.id + '-ailang">'
			+ langs.map(c => '<option value="' + c + '"' + (c === defLang ? ' selected' : '') + '>' + esc(langName(c)) + '</option>').join('') + '</select>'
			+ '<button type="button" class="ibx-btn ibx-btn--primary ibx-btn--sm ibx-js-airun" data-kind="translate">' + th('InboxAiTranslate') + '</button></div></div>'
			+ '<div class="ibx-ai__result ibx-js-airesult" aria-live="polite" hidden></div>'
			+ '<p class="ibx-ai__note">' + th('InboxAiNote') + '</p>';
		aiMode(w, box, box.dataset.mode);
		$$('[name="' + w.id + '-aimode"]', box).forEach(r => r.addEventListener('change', () => aiMode(w, box, r.value)));
		// The correction has nothing to choose: a click on its mode runs it at once (the keyboard only shows its pane)
		const correct = $('[name="' + w.id + '-aimode"][value="correct"]', box).closest('label');
		correct.addEventListener('click', e => {
			if (e.detail > 0 && !e.target.matches('input')) {
				aiMode(w, box, 'correct');
				aiRun(w, box, { kind: 'rephrase', style: 'correct' });
			}
		});
		$('.ibx-js-aiclose', box).addEventListener('click', () => aiToggle(w, false));
		// The selection of the text stays: a click in the panel (out of its fields) never takes the focus from it
		box.addEventListener('mousedown', e => {
			if (e.target.closest('button') && !e.target.closest('.ibx-js-airesult')) {
				e.preventDefault();
			}
		});
		box.addEventListener('click', e => {
			const b = e.target.closest('.ibx-js-airun');
			if (b) {
				aiRun(w, box, { kind: b.dataset.kind, style: b.dataset.style || '' });
			}
		});
		$('.ibx-js-aiprompt', box).addEventListener('keydown', e => {
			if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				aiRun(w, box, { kind: 'write' });
			}
		});
	}
	/** The mode of the panel: its radio checked and its pane alone shown */
	function aiMode(w, box, mode) {
		box.dataset.mode = mode;
		const r = $('[name="' + w.id + '-aimode"][value="' + mode + '"]', box);
		if (r) {
			r.checked = true;
		}
		$$('.ibx-ai__pane', box).forEach(p => {
			p.hidden = p.dataset.pane !== mode;
		});
	}
	/** F7 (the key of the spelling in the office suites): the panel opened on the correction, run at once */
	function aiCorrect(w) {
		const b = $('[data-cmd="ai"]', w.dlg);
		const box = $('.ibx-js-ai', w.dlg);
		if (!b || b.hidden || !box || w.sourceMode) {
			return;
		}
		box.dataset.mode = 'correct';
		if (box.hidden) {
			aiToggle(w, true);
		}
		aiMode(w, box, 'correct');
		aiRun(w, box, { kind: 'rephrase', style: 'correct' });
	}
	/**
	 * The words changed by a correction marked in its proposal (only there: the mail gets the answer as it came).
	 * Returns the number of changes (words added, changed or removed, a run of them counting once), -1 when the
	 * texts are too long to compare.
	 */
	function aiMarkChanges(el, before) {
		const a = before.match(/\S+/g) || [];
		const toks = [];
		const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
			const re = /\S+/g;
			let m;
			while ((m = re.exec(n.data))) {
				toks.push({ node: n, start: m.index, end: m.index + m[0].length, word: m[0] });
			}
		}
		const na = a.length;
		const nb = toks.length;
		if ((na + 1) * (nb + 1) > 2000000) {
			return -1;
		}
		// Longest common run of words, from the end: lcs[i][j] for a[i..] and toks[j..]
		const W = nb + 1;
		const lcs = new Uint16Array((na + 1) * W);
		for (let i = na - 1; i >= 0; i--) {
			for (let j = nb - 1; j >= 0; j--) {
				lcs[i * W + j] = a[i] === toks[j].word ? lcs[(i + 1) * W + j + 1] + 1 : Math.max(lcs[(i + 1) * W + j], lcs[i * W + j + 1]);
			}
		}
		let i = 0;
		let j = 0;
		let count = 0;
		let inChange = false;
		while (i < na || j < nb) {
			if (i < na && j < nb && a[i] === toks[j].word) {
				i++;
				j++;
				inChange = false;
				continue;
			}
			if (!inChange) {
				count++;
				inChange = true;
			}
			if (j < nb && (i >= na || lcs[i * W + j + 1] >= lcs[(i + 1) * W + j])) {
				toks[j].mark = true;
				j++;
			} else {
				i++;
			}
		}
		// Marked from the end: a split of a text node keeps the offsets of the words before it
		for (let k = nb - 1; k >= 0; k--) {
			if (!toks[k].mark) {
				continue;
			}
			let first = k;
			while (first > 0 && toks[first - 1].mark && toks[first - 1].node === toks[k].node) {
				first--;
			}
			const r = document.createRange();
			r.setStart(toks[k].node, toks[first].start);
			r.setEnd(toks[k].node, toks[k].end);
			const mark = document.createElement('mark');
			mark.className = 'ibx-ai__mark';
			r.surroundContents(mark);
			k = first;
		}
		return count;
	}
	/** A request: on the selection, else the whole text; the answer shown as a proposal, never put in the mail by itself */
	async function aiRun(w, box, req) {
		if (box.dataset.busy) {
			return;
		}
		const ed = w.editor;
		const range = ed.selectionRange ? ed.selectionRange() : null;
		const onSelection = !!(range && range.text.trim() !== '');
		const text = onSelection ? range.text : ed.getText();
		const data = { compose: w.token, identity: +$('.ibx-js-from', w.dlg).value, kind: req.kind, text };
		if (req.kind === 'write') {
			data.prompt = $('.ibx-js-aiprompt', box).value.trim();
			if (!data.prompt) {
				$('.ibx-js-aiprompt', box).focus();
				return;
			}
			const m = $('.ibx-js-aimail', box);
			data.with_mail = m && m.checked ? 1 : 0;
		} else if (req.kind === 'rephrase') {
			data.style = req.style;
		} else {
			data.lang = $('.ibx-js-ailang', box).value;
		}
		if (req.kind !== 'write' && !text.trim()) {
			toast(t('InboxAiError_empty'), { error: true });
			return;
		}
		w.aiLast = { req, range: onSelection ? { from: range.from, to: range.to } : null, cursor: range };
		const res = $('.ibx-js-airesult', box);
		res.hidden = false;
		res.innerHTML = '<p class="ibx-ai__working">' + ic('magic') + ' ' + th('InboxAiWorking') + '</p>';
		$$('.ibx-js-airun', box).forEach(b => b.setAttribute('aria-disabled', 'true'));
		box.dataset.busy = '1';
		let r;
		try {
			r = await post('compose', 'ai', data);
		} catch (err) {
			res.innerHTML = '<div class="ibx-notice ibx-notice--error">' + ic('warning') + '<div class="ibx-notice__text">' + esc(err.message) + '</div></div>'
				+ '<div class="ibx-ai__row"><button type="button" class="ibx-btn ibx-btn--sm ibx-js-airetry">' + th('InboxAiRetry') + '</button></div>';
			$('.ibx-js-airetry', res).addEventListener('click', () => aiRun(w, box, req));
			return;
		} finally {
			delete box.dataset.busy;
			$$('.ibx-js-airun', box).forEach(b => b.removeAttribute('aria-disabled'));
		}
		// Cleaned by the allow list of the mails on the server (no script, no event, no picture from elsewhere)
		const replaceWhat = w.aiLast.range ? 'InboxAiReplace' : 'InboxAiReplaceAll';
		res.innerHTML = '<div class="ibx-ai__label">' + th('InboxAiProposal') + '</div><div class="ibx-ai__proposal"></div>'
			+ '<div class="ibx-ai__row"><button type="button" class="ibx-btn ibx-btn--primary ibx-btn--sm ibx-js-aiuse" data-use="' + (req.kind === 'write' ? 'insert' : 'replace') + '">' + th(req.kind === 'write' ? 'InboxAiInsert' : replaceWhat) + '</button>'
			+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-js-aiuse" data-use="' + (req.kind === 'write' ? 'replace' : 'insert') + '">' + th(req.kind === 'write' ? replaceWhat : 'InboxAiInsert') + '</button>'
			+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--ghost ibx-js-airetry">' + th('InboxAiRetry') + '</button></div>';
		// The one door too: the answer of the AI may be steered by the mail it read; a second layer after the server
		$('.ibx-ai__proposal', res).innerHTML = I.safeHtml(r.html);
		if (req.style === 'correct') {
			const n = aiMarkChanges($('.ibx-ai__proposal', res), text);
			if (n === 0) {
				// Nothing to correct: no button that would only put the same words back
				$('.ibx-ai__label', res).textContent = t('InboxAiNoCorrection');
				$$('.ibx-js-aiuse', res).forEach(b => b.remove());
			} else if (n > 0) {
				$('.ibx-ai__label', res).textContent = n === 1 ? t('InboxAiCorrectionsOne') : t('InboxAiCorrectionsMany', n);
			}
		}
		$('.ibx-js-airetry', res).addEventListener('click', () => aiRun(w, box, req));
		$$('.ibx-js-aiuse', res).forEach(b => b.addEventListener('click', () => {
			if (b.dataset.use === 'insert') {
				const c = w.aiLast.cursor;
				if (c) {
					ed.replaceRange(c.to, c.to, r.html);
				} else {
					ed.insertHtml(r.html);
				}
			} else {
				ed.replaceRange(w.aiLast.range ? w.aiLast.range.from : null, w.aiLast.range ? w.aiLast.range.to : null, r.html);
			}
			w.changed();
			res.hidden = true;
			res.innerHTML = '';
			toast(t('InboxAiDone'));
		}));
	}

	/** Text of a picture for who does not see it (screen readers, pictures blocked by the mail software) */
	function imageAltDialog(w) {
		const info = w.editor.imageInfo();
		if (!info) {
			return;
		}
		dialog({
			title: t('InboxImageAlt'),
			body: '<label class="ibx-formrow__label" for="ibx-img-alt">' + th('InboxImageAltLabel') + '</label><input id="ibx-img-alt" class="ibx-field" type="text" autocomplete="off" maxlength="250" value="' + esc(info.alt) + '">'
				+ '<p class="ibx-formrow__help">' + th('InboxImageAltHelp') + '</p>',
			actions: [{ label: t('InboxSave'), primary: true, run: d => w.editor.imageProps({ alt: $('#ibx-img-alt', d).value }) }],
			onOpen: d => $('#ibx-img-alt', d).focus(),
		});
	}
	/**
	 * Small bar over the picture selected (1.25.1): sizes from its own one, alignment of its line, text for who does
	 * not see it, removal; the corners of the picture resize it by the mouse
	 */
	function imageBubble(w) {
		const ed = w.editor;
		const info = !w.sourceMode && !w.closed && ed.imageInfo ? ed.imageInfo() : null;
		let bar = w.imgBubble;
		if (!info || !w.dlg.contains(document.activeElement)) {
			if (bar) {
				bar.hidden = true;
			}
			return false;
		}
		if (!bar) {
			bar = document.createElement('div');
			bar.className = 'ibx-bubble ibx-bubble--image';
			bar.setAttribute('role', 'toolbar');
			bar.setAttribute('aria-label', t('InboxImageToolbar'));
			bar.innerHTML = [25, 50, 75, 100].map(p => '<button type="button" class="ibx-tbtn ibx-tbtn--text" data-size="' + p + '" aria-pressed="false" title="' + esc(t('InboxImageSizeOf', p + ' %')) + '">' + p + ' %</button>').join('')
				+ '<span class="ibx-compose__sep" aria-hidden="true"></span>'
				+ [['left', 'fmt-align-left', 'InboxFmtAlign_left'], ['center', 'fmt-align-center', 'InboxFmtAlign_center'], ['right', 'fmt-align-right', 'InboxFmtAlign_right']]
					.map(x => '<button type="button" class="ibx-tbtn" data-align="' + x[0] + '" aria-pressed="false" title="' + esc(t(x[2])) + '" aria-label="' + esc(t(x[2])) + '">' + ic(x[1]) + '</button>').join('')
				+ '<span class="ibx-compose__sep" aria-hidden="true"></span>'
				+ '<button type="button" class="ibx-tbtn" data-act="alt" title="' + esc(t('InboxImageAlt')) + '" aria-label="' + esc(t('InboxImageAlt')) + '">' + ic('rename') + '</button>'
				+ '<button type="button" class="ibx-tbtn ibx-tbtn--danger" data-act="delete" title="' + esc(t('InboxImageDelete')) + '" aria-label="' + esc(t('InboxImageDelete')) + '">' + ic('delete') + '</button>';
			// The picture stays selected: a click on the bar never takes the focus from the text
			bar.addEventListener('mousedown', e => e.preventDefault());
			bar.addEventListener('click', e => {
				const b = e.target.closest('button');
				if (!b) {
					return;
				}
				const cur = ed.imageInfo();
				if (b.dataset.size && cur) {
					const p = +b.dataset.size;
					ed.imageProps({ width: p === 100 || !cur.naturalWidth ? 0 : Math.round(cur.naturalWidth * p / 100) });
				} else if (b.dataset.align) {
					ed.exec('align', b.dataset.align);
				} else if (b.dataset.act === 'alt') {
					imageAltDialog(w);
					return;
				} else if (b.dataset.act === 'delete') {
					ed.exec('imageDelete');
				}
				w.changed();
				setTimeout(() => imageBubble(w), 0);
			});
			w.dlg.appendChild(bar);
			w.imgBubble = bar;
		}
		// The size and the alignment of now pressed
		const pct = info.naturalWidth ? Math.round(info.width / info.naturalWidth * 100) : 0;
		$$('[data-size]', bar).forEach(b => b.setAttribute('aria-pressed', String(Math.abs(pct - +b.dataset.size) <= 1)));
		$$('[data-align]', bar).forEach(b => b.setAttribute('aria-pressed', String(ed.isActive('align', b.dataset.align))));
		bar.hidden = false;
		const box = ed.imageBox();
		if (!box) {
			bar.hidden = true;
			return false;
		}
		const win = w.dlg.getBoundingClientRect();
		const top = box.top - win.top - bar.offsetHeight - 6;
		bar.style.left = Math.max(4, Math.min((box.left + box.right) / 2 - win.left - bar.offsetWidth / 2, win.width - bar.offsetWidth - 4)) + 'px';
		bar.style.top = (top < bubbleMinTop(w, win) ? Math.min(box.bottom - win.top + 6, win.height - bar.offsetHeight - 60) : top) + 'px';
		return true;
	}

	/**
	 * Highest place of a bar over the text, from the top of the window: never over the toolbar nor what stands between
	 * it and the text (variables, voice typing, AI), nor out of the part of the writing that scrolls
	 */
	function bubbleMinTop(w, win) {
		const tops = [40];
		const body = $('.ibx-compose__body', w.dlg);
		const ed = $('.ibx-js-editor', w.dlg);
		if (body) {
			tops.push(body.getBoundingClientRect().top - win.top);
		}
		if (ed) {
			tops.push(ed.getBoundingClientRect().top - win.top);
		}
		$$('.ibx-compose__tools, .ibx-js-vars, .ibx-js-dictbar, .ibx-js-ai', w.dlg).forEach(el => {
			if (el.offsetParent !== null) {
				tops.push(el.getBoundingClientRect().bottom - win.top);
			}
		});
		return Math.max.apply(null, tops) + 4;
	}

	/** The whole toolbar of a phone shown (or hidden): one scrolling row above the foot, for the rest of this writing */
	function fullTools(w, on) {
		const show = on === undefined ? !w.dlg.classList.contains('is-fulltools') : on;
		w.dlg.classList.toggle('is-fulltools', show);
		if (w.bubble) {
			w.bubble.hidden = true;
		}
	}
	/**
	 * Bubble of a phone (UX fix series): first « Formatting », the AI, « More »; « Formatting » turns it into a short bar
	 * (close, bold, italic, underline, colours, link) and its close comes back. Cut, copy and paste stay to the menu of
	 * the phone (a page may not read the clipboard), the bubble is set under the selection, never over that menu.
	 */
	function phoneBubbleHtml(w) {
		const btn = (cmd, icon, label, pressed) => '<button type="button" class="ibx-tbtn ibx-tbtn--phone" data-cmd="' + cmd + '"' + (pressed ? ' aria-pressed="false"' : '')
			+ ' aria-label="' + esc(label) + '" title="' + esc(label) + '">' + ic(icon) + '</button>';
		if (w.bubbleLevel === 2) {
			return btn('fmtback', 'close', t('InboxFmtBack'))
				+ btn('bold', 'fmt-bold', t('InboxFmtBold'), true) + btn('italic', 'fmt-italic', t('InboxFmtItalic'), true) + btn('underline', 'fmt-underline', t('InboxFmtUnderline'), true)
				+ btn('color', 'fmt-color', t('InboxFmtColor')) + btn('background', 'fmt-bg', t('InboxFmtBackground')) + btn('link', 'link', t('InboxFmtLink'));
		}
		const ai = $('.ibx-compose__tools [data-cmd="ai"]', w.dlg);
		return '<button type="button" class="ibx-tbtn ibx-tbtn--phone ibx-tbtn--label" data-cmd="fmt">' + ic('fmt-toggle') + '<span>' + esc(t('InboxFmtToolbar')) + '</span></button>'
			+ (ai && !ai.hidden ? btn('ai', 'magic', t('InboxAi')) : '')
			+ btn('bubblemore', 'more', t('InboxMoreActions'));
	}
	/** Bottom of what is seen of the page: Chrome on Android leaves the page under the keyboard (visual viewport) */
	function visibleBottom() {
		const vv = window.visualViewport;
		return vv ? vv.offsetTop + vv.height : window.innerHeight;
	}
	/**
	 * Phone: how much of the writing the keyboard covers (--ibx-kb), for the whole toolbar set above it and the text
	 * scrolled above it; the foot and the signature stay under the keyboard, seen again once it is closed
	 */
	function keyboardInset(w) {
		const body = $('.ibx-compose__body', w.dlg);
		const phone = window.matchMedia('(max-width: 39.9375rem)').matches;
		const over = phone && body ? Math.max(0, Math.round(body.getBoundingClientRect().bottom - visibleBottom())) : 0;
		w.dlg.style.setProperty('--ibx-kb', over + 'px');
	}
	/** Small bar over the selected text: the formatting at hand, the menu of the browser (spelling) stays */
	function bubble(w) {
		let bar = w.bubble;
		const ed = w.editor;
		// A picture selected has its own bar
		if (imageBubble(w)) {
			if (bar) {
				bar.hidden = true;
			}
			return;
		}
		const show = !w.sourceMode && !w.closed && ed.hasSelection && ed.hasSelection() && w.dlg.contains(document.activeElement) && document.activeElement.closest('.ibx-compose__editor');
		const phone = window.matchMedia('(max-width: 39.9375rem)').matches;
		// A colour menu, the link dialog or the menu opened from the bubble: it waits, its level kept
		const waiting = w.bubbleHold && (!!document.querySelector('.ibx-colorpick, .ibx-menu') || [...document.querySelectorAll('dialog[open]')].some(d => d !== w.dlg));
		if (!waiting) {
			w.bubbleHold = false;
		}
		// Phone: the whole toolbar shown already holds all of it, no strip over it
		if (!show || waiting || (phone && w.dlg.classList.contains('is-fulltools'))) {
			if (bar) {
				bar.hidden = true;
			}
			// A new selection starts again on the first level
			if (!waiting) {
				w.bubbleLevel = 1;
			}
			return;
		}
		if (!bar) {
			bar = document.createElement('div');
			bar.className = 'ibx-bubble';
			bar.setAttribute('role', 'toolbar');
			bar.setAttribute('aria-label', t('InboxFmtToolbar'));
			bar.innerHTML = [['bold', 'fmt-bold', 'InboxFmtBold'], ['italic', 'fmt-italic', 'InboxFmtItalic'], ['underline', 'fmt-underline', 'InboxFmtUnderline'], ['strike', 'fmt-strike', 'InboxFmtStrike'], null,
				['color', 'fmt-color', 'InboxFmtColor'], ['background', 'fmt-bg', 'InboxFmtBackground'], null, ['link', 'link', 'InboxFmtLink'], ['clearFormat', 'fmt-clear', 'InboxFmtClear']]
				.map(x => x ? '<button type="button" class="ibx-tbtn" data-cmd="' + x[0] + '"' + (['bold', 'italic', 'underline', 'strike'].includes(x[0]) ? ' aria-pressed="false"' : '') + ' title="' + esc(t(x[2])) + '" aria-label="' + esc(t(x[2])) + '">' + ic(x[1]) + '</button>'
					: '<span class="ibx-compose__sep" aria-hidden="true"></span>').join('');
			// The selection stays: a click on the bar never takes the focus from the text
			bar.addEventListener('mousedown', e => e.preventDefault());
			bar.addEventListener('click', e => {
				const b = e.target.closest('[data-cmd]');
				if (!b) {
					return;
				}
				const cmd = b.dataset.cmd;
				if (cmd === 'fmt' || cmd === 'fmtback') {
					w.bubbleLevel = cmd === 'fmt' ? 2 : 1;
					bubble(w);
				} else if (cmd === 'ai') {
					aiToggle(w, true);
				} else if (cmd === 'bubblemore') {
					w.bubbleHold = phone;
					popMenu(b, [
						{ label: t('InboxFmtLink'), icon: 'link', run: () => linkDialog(w) },
						{ label: t('InboxFmtClear'), icon: 'fmt-clear', run: () => ed.exec('clearFormat') },
						{ sep: true },
						{ label: t('InboxFmtFullBar'), icon: 'fmt-toggle', run: () => fullTools(w, true) },
					]);
				} else if (cmd === 'color' || cmd === 'background') {
					w.bubbleHold = window.matchMedia('(max-width: 39.9375rem)').matches;
					colorMenu(w, b, cmd);
				} else if (cmd === 'link') {
					w.bubbleHold = window.matchMedia('(max-width: 39.9375rem)').matches;
					linkDialog(w);
				} else {
					ed.exec(cmd);
					bubble(w);
				}
			});
			w.dlg.appendChild(bar);
			w.bubble = bar;
			bar._desktop = bar.innerHTML;
		}
		// Phone: its own two levels; a computer: the row of always (painted again when the width is crossed)
		const html = phone ? phoneBubbleHtml(w) : bar._desktop;
		if (bar._shown !== html) {
			bar.innerHTML = html;
			bar._shown = html;
		}
		bar.classList.toggle('ibx-bubble--phone', phone);
		$$('[aria-pressed]', bar).forEach(b => b.setAttribute('aria-pressed', String(ed.isActive(b.dataset.cmd))));
		bar.hidden = false;
		const box = ed.selectionBox();
		const win = w.dlg.getBoundingClientRect();
		const top = box.top - win.top - bar.offsetHeight - 6;
		bar.style.left = Math.max(4, Math.min((box.left + box.right) / 2 - win.left - bar.offsetWidth / 2, win.width - bar.offsetWidth - 4)) + 'px';
		if (phone) {
			// A strip right above the keyboard, or above the foot once the keyboard is closed (and above the whole
			// toolbar when it is shown): the menu of the phone stays near the selection, never under ours
			const foot = $('.ibx-compose__foot', w.dlg);
			const tools = w.dlg.classList.contains('is-fulltools') ? $('.ibx-compose__tools', w.dlg) : null;
			const dock = Math.min(foot ? foot.getBoundingClientRect().top : win.bottom, visibleBottom(), tools ? tools.getBoundingClientRect().top : Infinity);
			const barTop = dock - bar.offsetHeight;
			bar.style.left = '0px';
			bar.style.top = (barTop - win.top) + 'px';
			// The selection kept in view above the strip
			const body = $('.ibx-compose__body', w.dlg);
			if (body && box.bottom > barTop - 8) {
				body.scrollTop += Math.ceil(box.bottom - barTop + 8);
			}
			return;
		}
		// Under the selection when above it would cover the toolbar (first lines of the text)
		bar.style.top = (top < bubbleMinTop(w, win) ? box.bottom - win.top + 6 : top) + 'px';
	}

	function moreMenu(w, anchor) {
		// Phone (UX fix series): the foot keeps send, attach and this menu; the other tools of the foot open first here
		const phone = window.matchMedia('(max-width: 39.9375rem)').matches;
		const shown = cmd => {
			const b = $('.ibx-compose__tools [data-cmd="' + cmd + '"]', w.dlg);
			return b && !b.hidden && !w.sourceMode ? b : null;
		};
		// The native CKEditor (« same as on a computer ») keeps its own toolbar: no whole toolbar of Inbox to show
		const native = $('.ibx-compose__tools', w.dlg).classList.contains('ibx-tools--native');
		const tools = phone ? [
			...(native ? [] : [{ label: t('InboxFmtFullBar'), icon: 'fmt-toggle', checked: w.dlg.classList.contains('is-fulltools'), run: () => fullTools(w) }]),
			...(shown('ai') ? [{ label: t('InboxAi'), icon: 'magic', run: () => aiToggle(w, true) }] : []),
			...(shown('dictate') ? [{ label: t('InboxDictate'), icon: 'mic', run: () => dictateToggle(w) }] : []),
			{ sep: true },
			{ label: t('InboxPieceInsert'), icon: 'piece', run: () => pieceDialog(w) },
			...($('.ibx-js-docs', w.dlg) ? [{ label: t('InboxComposeAttachDocs'), icon: 'document', run: () => documentsDialog(w) }] : []),
			{ label: t('InboxTemplates'), icon: 'template', run: () => templateMenu(w, anchor) },
			{ sep: true },
		] : [];
		popMenu(anchor, tools.concat([
			{ label: t('InboxComposeReceipt'), icon: 'receipt', checked: w.receipt, run: () => {
				w.receipt = !w.receipt;
				w.changed();
			} },
			...(isReplyW(w) ? [{ label: t('InboxComposeNewThread'), icon: 'thread', checked: !!w.newThread, run: () => setNewThread(w, !w.newThread) }] : []),
			{ label: t('InboxComposeSaveNow'), icon: 'drafts', run: () => save(w, true) },
			{ label: t('InboxTemplateSaveAs'), icon: 'template', run: () => saveAsTemplate(w) },
			...(phone ? [{ sep: true }] : []),
			{ label: t('InboxComposeDiscard'), icon: 'delete', danger: true, run: () => discard(w) },
		]));
	}

	// ---------- Templates (1.18.0): those of the mailbox, those of the linked pieces ----------
	function firstTo(w) {
		const to = w.to.list();
		return to.length ? to[0].email : '';
	}
	/** Recipients that may fill the variables: À then Cc, each address once */
	function varRecipients(w) {
		const seen = new Set();
		return w.to.list().concat(w.cc.list()).filter(r => r.email && !seen.has(r.email.toLowerCase()) && seen.add(r.email.toLowerCase()));
	}
	/** Recipient of the variables (1.26.0): the one chosen while still a recipient, else the first À */
	function refTo(w) {
		if (w.varTo && varRecipients(w).some(r => r.email.toLowerCase() === w.varTo.toLowerCase())) {
			return w.varTo;
		}
		return firstTo(w);
	}
	async function templateMenu(w, anchor) {
		const identity = +$('.ibx-js-from', w.dlg).value;
		if (!w.templates || w.templates.identity !== identity) {
			try {
				w.templates = { identity, groups: (await post('compose', 'templates', { compose: w.token, identity })).groups };
			} catch (err) {
				toast(err.message, { error: true });
				return;
			}
		}
		const items = [];
		w.templates.groups.forEach(g => {
			if (!g.templates.length) {
				return;
			}
			items.push({ header: g.type === 'inbox_send' ? t('InboxTemplatesOfMailbox') : (g.type === 'all' ? t('InboxTemplatesAllTypes') : t('InboxTemplatesOfPiece', g.kind)) });
			g.templates.forEach(tp => items.push({ label: tp.label + (tp.lang ? ' (' + tp.lang.slice(0, 2) + ')' : '') + (tp.whole ? ' · ' + t('InboxTemplateWholeShort') : ''), icon: tp.private ? 'user-circle' : 'template', run: () => useTemplate(w, g, tp) }));
		});
		if (!items.length) {
			items.push({ note: t('InboxTemplatesNone') });
		}
		const box = identityOf(w);
		items.push({ sep: true }, { label: t('InboxTemplateSaveAs'), icon: 'plus', run: () => saveAsTemplate(w) },
			{ label: t('InboxTemplateDefaults'), icon: 'star', run: () => templateDefaults(box.account, box.mailbox_label || box.mailbox || box.email) });
		popMenu(anchor, items);
	}
	async function useTemplate(w, g, tp) {
		// A complete mail over a text already written (1.118.0): asked before anything is fetched or attached
		let how = 'cursor';
		if (tp.whole) {
			how = untouched(w) ? 'replace' : await askWhole(tp);
			if (!how) {
				return;
			}
		}
		// The variables of a piece: the only one of the type, else the newest (« Variables of » lets choose)
		const piece = g.pieces.length ? g.pieces[0].type + ':' + g.pieces[0].id : '';
		let res;
		try {
			res = await post('compose', 'template', { compose: w.token, id: tp.id, identity: +$('.ibx-js-from', w.dlg).value, piece, to: refTo(w) });
		} catch (err) {
			toast(err.message, { error: true });
			return;
		}
		putTemplate(w, res, g.pieces, g.kind, how);
		w.changed();
		w.editor.focus();
	}
	/**
	 * A template filled by the server put in the writing
	 * @param {object} w
	 * @param {object} res    Answer of compose/template
	 * @param {Array} pieces  Pieces whose variables it may take
	 * @param {string} kind
	 * @param {string} how    cursor (piece of text), replace (the text written goes, Undo takes it back), append (after the text)
	 */
	function putTemplate(w, res, pieces, kind, how) {
		if (w.sourceMode) {
			toggleSource(w);
		}
		const subj = $('.ibx-js-subject', w.dlg);
		const before = { html: w.editor.getHtml(), subject: subj.value, tpl: w.tpl, pristine: w.pristine };
		const written = !untouched(w);
		if (how === 'cursor') {
			if (w.editor.isEmpty()) {
				w.editor.setHtml(res.html);
			} else {
				w.editor.insertHtml(res.html);
			}
		} else {
			// The signature changed for this mail stays at the end; the quote and the signature of the identity are apart
			const parts = splitBody(before.html);
			w.editor.setHtml((how === 'append' ? parts.body : '') + res.html + parts.signature);
		}
		const old = subj.value.trim();
		// The subject of the template: on an empty subject or the one of the previous template; a complete mail in place
		// of the text of a new mail takes the subject too (never the « Re: » of an answer)
		if (res.subject && (old === '' || (w.tpl && old === w.tpl.subject) || (how === 'replace' && !w.source))) {
			subj.value = res.subject;
			subj.closest('.ibx-cfield').toggleAttribute('data-filled', true);
			$('.ibx-js-wtitle', w.dlg).textContent = titleOf(w);
		}
		w.tpl = { id: res.id, lang: res.lang, piece: res.piece, pieces, kind, subjectRaw: res.subject_raw, subject: subj.value, to: refTo(w), identity: +$('.ibx-js-from', w.dlg).value };
		// A complete mail put alone is « untouched »: another complete mail takes its place without asking
		w.pristine = how === 'replace' ? bodyPrint(w) : null;
		if (res.attached) {
			w.attachments.push(res.attached);
			paintAttachments(w);
		}
		paintVars(w);
		if (how === 'replace' && written) {
			toast(t('InboxTemplateReplaced', res.label || ''), { action: t('InboxUndo'), onAction: () => {
				w.editor.setHtml(before.html);
				subj.value = before.subject;
				subj.closest('.ibx-cfield').toggleAttribute('data-filled', before.subject !== '');
				$('.ibx-js-wtitle', w.dlg).textContent = titleOf(w);
				w.tpl = before.tpl;
				w.pristine = before.pristine;
				paintVars(w);
				w.changed();
			} });
		}
	}

	// ---------- Default template and complete mails (1.118.0) ----------
	/**
	 * Text of the writing and the signature changed for this mail (div.inbox-signature-edited, kept at the end)
	 * @param {string} html
	 * @returns {{body: string, signature: string}}
	 */
	function splitBody(html) {
		const box = new DOMParser().parseFromString('<body>' + (html || '') + '</body>', 'text/html').body;
		const sig = box.querySelector(':scope > div.inbox-signature-edited');
		const signature = sig ? sig.outerHTML : '';
		if (sig) {
			sig.remove();
		}
		return { body: box.innerHTML, signature };
	}
	/** Print of the text: without what changes by itself (values of the variables, signature changed, empty lines) */
	function bodyPrint(w) {
		const box = new DOMParser().parseFromString('<body>' + splitBody(w.editor.getHtml()).body + '</body>', 'text/html').body;
		box.querySelectorAll('[data-inbox-var]').forEach(v => v.replaceWith('__' + v.getAttribute('data-inbox-var') + '__'));
		box.querySelectorAll('p').forEach(p => {
			if (!p.textContent.trim() && !p.querySelector('img, br + br')) {
				p.remove();
			}
		});
		return box.innerHTML.trim();
	}
	/** The text is still the one given: empty, or a complete mail (the default template) not changed since */
	function untouched(w) {
		if (w.sourceMode || !w.editor) {
			return false;
		}
		return w.editor.isEmpty() || (typeof w.pristine === 'string' && bodyPrint(w) === w.pristine);
	}
	/**
	 * A complete mail chosen over a text already written: replace it (Undo takes it back) or add after it
	 * @param {object} tp Template of the menu
	 * @returns {Promise<string|null>} replace, append, null (cancelled)
	 */
	function askWhole(tp) {
		return new Promise(resolve => {
			let answer = null;
			const dd = dialog({
				title: t('InboxTemplateWholeTitle'),
				body: I.html`<p>${t('InboxTemplateWholeText', tp.label)}</p><p class="ibx-muted">${t('InboxTemplateWholeKept')}</p>`,
				actions: [
					{ label: t('InboxTemplateWholeAppend'), run: () => {
						answer = 'append';
					} },
					{ label: t('InboxTemplateWholeReplace'), primary: true, run: () => {
						answer = 'replace';
					} },
				],
			});
			dd.addEventListener('close', () => resolve(answer));
		});
	}
	/**
	 * Default template of a new mail or of an answer (four levels, see InboxTemplateDefaults), put while the text is
	 * empty; the mailbox changed while the text is untouched: the default of the new mailbox in its place
	 * @param {object} w
	 * @param {boolean} again The identity changed
	 */
	async function applyDefault(w, again) {
		let res;
		try {
			res = await post('compose', 'defaulttemplate', { compose: w.token, identity: +$('.ibx-js-from', w.dlg).value, to: refTo(w) });
		} catch (err) {
			// Without its default template the writing stays usable: nothing said
			return;
		}
		// The user wrote meanwhile, or closed the writing: his text wins
		if (w.closed || !untouched(w)) {
			return;
		}
		const prev = w.defaultTpl;
		if (res.none) {
			if (again && prev) {
				// The new mailbox has no default template: the previous one goes, as its subject
				const subj = $('.ibx-js-subject', w.dlg);
				w.editor.setHtml(splitBody(w.editor.getHtml()).signature);
				if (w.tpl && subj.value === w.tpl.subject && !w.source) {
					subj.value = '';
					subj.closest('.ibx-cfield').toggleAttribute('data-filled', false);
					$('.ibx-js-wtitle', w.dlg).textContent = titleOf(w);
				}
				w.tpl = null;
				paintVars(w);
			}
			w.defaultTpl = { id: 0, level: res.level };
			w.pristine = bodyPrint(w);
			return;
		}
		if (again && prev && prev.id === res.id) {
			return;
		}
		putTemplate(w, res, w.data.linked || [], '', 'replace');
		w.defaultTpl = { id: res.id, level: res.level };
	}

	/** Subject of the template with values: the keys known replaced, the others kept (warned at the sending) */
	function fillSubject(raw, values) {
		return String(raw || '').replace(/__([A-Z0-9_]+)__/g, (m, k) => (k === 'CHECK_READ' ? '' : (Object.prototype.hasOwnProperty.call(values, k) ? String(values[k]).replace(/<[^>]*>/g, '').trim() : m)));
	}
	/** « Variables of: PR2611-0042 ▾ »: shown when the template takes the variables of a piece among several */
	function paintVars(w) {
		const box = $('.ibx-js-vars', w.dlg);
		const tpl = w.tpl;
		const people = varRecipients(w);
		w.varsListKey = people.map(r => r.email).join(',');
		if (!tpl || !w.editor.variables || !w.editor.variables().length || (tpl.pieces.length < 2 && people.length < 2)) {
			box.hidden = true;
			box.innerHTML = '';
			return;
		}
		box.hidden = false;
		const current = refTo(w);
		// The piece and, with several recipients, the one whose name fills the variables (1.26.0)
		box.innerHTML = ic('variable')
			+ (tpl.pieces.length >= 2 ? '<label for="' + w.id + '-vars">' + th('InboxVarsOf') + '</label>'
				+ '<select class="ibx-field ibx-field--medium ibx-js-varpiece" id="' + w.id + '-vars">' + tpl.pieces.map(pc => '<option value="' + esc(pc.type + ':' + pc.id) + '"' + (pc.type + ':' + pc.id === tpl.piece ? ' selected' : '') + '>' + esc(pc.kind + ' ' + pc.ref) + '</option>').join('') + '</select>' : '')
			+ (people.length >= 2 ? '<label for="' + w.id + '-varto">' + th('InboxVarsRecipient') + '</label>'
				+ '<select class="ibx-field ibx-field--medium ibx-js-varto" id="' + w.id + '-varto">' + people.map(r => '<option value="' + esc(r.email) + '"' + (r.email === current ? ' selected' : '') + '>' + esc(r.name ? r.name + ' <' + r.email + '>' : r.email) + '</option>').join('') + '</select>' : '');
		const pieceSel = $('.ibx-js-varpiece', box);
		if (pieceSel) {
			pieceSel.addEventListener('change', e => {
				tpl.piece = e.target.value;
				varsFollow(w, true);
			});
		}
		const toSel = $('.ibx-js-varto', box);
		if (toSel) {
			toSel.addEventListener('change', e => {
				w.varTo = e.target.value;
				varsFollow(w, true);
			});
		}
	}
	/** The chips follow the first recipient, the piece chosen and the identity (asked again only when one changed) */
	function varsFollow(w, force) {
		const tpl = w.tpl;
		if (!tpl || !w.editor || !w.editor.variables) {
			return;
		}
		// The list of the recipients changed: the choice of the one of the variables follows
		if (varRecipients(w).map(r => r.email).join(',') !== w.varsListKey) {
			paintVars(w);
		}
		const to = refTo(w);
		const identity = +$('.ibx-js-from', w.dlg).value;
		if (!force && to === tpl.to && identity === tpl.identity) {
			return;
		}
		tpl.to = to;
		tpl.identity = identity;
		clearTimeout(w.varsTimer);
		w.varsTimer = setTimeout(async () => {
			let values;
			try {
				values = (await post('compose', 'values', { compose: w.token, identity, piece: tpl.piece, to, lang: tpl.lang })).values;
			} catch (err) {
				return;
			}
			w.editor.setVariableValues(values);
			const subj = $('.ibx-js-subject', w.dlg);
			if (subj.value === tpl.subject && tpl.subjectRaw) {
				subj.value = tpl.subject = fillSubject(tpl.subjectRaw, values);
				$('.ibx-js-wtitle', w.dlg).textContent = titleOf(w);
			}
		}, 300);
	}
	/** The writing kept as a template: mine, or shared in the mailbox of the identity (managers) */
	function saveAsTemplate(w) {
		const subject = $('.ibx-js-subject', w.dlg).value;
		const body = '<form class="ibx-form" novalidate>'
			+ '<div class="ibx-formrow"><label class="ibx-formrow__label" for="' + w.id + '-tplname">' + th('InboxTemplateLabel') + '</label><div><input class="ibx-field" id="' + w.id + '-tplname" name="label" required maxlength="180" autocomplete="off" value="' + esc(subject) + '"></div></div>'
			+ '<div class="ibx-formrow"><span class="ibx-formrow__label">' + th('InboxTemplateFor') + '</span><div class="ibx-seg" role="radiogroup">'
			+ '<label class="ibx-seg__opt"><input type="radio" name="private" value="1" checked><span>' + th('InboxTemplateMine') + '</span></label>'
			+ '<label class="ibx-seg__opt"><input type="radio" name="private" value="0"><span>' + th('InboxTemplateShared', identityOf(w).mailbox || identityOf(w).email) + '</span></label></div></div>'
			+ wholeRow(1)
			// The subject of an answer or a forward belongs to that mail: not kept by default
			+ (subject.trim() ? I.html`<div class="ibx-formrow"><span class="ibx-formrow__label">${t('InboxSubject')}</span><div><label class="ibx-check"><input type="checkbox" name="keepsubject"${['new', 'draft'].includes(w.mode) ? I.raw(' checked') : ''}> ${t('InboxTemplateKeepSubject')}</label>`
				+ I.html`<div class="ibx-formrow__help">${t('InboxTemplateKeepSubjectHelp')}</div></div></div>` : '')
			+ '<p class="ibx-formrow__help">' + th('InboxTemplateSaveHelp') + '</p></form>';
		dialog({
			title: t('InboxTemplateSaveAs'),
			body,
			actions: [{ label: t('InboxSave'), primary: true, run: async dd => {
				const f = $('form', dd);
				const label = f.elements.label.value.trim();
				if (!label) {
					f.elements.label.focus();
					return false;
				}
				const priv = f.querySelector('[name="private"]:checked').value === '1';
				try {
					const keep = f.elements.keepsubject && f.elements.keepsubject.checked;
					await post('template', 'save', { label, subject: keep ? subject : '', html: w.sourceMode ? $('.ibx-compose__source', w.dlg).value : w.editor.getHtml(), private: priv ? 1 : 0, accounts: priv ? [] : [identityOf(w).account],
						whole: f.querySelector('[name="whole"]:checked').value === '1' ? 1 : 0 });
				} catch (err) {
					toast(err.message, { error: true });
					return false;
				}
				w.templates = null;
				toast(t('InboxTemplateSaved', label));
			} }],
		});
	}

	/**
	 * Choice « complete mail / piece of text » of a template (1.118.0), for its editors
	 * @param {number} whole 1 complete mail
	 * @returns {string} HTML
	 */
	function wholeRow(whole) {
		return I.html`<div class="ibx-formrow"><span class="ibx-formrow__label">${t('InboxTemplateWhole')}</span><div><div class="ibx-seg" role="radiogroup" aria-label="${t('InboxTemplateWhole')}">`
			+ I.html`<label class="ibx-seg__opt"><input type="radio" name="whole" value="0"${whole ? '' : I.raw(' checked')}><span>${t('InboxTemplateWholePiece')}</span></label>`
			+ I.html`<label class="ibx-seg__opt"><input type="radio" name="whole" value="1"${whole ? I.raw(' checked') : ''}><span>${t('InboxTemplateWholeMail')}</span></label></div>`
			+ I.html`<div class="ibx-formrow__help">${t('InboxTemplateWholeHelp')}</div></div></div>`;
	}
	I.templateWholeRow = wholeRow;

	/**
	 * Default templates of a mailbox (1.118.0): four levels, the most precise first (me in this mailbox, every one in
	 * this mailbox, me everywhere, every one everywhere), for a new mail and for an answer. Saved at each change
	 * @param {number} accountId
	 * @param {string} boxName
	 */
	async function templateDefaults(accountId, boxName) {
		let data;
		try {
			data = await I.api('template', 'defaults', { account: accountId });
		} catch (err) {
			toast(err.message, { error: true });
			return;
		}
		const usages = ['new', 'reply'];
		// Grouped by reach (this mailbox, every mailbox), in the order of priority: the numbers 1 to 4 stay readable
		const groups = [['user_box', 'box'], ['user', 'all']];
		const order = data.levels.map(lv => lv.level);
		const valueName = id => (id === null ? t('InboxTemplateDefaultUnset') : (id === 0 ? t('InboxTemplateDefaultNone') : (data.labels[id] || t('InboxTemplateDefaultHidden'))));
		/**
		 * State of a cell: used (it gives the template), masked (set, a level above wins), skipped (set, template no
		 * longer usable), '' (not set, or nothing to say)
		 */
		const stateOf = (lv, u) => {
			const v = lv.values[u];
			if (v === null) {
				return { s: '' };
			}
			const win = data.effective[u].level;
			const wi = order.indexOf(win);
			const li = order.indexOf(lv.level);
			if (win === lv.level) {
				return { s: 'used' };
			}
			if (wi >= 0 && li > wi) {
				return { s: 'masked', by: wi + 1 };
			}
			return { s: 'skipped' };
		};
		const stateHtml = st => {
			if (st.s === 'used') {
				return I.html`<span class="ibx-badge ibx-badge--accent ibx-tdefaults__state">${t('InboxTemplateDefaultUsed')}</span>`;
			}
			if (st.s === 'masked') {
				return I.html`<span class="ibx-tdefaults__state ibx-muted">${t('InboxTemplateDefaultMasked', st.by)}</span>`;
			}
			if (st.s === 'skipped') {
				return I.html`<span class="ibx-badge ibx-badge--warning ibx-tdefaults__state">${t('InboxTemplateDefaultSkipped')}</span>`;
			}
			return '';
		};
		const cell = (lv, u) => {
			const v = lv.values[u];
			const id = 'ibx-tdef-' + lv.level + '-' + u;
			const st = stateOf(lv, u);
			let control;
			if (!lv.editable) {
				control = I.html`<span id="${id}">${valueName(v)}</span>`;
			} else {
				const opts = [['', t('InboxTemplateDefaultUnset')], ['0', t('InboxTemplateDefaultNone')]].concat(lv.choices.map(c => [String(c.id), c.label + (c.lang ? ' (' + c.lang.slice(0, 2) + ')' : '')]));
				// A template set but no longer offered here (removed from the mailbox...): still shown, the next level answers
				if (v && !lv.choices.some(c => c.id === v)) {
					opts.push([String(v), valueName(v)]);
				}
				const cur = v === null ? '' : String(v);
				control = I.html`<select class="ibx-field ibx-tdefaults__field" id="${id}" data-combo data-level="${lv.level}" data-usage="${u}" aria-labelledby="ibx-tdef-${lv.level} ibx-tdef-h-${u}">`
					+ opts.map(([val, label]) => I.html`<option value="${val}"${val === cur ? I.raw(' selected') : ''}>${label}</option>`).join('') + '</select>';
			}
			return I.html`<td class="ibx-tdefaults__cell${v === null ? ' is-unset' : ''}${st.s === 'masked' ? ' is-masked' : ''}" data-label="${t('InboxTemplateDefaultFor_' + u)}">${I.raw(control)}${I.raw(String(stateHtml(st)))}</td>`;
		};
		const row = lv => {
			const n = order.indexOf(lv.level) + 1;
			const who = lv.level === 'user_box' || lv.level === 'user' ? t('InboxTemplateDefaultForMe') : t('InboxTemplateDefaultForAll');
			const reach = lv.level === 'box' ? t('InboxTemplateDefaultReachBox') : (lv.level === 'all' ? t('InboxTemplateDefaultReachAll') : '');
			return I.html`<tr><th scope="row" class="ibx-tdefaults__level" id="ibx-tdef-${lv.level}"><span class="ibx-tdefaults__who"><span class="ibx-tdefaults__num">${n}</span><span>${who}${reach ? I.html`<small class="ibx-muted">${reach}</small>` : ''}</span></span></th>`
				+ usages.map(u => cell(lv, u)).join('') + '</tr>';
		};
		/** Under the table, when no level gives the template: nothing, or the default of Dolibarr */
		const footer = () => usages.map(u => {
			const e = data.effective[u];
			if (e.level === 'core') {
				return I.html`<li>${t('InboxTemplateDefaultFootCore', t('InboxTemplateDefaultFor_' + u), data.labels[e.id] || '')}</li>`;
			}
			if (e.level === '') {
				return I.html`<li>${t('InboxTemplateDefaultFootNone', t('InboxTemplateDefaultFor_' + u))}</li>`;
			}
			return '';
		}).join('');
		const table = () => I.html`<table class="ibx-tdefaults__table"><thead><tr><th scope="col"><span class="ibx-sr-only">${t('InboxTemplateDefaultLevelCol')}</span></th>`
			+ usages.map(u => I.html`<th scope="col" id="ibx-tdef-h-${u}">${t('InboxTemplateDefaultFor_' + u)}</th>`).join('') + '</tr></thead>'
			+ groups.map((g, i) => I.html`<tbody><tr class="ibx-tdefaults__group"><th scope="rowgroup" colspan="3">${i === 0 ? t('InboxTemplateDefaultGroupBox', boxName) : t('InboxTemplateDefaultGroupAll')}</th></tr>`
				+ data.levels.filter(lv => g.includes(lv.level)).map(row).join('') + '</tbody>').join('') + '</table>'
			+ I.html`<ul class="ibx-tdefaults__foot ibx-muted" role="status">${I.raw(footer())}</ul>`;
		const body = I.html`<p class="ibx-formrow__help">${t('InboxTemplateDefaultsHelp')}</p><div class="ibx-js-tdeftable">${I.raw(table())}</div>`;
		const dd = dialog({ title: t('InboxTemplateDefaultsTitle', boxName), body, wide: true });
		dd.classList.add('ibx-tdefaults');
		dd.addEventListener('change', async e => {
			const sel = e.target.closest('select[data-level]');
			if (!sel) {
				return;
			}
			sel.disabled = true;
			try {
				data = await post('template', 'setdefault', { account: accountId, level: sel.dataset.level, usage: sel.dataset.usage, value: sel.value });
				toast(t('InboxSaved'), { key: 'tdef' });
			} catch (err) {
				toast(err.message, { error: true });
			}
			// Painted again: which cell is used or masked follows; the focus goes back to the list changed
			const focusId = sel.id;
			const box = $('.ibx-js-tdeftable', dd);
			box.innerHTML = table();
			I.mount(box);
			// After the searchable lists are built (and after the old list gave its focus back)
			setTimeout(() => {
				const again = document.getElementById(focusId);
				const cellBox = again && again.closest('td');
				const btn = cellBox && cellBox.querySelector('.dol-combo__btn');
				(btn || again || dd).focus();
			}, 0);
		});
	}
	I.templateDefaults = templateDefaults;

	// ---------- Documents of the linked pieces (1.18.0) ----------
	/**
	 * Insert a piece of Dolibarr (1.83.0): the pieces of the thirdparties of the recipients first; for the one
	 * chosen, what goes in the mail (recall, table of its lines, PDF, online signature or payment)
	 */
	function pieceDialog(w) {
		const emails = ['to', 'cc'].flatMap(k => w[k].list().map(r => (r && r.email) || r)).filter(x => typeof x === 'string' && x);
		let chosen = null;
		let seqSearch = 0;
		let timer = 0;
		const dlg = dialog({
			title: t('InboxPieceInsert'),
			wide: true,
			body: '<div class="ibx-pieceins">'
				+ '<div class="ibx-linksearch"><span class="ibx-linksearch__field"><input type="search" class="ibx-field ibx-js-psearch" autocomplete="off" placeholder="' + th('InboxPieceSearch') + '" aria-label="' + th('InboxPieceSearch') + '"></span>'
				+ '<label class="ibx-inline"><input type="checkbox" class="ibx-js-pall"> ' + th('InboxPieceAll') + '</label></div>'
				+ '<div class="ibx-muted ibx-js-pstate" role="status"></div>'
				+ '<div class="ibx-picklist ibx-js-plist" role="listbox" aria-label="' + th('InboxPieceInsert') + '"></div>'
				+ '<fieldset class="ibx-pieceins__opts ibx-js-popts" hidden></fieldset></div>',
			actions: [{ label: t('InboxPieceInsertIt'), primary: true, run: async dd => {
				if (!chosen) {
					return false;
				}
				const ask = {};
				dd.querySelectorAll('.ibx-js-pask').forEach(c => {
					ask[c.value] = c.checked ? 1 : 0;
				});
				let res;
				try {
					res = await post('compose', 'pieceinsert', { compose: w.token, type: chosen.type, id: chosen.id, ask });
				} catch (err) {
					toast(err.message, { error: true });
					return false;
				}
				if (res.html) {
					if (w.sourceMode) {
						const src = $('.ibx-compose__source', w.dlg);
						src.value += res.html;
					} else {
						w.editor.insertHtml(res.html);
					}
				}
				if (res.attachment) {
					w.attachments.push(res.attachment);
					paintAttachments(w);
				}
				if (res.piece) {
					addRecordPiece(w, res.piece);
				}
				// The piece joins the linked pieces: its templates are offered from now on
				w.templates = null;
				w.changed();
				return true;
			} }],
		});
		const list = $('.ibx-js-plist', dlg);
		const opts = $('.ibx-js-popts', dlg);
		const state = $('.ibx-js-pstate', dlg);
		const search = async () => {
			const mine = ++seqSearch;
			let res;
			try {
				res = await post('compose', 'piecesearch', { compose: w.token, term: $('.ibx-js-psearch', dlg).value.trim(), all: $('.ibx-js-pall', dlg).checked ? 1 : 0, emails });
			} catch (err) {
				state.textContent = err.message;
				return;
			}
			if (mine !== seqSearch) {
				return;
			}
			state.textContent = res.scoped ? t('InboxPieceScoped') : '';
			list.innerHTML = res.pieces.length ? res.pieces.map((p, i) => '<div class="ibx-picklist__item ibx-pieceins__item" role="option" tabindex="-1" aria-selected="false" data-i="' + i + '">'
				+ ic(p.icon) + '<span class="ibx-pieceins__ref"><b>' + esc(p.ref) + '</b> <span class="ibx-muted">' + esc(p.kind) + '</span></span>'
				+ '<span class="ibx-ellipsis ibx-pieceins__soc">' + esc(p.soc) + '</span>'
				+ '<span class="ibx-muted">' + (p.date ? esc(new Date(p.date * 1000).toLocaleDateString(I.locale())) : '') + '</span>'
				+ '<span class="ibx-pieceins__amount">' + esc(p.total) + '</span></div>').join('') : '<div class="ibx-empty">' + th('InboxPieceNone') + '</div>';
			list._pieces = res.pieces;
		};
		const pick = async el => {
			list.querySelectorAll('[aria-selected="true"]').forEach(x => x.setAttribute('aria-selected', 'false'));
			el.setAttribute('aria-selected', 'true');
			chosen = list._pieces[+el.dataset.i];
			opts.hidden = false;
			opts.innerHTML = '<legend>' + esc(chosen.kind + ' ' + chosen.ref) + '</legend><span class="ibx-spinner" aria-hidden="true"></span>';
			let o;
			try {
				o = await post('compose', 'pieceoffer', { compose: w.token, type: chosen.type, id: chosen.id });
			} catch (err) {
				opts.innerHTML = '<div class="ibx-empty">' + esc(err.message) + '</div>';
				return;
			}
			const box = (value, label, checked, extra) => '<label class="ibx-check"><input type="checkbox" class="ibx-js-pask" value="' + value + '"' + (checked ? ' checked' : '') + '> ' + label + '</label>' + (extra || '');
			opts.innerHTML = '<legend>' + esc(chosen.kind + ' ' + chosen.ref) + '</legend>'
				+ box('summary', th('InboxPieceAskSummary'), true)
				+ box('lines', th('InboxPieceAskLines'), chosen.type === 'propal')
				+ (o.pdf ? box('pdf', esc(t('InboxPieceAskPdf', o.pdf)), true, ' <a class="ibx-btn ibx-btn--sm ibx-btn--ghost" href="' + esc(o.pdf_url) + '" target="_blank" rel="noopener">' + ic('external') + ' ' + th('InboxPiecePreview') + '</a>')
					: '<p class="ibx-muted">' + ic('info') + ' ' + th('InboxPieceNoPdf') + '</p>')
				+ (o.sign ? box('sign', th('InboxPieceAskSign'), true) : '')
				+ (o.pay ? box('pay', esc(t('InboxPieceAskPay', o.remain)), true) : '');
		};
		list.addEventListener('click', e => {
			const el = e.target.closest('[data-i]');
			if (el) {
				pick(el);
			}
		});
		list.addEventListener('keydown', e => {
			const items = Array.from(list.querySelectorAll('[data-i]'));
			const cur = items.indexOf(document.activeElement);
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				e.preventDefault();
				const n = items[Math.max(0, Math.min(items.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)))];
				if (n) {
					n.focus();
				}
			} else if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				if (items[cur]) {
					pick(items[cur]);
				}
			}
		});
		const input = $('.ibx-js-psearch', dlg);
		input.addEventListener('input', () => {
			clearTimeout(timer);
			timer = setTimeout(search, 250);
		});
		input.addEventListener('keydown', e => {
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				const first = $('[data-i]', list);
				if (first) {
					first.focus();
				}
			}
		});
		$('.ibx-js-pall', dlg).addEventListener('change', search);
		search();
		input.focus();
	}
	/** A piece inserted joins the pieces to record the sending on, ticked */
	function addRecordPiece(w, pc) {
		const box = $('.ibx-js-recordbox', w.dlg);
		const key = pc.type + ':' + pc.id;
		if (!box) {
			return;
		}
		// Ticked only when Dolibarr records this type of sending in the agenda by itself (automatic events)
		const have = Array.from(box.querySelectorAll('.ibx-js-record')).find(c => c.value === key);
		if (have) {
			have.checked = have.checked || !!pc.auto;
		} else {
			box.insertAdjacentHTML('beforeend', '<label class="ibx-check"><input type="checkbox" class="ibx-js-record" value="' + esc(key) + '"' + (pc.auto ? ' checked' : '') + '> ' + esc(pc.kind + ' ' + pc.ref) + '</label>');
		}
		box.hidden = false;
	}
	async function documentsDialog(w) {
		let pieces;
		try {
			pieces = (await post('compose', 'documents', { compose: w.token })).pieces;
		} catch (err) {
			toast(err.message, { error: true });
			return;
		}
		if (!pieces.length) {
			toast(t('InboxComposeNoDocs'));
			return;
		}
		const have = new Set(w.attachments.map(a => a.name));
		const body = '<div class="ibx-docs">' + pieces.map(pc => '<fieldset class="ibx-docs__piece"><legend>' + ic(pc.icon) + ' ' + esc(pc.kind + ' ' + pc.ref) + '</legend>'
			+ pc.files.map(f => '<label class="ibx-check ibx-docs__file"><input type="checkbox" data-piece="' + esc(pc.type + ':' + pc.id) + '" value="' + esc(f.name) + '"' + (have.has(f.name) ? ' disabled' : '') + '> '
				+ '<span class="ibx-ellipsis">' + esc(f.name) + '</span>' + (f.name === pc.main ? ' <span class="ibx-badge ibx-badge--accent">' + th('InboxComposeMainDoc') + '</span>' : '')
				+ '<span class="ibx-muted">' + esc(size(f.size)) + '</span></label>').join('') + '</fieldset>').join('') + '</div>';
		dialog({
			title: t('InboxComposeAttachDocs'),
			wide: true,
			body,
			actions: [{ label: t('InboxComposeAttachThem'), primary: true, run: async dd => {
				const picked = $$('input[data-piece]:checked', dd);
				if (!picked.length) {
					return false;
				}
				for (const c of picked) {
					const tmp = { id: 'p' + (++seq), name: c.value, size: 0, pending: true };
					w.attachments.push(tmp);
					paintAttachments(w);
					try {
						const res = await post('compose', 'attachdoc', { compose: w.token, piece: c.dataset.piece, name: c.value });
						Object.assign(tmp, res.attachment, { pending: false });
					} catch (err) {
						w.attachments.splice(w.attachments.indexOf(tmp), 1);
						toast(c.value + ' : ' + err.message, { error: true });
					}
					paintAttachments(w);
				}
				w.changed();
			} }],
		});
	}

	/**
	 * Small menu over a button (the window is at the bottom of the screen): arrows, Escape, outside click
	 * @param {HTMLElement} anchor
	 * @param {object[]} items {label, icon, swatch (colour), checked, danger, run}
	 */
	function popMenu(anchor, items, at, below) {
		const box = document.createElement('div');
		box.className = 'ibx-menu';
		box.setAttribute('role', 'menu');
		box.innerHTML = items.map((it, i) => it.sep ? '<div class="ibx-menu__sep" role="separator"></div>'
			: it.note ? '<div class="ibx-menu__hint" role="note">' + esc(it.note) + '</div>'
			: it.header ? '<div class="ibx-menu__header" role="presentation">' + esc(it.header) + '</div>'
			: '<button type="button" class="ibx-menu__item' + (it.danger ? ' ibx-menu__item--danger' : '') + '" role="menuitem" data-i="' + i + '"' + (it.checked !== undefined ? ' aria-checked="' + it.checked + '"' : '') + '>'
			+ (it.swatch !== undefined ? '<span class="ibx-menu__icon ibx-swatch" data-swatch="' + esc(it.swatch) + '"></span>' : ic(it.icon, 'ibx-menu__icon')) + '<span class="ibx-menu__label">' + esc(it.label) + '</span>' + (it.checked ? ic('check') : '') + (it.key ? '<span class="ibx-menu__key">' + esc(it.key) + '</span>' : '') + (it.sub ? ic('chevron-right') : '') + '</button>').join('');
		// Colours set by the DOM (no style attribute in the HTML: CSP of the page)
		$$('[data-swatch]', box).forEach(el => {
			if (el.dataset.swatch) {
				el.style.background = el.dataset.swatch;
			} else {
				el.classList.add('ibx-swatch--none');
			}
		});
		document.body.appendChild(box);
		const r = anchor.getBoundingClientRect();
		box.style.position = 'fixed';
		box.style.zIndex = 90;
		if (at) {
			// At the pointer, inside the window of the browser
			box.style.left = Math.max(8, Math.min(at.x, window.innerWidth - box.offsetWidth - 8)) + 'px';
			box.style.top = Math.max(8, Math.min(at.y, window.innerHeight - box.offsetHeight - 8)) + 'px';
		} else {
			box.style.left = Math.max(8, Math.min(r.right - box.offsetWidth, window.innerWidth - box.offsetWidth - 8)) + 'px';
			box.style.top = (below && r.bottom + box.offsetHeight + 8 <= window.innerHeight ? r.bottom + 4 : Math.max(8, r.top - box.offsetHeight - 4)) + 'px';
		}
		const off = e => {
			if (!box.contains(e.target)) {
				done();
			}
		};
		const done = () => {
			box.remove();
			document.removeEventListener('pointerdown', off, true);
			anchor.setAttribute('aria-expanded', 'false');
		};
		anchor.setAttribute('aria-expanded', 'true');
		document.addEventListener('pointerdown', off, true);
		box.addEventListener('click', e => {
			const b = e.target.closest('[data-i]');
			if (b) {
				done();
				anchor.focus();
				items[+b.dataset.i].run();
			}
		});
		box.addEventListener('keydown', e => {
			const buttons = $$('.ibx-menu__item', box);
			const i = buttons.indexOf(document.activeElement);
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				e.preventDefault();
				buttons[(i + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length].focus();
			} else if (e.key === 'Escape' || e.key === 'Tab') {
				e.preventDefault();
				e.stopPropagation();
				done();
				anchor.focus();
			}
		});
		$('.ibx-menu__item', box).focus();
	}

	function html(w) {
		const d = w.data;
		const ids = d.identities;
		const byBox = {};
		ids.forEach(i => {
			(byBox[i.mailbox] = byBox[i.mailbox] || []).push(i);
		});
		const from = Object.keys(byBox).length > 1
			? Object.keys(byBox).map(b => '<optgroup label="' + esc(b) + '">' + byBox[b].map(i => '<option value="' + i.id + '"' + (i.id === d.identity ? ' selected' : '') + '>' + esc(addressText(i)) + '</option>').join('') + '</optgroup>').join('')
			: ids.map(i => '<option value="' + i.id + '"' + (i.id === d.identity ? ' selected' : '') + '>' + esc(addressText(i)) + '</option>').join('');
		// One field per line: its name written in the empty line, a short prefix once filled (label kept for the screen readers)
		const label = (id, long, short) => '<label class="ibx-cfield__label" for="' + id + '"><span class="ibx-cfield__long">' + th(long) + '</span><span class="ibx-cfield__short">' + th(short) + '</span></label>';
		const rcpt = (kind, long, short, hidden) => '<div class="ibx-cfield ibx-cfield--rcpt" data-kind="' + kind + '"' + (hidden ? ' hidden' : '') + '>'
			+ '<span class="ibx-cfield__lead">' + (kind === 'to' ? '' : '<button type="button" class="ibx-cfield__x ibx-js-hiderow" data-hide="' + kind + '" title="' + th(kind === 'cc' ? 'InboxComposeRemoveCc' : 'InboxComposeRemoveBcc') + '" aria-label="' + th(kind === 'cc' ? 'InboxComposeRemoveCc' : 'InboxComposeRemoveBcc') + '">' + ic('close') + '</button>') + '</span>'
			+ label(w.id + '-' + kind, long, short)
			+ '<div class="ibx-rcpt"><input class="ibx-rcpt__input" id="' + w.id + '-' + kind + '" type="email" multiple inputmode="email" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="' + w.id + '-' + kind + '-sug"></div>'
			+ (kind === 'to' ? '<span class="ibx-cfield__extra"><button type="button" class="ibx-cfield__toggle ibx-js-showrow" data-show="cc"' + (d.cc.length ? ' hidden' : '') + ' title="' + th('InboxComposeAddCc') + '">' + th('InboxComposeCc') + '</button>'
				+ '<button type="button" class="ibx-cfield__toggle ibx-js-showrow" data-show="bcc"' + (d.bcc.length ? ' hidden' : '') + ' title="' + th('InboxComposeAddBcc') + '">' + th('InboxComposeBcc') + '</button></span>' : '')
			+ '<ul class="ibx-rcpt__sug" id="' + w.id + '-' + kind + '-sug" role="listbox" hidden></ul></div>';
		// Every edge and corner (1.151.1; the top, the left and their corner before)
		return ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'].map(dir => '<div class="ibx-compose__grip ibx-compose__grip--' + dir + '" data-grip="' + dir + '" aria-hidden="true"></div>').join('')
			+ '<div class="ibx-window__bar"><span class="ibx-window__title ibx-ellipsis ibx-js-wtitle" id="' + w.id + '-title"></span>'
			// In a window of its own (1.148.0): the writing moves there, nothing lost; never from such a window itself
			+ (I.canOpenWindow && I.canOpenWindow() ? '<button type="button" class="ibx-btn ibx-btn--icon ibx-btn--sm ibx-js-cdetach ibx-compose__wbtn" title="' + th('InboxComposeDetach') + '" aria-label="' + th('InboxComposeDetach') + '">' + ic('external') + '</button>' : '')
			+ '<button type="button" class="ibx-btn ibx-btn--icon ibx-btn--sm ibx-js-cmin ibx-compose__wbtn" title="' + th('InboxMinimize') + '" aria-label="' + th('InboxMinimize') + '">' + ic('minimize') + '</button>'
			+ '<button type="button" class="ibx-btn ibx-btn--icon ibx-btn--sm ibx-js-cmax ibx-compose__wbtn" title="' + th('InboxMaximize') + '" aria-label="' + th('InboxMaximize') + '">' + ic('maximize') + '</button>'
			+ '<button type="button" class="ibx-btn ibx-btn--icon ibx-btn--sm ibx-js-cclose" title="' + th('InboxComposeClose') + '" aria-label="' + th('InboxComposeClose') + '">' + ic('close') + '</button></div>'
			+ '<div class="ibx-window__body ibx-compose__body">'
			+ '<div class="ibx-cfield ibx-cfield--select" data-filled><span class="ibx-cfield__lead"></span>' + label(w.id + '-from', 'InboxFrom', 'InboxComposeShortFrom') + '<select class="ibx-cfield__input ibx-js-from" id="' + w.id + '-from">' + from + '</select>' + ic('chevron-down', 'ibx-cfield__caret') + '</div>'
			+ '<div class="ibx-compose__warn ibx-js-boxwarn" role="status" hidden></div>'
			+ '<div class="ibx-compose__warn ibx-compose__conflict ibx-js-conflict" role="alert" tabindex="-1" hidden></div>'
			+ rcpt('to', 'InboxTo', 'InboxComposeShortTo', false) + rcpt('cc', 'InboxComposeCcLabel', 'InboxComposeCc', !d.cc.length) + rcpt('bcc', 'InboxComposeBccLabel', 'InboxComposeBcc', !d.bcc.length)
			+ '<div class="ibx-cfield ibx-cfield--subject"' + (d.subject ? ' data-filled' : '') + '><span class="ibx-cfield__lead"></span>' + label(w.id + '-subject', 'InboxSubject', 'InboxSubject') + '<input class="ibx-cfield__input ibx-js-subject" aria-label="' + th('InboxSubject') + '" id="' + w.id + '-subject" type="text" autocomplete="off" maxlength="998" value="' + esc(d.subject) + '"></div>'
			+ '<div class="ibx-compose__warn ibx-compose__newthread ibx-js-newthread" role="status" hidden></div>'
			+ '<div class="ibx-compose__tools" role="toolbar" aria-label="' + th('InboxFmtToolbar') + '" aria-controls="' + w.id + '-editor">'
			// Phone (UX fix series): the whole toolbar shown on demand, closed by this button
			+ '<button type="button" class="ibx-btn ibx-btn--icon ibx-compose__toolsclose ibx-js-toolsclose" aria-label="' + th('InboxFmtFullBarClose') + '">' + ic('close') + '</button>'
			+ TOOLS.map(toolButton).join('')
			+ '</div>'
			+ '<div class="ibx-compose__vars ibx-js-vars" role="group" hidden></div>'
			+ '<div class="ibx-compose__dictation ibx-js-dictbar" role="status" hidden></div>'
			+ '<div class="ibx-compose__ai ibx-js-ai" role="region" aria-label="' + th('InboxAi') + '" hidden></div>'
			+ '<div class="ibx-compose__editor ibx-js-editor" id="' + w.id + '-editor"></div>'
			+ '<div class="ibx-compose__sig ibx-js-sig" hidden>'
				// Phone (UX fix series): one line, the preview of the signature on a tap
				+ '<button type="button" class="ibx-compose__sigline ibx-js-sigline" aria-expanded="false">' + ic('signature') + '<span class="ibx-js-signame"></span></button>'
				+ '<iframe sandbox="allow-same-origin" title="' + th('InboxComposeSignature') + '"></iframe><span class="ibx-compose__sigtools">'
				// Changed for this mail only (1.95.0): put in the text, the signature of the identity stays as it is
				+ '<button type="button" class="ibx-btn ibx-btn--icon ibx-btn--sm ibx-js-sigedit" title="' + th('InboxComposeSignatureEditHelp') + '" aria-label="' + th('InboxComposeSignatureEdit') + '">' + ic('edit') + '</button>'
				+ '<button type="button" class="ibx-btn ibx-btn--icon ibx-btn--sm ibx-js-sigoff" title="' + th('InboxComposeSignatureOff') + '" aria-label="' + th('InboxComposeSignatureOff') + '">' + ic('close') + '</button></span></div>'
			+ '<div class="ibx-compose__warn ibx-compose__sigswap ibx-js-sigswap" role="status" hidden><span class="ibx-js-sigswaptext"></span><button type="button" class="ibx-btn ibx-btn--sm ibx-js-sigswapbtn"></button></div>'
			+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--ghost ibx-js-sigadd" hidden>' + ic('signature') + ' ' + th('InboxComposeSignatureOn') + '</button>'
			+ (d.quote ? '<div class="ibx-compose__quote ibx-js-quote"><div class="ibx-compose__quotebar"><button type="button" class="ibx-btn ibx-btn--sm ibx-btn--ghost ibx-js-quotetoggle" aria-expanded="false">··· ' + th(w.mode === 'forward' ? 'InboxComposeShowForward' : 'InboxComposeShowQuote') + '</button>'
				+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--ghost ibx-js-quoteoff">' + th(w.mode === 'forward' ? 'InboxComposeRemoveForward' : 'InboxComposeRemoveQuote') + '</button></div>'
				// Remote pictures taken out of the quote by the server (1.78.0): said, never a choice here
				+ quoteRemovedHtml(d.quote_removed)
				+ '<iframe sandbox="allow-same-origin" hidden title="' + th('InboxComposeQuote') + '"></iframe></div>'
				+ '<button type="button" class="ibx-btn ibx-btn--sm ibx-btn--ghost ibx-js-quoteon" hidden>' + th('InboxComposePutQuoteBack') + '</button>' : '')
			+ '<ul class="ibx-compose__atts ibx-js-atts" hidden aria-label="' + th('InboxAttachments') + '"></ul>'
			// Pieces to record the sending on (and to link the mail sent): the linked ones, the inserted ones (A5) added
			+ '<div class="ibx-compose__record ibx-js-recordbox" role="group" aria-label="' + th('InboxRecordOn') + '"' + ((d.pieces || []).length ? '' : ' hidden') + '>' + ic('event-new') + '<span class="ibx-muted">' + th('InboxRecordOn') + '</span>'
				// Ticked at first when Dolibarr records this type of sending in the agenda by itself (automatic events)
				+ (d.pieces || []).map(pc => '<label class="ibx-check"><input type="checkbox" class="ibx-js-record" value="' + esc(pc.type + ':' + pc.id) + '"' + (pc.auto ? ' checked' : '') + '> ' + esc(pc.kind + ' ' + pc.ref) + '</label>').join('') + '</div>'
			+ '<div class="ibx-compose__drop" hidden>' + ic('attachment') + ' ' + th('InboxComposeDropHere') + '</div>'
			+ '</div>'
			+ '<div class="ibx-window__foot ibx-compose__foot">'
			+ '<span class="ibx-sendsplit"><button type="button" class="ibx-btn ibx-btn--primary ibx-js-send"' + (params.send_shortcut === 'off' ? '' : ' title="' + th('InboxComposeSendKey') + '"') + '>' + ic('sent') + ' ' + th('InboxComposeSend') + '</button>'
			+ '<button type="button" class="ibx-btn ibx-btn--primary ibx-sendsplit__arrow ibx-js-sendlater" aria-haspopup="menu" aria-expanded="false" title="' + th('InboxSendLater') + '" aria-label="' + th('InboxSendLater') + '">' + ic('chevron-down') + '</button></span>'
			+ '<label class="ibx-btn ibx-btn--icon ibx-compose__attachbtn ibx-js-attachbtn" title="' + th('InboxComposeAttach') + '">' + ic('attachment') + '<span class="ibx-sr-only">' + th('InboxComposeAttach') + '</span><span class="ibx-compose__attcount ibx-js-attcount" aria-hidden="true" hidden></span><input type="file" multiple class="ibx-sr-only ibx-js-file"></label>'
			// Insert a piece of Dolibarr (1.83.0): recall, lines, PDF, online links
			+ '<button type="button" class="ibx-btn ibx-btn--icon ibx-js-insertpiece" aria-haspopup="dialog" title="' + th('InboxPieceInsert') + '" aria-label="' + th('InboxPieceInsert') + '">' + ic('piece') + '</button>'
			+ ((d.linked || []).length ? '<button type="button" class="ibx-btn ibx-btn--icon ibx-js-docs" title="' + th('InboxComposeAttachDocs') + '" aria-label="' + th('InboxComposeAttachDocs') + '">' + ic('document') + '</button>' : '')
			+ '<button type="button" class="ibx-btn ibx-btn--icon ibx-js-templates" aria-haspopup="menu" aria-expanded="false" title="' + th('InboxTemplates') + '" aria-label="' + th('InboxTemplates') + '">' + ic('template') + '</button>'
			+ '<span class="ibx-compose__status ibx-js-status" role="status" aria-live="polite"></span>'
			+ '<span class="ibx-spacer"></span>'
			+ '<button type="button" class="ibx-btn ibx-btn--icon ibx-js-cmore" aria-haspopup="menu" aria-expanded="false" aria-label="' + th('InboxMoreActions') + '">' + ic('more') + '</button>'
			+ '<button type="button" class="ibx-btn ibx-btn--icon ibx-js-cdiscard" title="' + th('InboxComposeDiscard') + '" aria-label="' + th('InboxComposeDiscard') + '">' + ic('delete') + '</button>'
			+ '</div>';
	}

	function bind(w) {
		const dlg = w.dlg;
		const paintTitle = () => {
			$('.ibx-js-wtitle', dlg).textContent = titleOf(w);
		};
		w.changed = () => {
			w.dirty = true;
			clearTimeout(w.saveTimer);
			w.saveTimer = setTimeout(() => save(w), SAVE_MS);
			varsFollow(w);
		};
		dlg.addEventListener('pointerdown', () => front(w));
		$('.ibx-js-subject', dlg).addEventListener('input', e => {
			e.target.closest('.ibx-cfield').toggleAttribute('data-filled', e.target.value !== '');
			paintTitle();
			w.changed();
		});
		$('.ibx-js-from', dlg).addEventListener('change', () => {
			paintAiButton(w);
			paintDictateButton(w);
			paintSignature(w);
			paintBoxWarning(w);
			w.changed();
			// The templates offered follow the mailbox of the identity; the variables its name and address
			w.templates = null;
			varsFollow(w, true);
			// Its default template (1.118.0), while the text is untouched
			if (w.defaultTpl && untouched(w)) {
				applyDefault(w, true);
			}
		});
		dlg.addEventListener('click', e => {
			const show = e.target.closest('.ibx-js-showrow');
			const hide = e.target.closest('.ibx-js-hiderow');
			if (show) {
				$('[data-kind="' + show.dataset.show + '"]', dlg).hidden = false;
				show.hidden = true;
				w[show.dataset.show].focus();
			} else if (hide) {
				// The field goes, with its addresses; « Undo » puts them back
				const kind = hide.dataset.hide;
				const old = w[kind].clear();
				$('[data-kind="' + kind + '"]', dlg).hidden = true;
				$('[data-show="' + kind + '"]', dlg).hidden = false;
				w.to.focus();
				if (old.length) {
					w.changed();
					toast(t(kind === 'cc' ? 'InboxComposeCcRemoved' : 'InboxComposeBccRemoved', old.length), { action: t('InboxUndo'), onAction: () => {
						$('[data-kind="' + kind + '"]', dlg).hidden = false;
						$('[data-show="' + kind + '"]', dlg).hidden = true;
						w[kind].add(old);
					} });
				}
			}
		});
		$('.ibx-js-toolsclose', dlg).addEventListener('click', () => fullTools(w, false));
		$('.ibx-compose__tools', dlg).addEventListener('click', e => {
			const b = e.target.closest('[data-cmd]');
			if (!b || (w.sourceMode && b.dataset.cmd !== 'source')) {
				return;
			}
			const cmd = b.dataset.cmd;
			const ed = w.editor;
			if (cmd === 'link') {
				linkDialog(w);
			} else if (cmd === 'source') {
				toggleSource(w);
			} else if (cmd === 'ai') {
				aiToggle(w);
			} else if (cmd === 'dictate') {
				dictateToggle(w);
			} else if (cmd === 'colorApply' || cmd === 'backgroundApply') {
				const kind = cmd === 'colorApply' ? 'color' : 'background';
				ed.exec(kind, ed.styleOf && ed.styleOf(kind) ? '' : colorState()[kind]);
				paintColorButtons(w);
			} else if (cmd === 'color' || cmd === 'background') {
				colorMenu(w, b, cmd);
			} else if (cmd === 'align') {
				popMenu(b, ['left', 'center', 'right'].map(v => ({ label: t('InboxFmtAlign_' + v), icon: 'fmt-align-' + v, checked: ed.isActive('align', v), run: () => ed.exec('align', v) })), null, true);
			} else if (cmd === 'table') {
				// Out of a table the button inserts one at once; in a table it opens the menu of the table
				if (ed.isActive('table')) {
					popMenu(b, tableItems(w), null, true);
				} else {
					ed.exec('tableInsert');
				}
			} else {
				ed.exec(cmd);
			}
		});
		$('.ibx-js-sigoff', dlg).addEventListener('click', () => {
			w.signature = false;
			paintSignature(w);
			w.changed();
		});
		$('.ibx-js-sigadd', dlg).addEventListener('click', () => {
			w.signature = true;
			paintSignature(w);
			w.changed();
		});
		$('.ibx-js-sigedit', dlg).addEventListener('click', () => signatureEdit(w));
		// Identity changed after the signature was changed: the one of the new identity in its place (Ctrl+Z), or none
		$('.ibx-js-sigswapbtn', dlg).addEventListener('click', () => {
			const id = identityOf(w);
			if ((id.signature || '').trim()) {
				w.editor.setSignature(id.signature);
				w.sigEditedFor = id.id;
			} else {
				w.editor.removeSignature();
				w.signature = true;
			}
			paintSignature(w);
			w.changed();
		});
		const q = $('.ibx-js-quote', dlg);
		if (q) {
			$('.ibx-js-quotetoggle', q).addEventListener('click', e => {
				const f = $('iframe', q);
				f.hidden = !f.hidden;
				if (!f.hidden && !f.srcdoc) {
					f.srcdoc = srcdoc(w.data.quote);
				}
				e.currentTarget.setAttribute('aria-expanded', String(!f.hidden));
			});
			$('.ibx-js-quoteoff', q).addEventListener('click', () => {
				w.quote = false;
				q.hidden = true;
				$('.ibx-js-quoteon', dlg).hidden = false;
				w.changed();
			});
			$('.ibx-js-quoteon', dlg).addEventListener('click', e => {
				w.quote = true;
				q.hidden = false;
				e.currentTarget.hidden = true;
				w.changed();
			});
		}
		$('.ibx-js-file', dlg).addEventListener('change', e => {
			addFiles(w, e.target.files);
			e.target.value = '';
		});
		$('.ibx-js-atts', dlg).addEventListener('click', async e => {
			const view = e.target.closest('.ibx-js-attview');
			if (view) {
				const files = w.attachments.filter(a => !a.pending && a.scan !== 'infected');
				I.viewComposeFiles(w.token, $('.ibx-js-subject', w.dlg).value, files, Math.max(0, files.findIndex(a => a.id === view.dataset.id)));
				return;
			}
			const b = e.target.closest('.ibx-js-unattach');
			if (!b) {
				return;
			}
			try {
				await post('compose', 'unattach', { compose: w.token, id: b.dataset.id });
				w.attachments = w.attachments.filter(a => a.id !== b.dataset.id);
				paintAttachments(w);
				w.changed();
			} catch (err) {
				toast(err.message, { error: true });
			}
		});
		// Files dropped on the window: attachments
		let depth = 0;
		const drop = $('.ibx-compose__drop', dlg);
		dlg.addEventListener('dragenter', e => {
			if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
				depth++;
				drop.hidden = false;
				// The signature and the quote are frames: entering one would leave the window for the browser
				// (the drop zone gone, the file lost in the frame). No pointer on them while a file is carried.
				dlg.classList.add('is-dragging');
			}
		});
		const dragEnd = () => {
			depth = 0;
			drop.hidden = true;
			dlg.classList.remove('is-dragging');
		};
		dlg.addEventListener('dragleave', () => {
			depth = Math.max(0, depth - 1);
			if (!depth) {
				dragEnd();
			}
		});
		// Drag cancelled (Esc) or dropped elsewhere: the zone never stays shown
		document.addEventListener('dragend', dragEnd);
		window.addEventListener('blur', () => {
			if (depth) {
				dragEnd();
			}
		});
		dlg.addEventListener('dragover', e => {
			if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
				e.preventDefault();
			}
		});
		dlg.addEventListener('drop', e => {
			if (e.dataTransfer && e.dataTransfer.files.length) {
				e.preventDefault();
				dragEnd();
				addFiles(w, e.dataTransfer.files);
			}
		});
		$('.ibx-js-send', dlg).addEventListener('click', () => send(w));
		$('.ibx-js-sendlater', dlg).addEventListener('click', e => laterMenu(w, e.currentTarget));
		$('.ibx-js-cdiscard', dlg).addEventListener('click', () => discard(w));
		$('.ibx-js-cmore', dlg).addEventListener('click', e => moreMenu(w, e.currentTarget));
		$('.ibx-js-sigline', dlg).addEventListener('click', e => {
			const box = $('.ibx-js-sig', dlg);
			const open = !box.classList.contains('is-open');
			box.classList.toggle('is-open', open);
			e.currentTarget.setAttribute('aria-expanded', open ? 'true' : 'false');
			if (open) {
				const f = $('iframe', box);
				f.srcdoc = f.srcdoc;
			}
		});
		$('.ibx-js-templates', dlg).addEventListener('click', e => templateMenu(w, e.currentTarget));
		$('.ibx-js-insertpiece', dlg).addEventListener('click', () => pieceDialog(w));
		const docs = $('.ibx-js-docs', dlg);
		if (docs) {
			docs.addEventListener('click', () => documentsDialog(w));
		}
		$('.ibx-js-cclose', dlg).addEventListener('click', () => close(w));
		$('.ibx-js-cmin', dlg).addEventListener('click', () => minimize(w));
		const detachBtn = $('.ibx-js-cdetach', dlg);
		if (detachBtn) {
			detachBtn.addEventListener('click', () => detach(w));
		}
		/*
		 * Whole screen, or back (1.151.0): the geometry inline (still movable and resizable); a writing kept in the row
		 * at the bottom right goes back to it
		 */
		const toggleMax = () => {
			if (dlg.classList.contains('ibx-window--maximized')) {
				return;
			}
			if (dlg.dataset.snap === 'max' && w.dockedBefore) {
				I.snapWindow(dlg, null);
				w.dockedBefore = false;
				w.moved = false;
				Object.assign(dlg.style, { left: '', top: '', right: '', bottom: '' });
			} else {
				if (!dlg.dataset.snap) {
					w.dockedBefore = !w.moved;
				}
				w.moved = true;
				I.toggleMaxWindow(dlg);
			}
			place();
		};
		$('.ibx-js-cmax', dlg).addEventListener('click', toggleMax);
		dlg.addEventListener('keydown', e => {
			if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && params.send_shortcut !== 'off') {
				e.preventDefault();
				send(w);
			} else if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K') && e.target.closest('.ibx-compose__editor')) {
				e.preventDefault();
				linkDialog(w);
			} else if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
				e.preventDefault();
				save(w, true);
			} else if (e.key === 'F7' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
				e.preventDefault();
				aiCorrect(w);
			}
			// Keys of the list never act from inside a writing
			e.stopPropagation();
		});
		dlg.addEventListener('cancel', e => {
			e.preventDefault();
		});
		// The bar moves the window (pointer); a moved window keeps its place; against an edge, snapped (1.151.0)
		const bar = $('.ibx-window__bar', dlg);
		bar.addEventListener('pointerdown', e => {
			if (e.button !== 0 || e.target.closest('button') || dlg.classList.contains('ibx-window--maximized') || window.innerWidth < 640) {
				return;
			}
			I.dragWindow(dlg, bar, e, {
				minVisible: 120,
				onMove: () => {
					w.moved = true;
					w.dockedBefore = false;
				},
				onDone: () => place(),
			});
		});
		bar.addEventListener('dblclick', e => {
			if (!e.target.closest('button') && window.innerWidth >= 640) {
				toggleMax();
			}
		});
		paintTitle();
		/*
		 * Size from every edge and corner; kept for the next writings. In the row at the bottom right the window grows
		 * from the top and the left; by the bottom or the right it leaves the row (moved, 1.151.1)
		 */
		$$('.ibx-compose__grip', dlg).forEach(g => g.addEventListener('pointerdown', e => {
			if (dlg.classList.contains('ibx-window--maximized')) {
				return;
			}
			e.preventDefault();
			// Snapped: resized, it is no longer (the size given is kept, the place too)
			if (dlg.dataset.snap) {
				I.unsnapKeep(dlg);
				w.dockedBefore = false;
			}
			const r0 = dlg.getBoundingClientRect();
			const x0 = e.clientX;
			const y0 = e.clientY;
			const dir = g.dataset.grip;
			if (!w.moved && /[es]/.test(dir)) {
				w.moved = true;
				w.dockedBefore = false;
				Object.assign(dlg.style, { left: Math.round(r0.left) + 'px', top: Math.round(r0.top) + 'px', right: 'auto', bottom: 'auto' });
			}
			g.setPointerCapture(e.pointerId);
			const move = ev => {
				if (dir.includes('e')) {
					w.width = Math.round(Math.max(320, Math.min(window.innerWidth - r0.left, r0.width + ev.clientX - x0)));
					dlg.style.width = w.width + 'px';
				}
				if (dir.includes('s')) {
					w.height = Math.round(Math.max(260, Math.min(window.innerHeight - r0.top, r0.height + ev.clientY - y0)));
					dlg.style.height = w.height + 'px';
				}
				if (dir.includes('w')) {
					const width = Math.max(320, Math.min(r0.right - 8, r0.width + x0 - ev.clientX));
					w.width = Math.round(width);
					dlg.style.width = w.width + 'px';
					if (w.moved) {
						dlg.style.left = (r0.right - width) + 'px';
					}
				}
				if (dir.includes('n')) {
					const height = Math.max(260, Math.min(r0.bottom - 8, r0.height + y0 - ev.clientY));
					w.height = Math.round(height);
					dlg.style.height = w.height + 'px';
					if (w.moved) {
						dlg.style.top = (r0.bottom - height) + 'px';
					}
				}
			};
			const up = () => {
				g.removeEventListener('pointermove', move);
				g.removeEventListener('pointerup', up);
				if (w.width || w.height) {
					const size = { w: w.width || Math.round(r0.width), h: w.height || Math.round(r0.height) };
					params.compose_size = JSON.stringify(size);
					post('userparam', 'set', { param: 'compose_size', value: params.compose_size }).catch(() => {});
				}
				place();
			};
			g.addEventListener('pointermove', move);
			g.addEventListener('pointerup', up);
		}));
	}

	/**
	 * Open a writing
	 * @param {object} o {mode: new|reply|replyall|replylist|forward|forward_attach|draft, mail, account, to, cc, subject}
	 * @returns {Promise<object|null>}
	 */
	async function compose(o, e) {
		o = o || {};
		// Ctrl+click, middle click (1.148.0): in a window of its own; in the page when the browser blocks it
		if (e && I.wantsWindow && I.wantsWindow(e) && !o.restore) {
			if (await composeWindow(o)) {
				return null;
			}
		}
		const mode = o.mode || 'new';
		const same = o.mail ? writings.find(x => x.source === o.mail && x.mode === mode) : null;
		if (same) {
			restore(same);
			return same;
		}
		let d = o.restore || null;
		if (!d) {
			try {
				d = await post('compose', 'open', { mode, mail: o.mail || 0, account: o.account || 0 });
			} catch (err) {
				toast(err.message, { error: true });
				return null;
			}
		}
		if (o.to) {
			d.to = d.to.concat(parseList(o.to));
		}
		if (o.cc) {
			d.cc = d.cc.concat(parseList(o.cc));
		}
		if (o.bcc) {
			d.bcc = d.bcc.concat(parseList(o.bcc));
		}
		if (o.subject && !d.subject) {
			d.subject = o.subject;
		}
		if (o.html && !d.html) {
			d.html = o.html;
		} else if (o.body && !d.html) {
			d.html = String(o.body).split(/\r?\n/).map(l => '<p>' + esc(l) + '</p>').join('');
		}
		const w = { id: 'ibx-cw' + (++seq), token: d.compose || d.token, mode: d.mode || mode, source: o.mail || (d.source ? d.source.mail : 0), data: d, attachments: (d.attachments || []).slice(),
			quote: !!d.quote && !d.quote_off, signature: !d.signature_off, receipt: !!d.receipt, dirty: !!o.restore, saved: !!d.draft,
			newThread: !!d.new_thread, firstSubject: d.subject || '' };
		w.token = d.token;
		const dlg = document.createElement('dialog');
		dlg.className = 'ibx-window ibx-compose' + (I.popup ? ' ibx-window--maximized ibx-compose--popup' : '');
		dlg.setAttribute('aria-labelledby', w.id + '-title');
		w.dlg = dlg;
		dlg.innerHTML = html(w);
		document.body.appendChild(dlg);
		I.mount(dlg);
		w.to = recipients(w, 'to', d.to);
		w.cc = recipients(w, 'cc', d.cc);
		w.bcc = recipients(w, 'bcc', d.bcc);
		[$('.ibx-js-sig iframe', dlg), $('.ibx-js-quote iframe', dlg)].filter(Boolean).forEach(fitFrame);
		bind(w);
		writings.push(w);
		dlg.show();
		front(w);
		place();
		paintSignature(w);
		paintAttachments(w);
		paintBoxWarning(w);
		paintNewThread(w);
		$('.ibx-js-subject', dlg).addEventListener('input', () => paintNewThread(w));
		dlg.addEventListener('click', e => {
			if (e.target.closest('.ibx-js-newthreadon')) {
				setNewThread(w, true);
			} else if (e.target.closest('.ibx-js-newthreadoff')) {
				setNewThread(w, false);
			}
		});
		if (d.quote && d.quote_off) {
			const q = $('.ibx-js-quote', dlg);
			q.hidden = true;
			$('.ibx-js-quoteon', dlg).hidden = false;
		}
		// Name of a signature changed for this mail, over it in the text (css of the editor of inbox)
		$('.ibx-js-editor', dlg).style.setProperty('--ibx-sig-label', JSON.stringify(t('InboxComposeSignatureEditedLabel')));
		try {
			w.editor = await I.editors.create($('.ibx-js-editor', dlg), { html: d.html || '', placeholder: t('InboxComposePlaceholder'), label: t('InboxComposeBody'), varToText: true,
				nativeTools: $('.ibx-compose__tools', dlg), signatureLabel: t('InboxComposeSignatureEditedLabel') });
		} catch (e) {
			status(w, t('InboxComposeEditorFailed'), true);
			w.editor = { getHtml: () => '', isEmpty: () => true, destroy() {}, focus() {}, exec() {}, isActive: () => false, on() {} };
		}
		// CKEditor with its own toolbar and menu (1.94.0): the bar of inbox keeps voice typing and the AI only
		if (w.editor.getCapabilities && w.editor.getCapabilities().nativeToolbar) {
			$('.ibx-compose__tools', dlg).classList.add('ibx-tools--native');
		}
		paintColorButtons(w);
		paintTableButton(w);
		// A draft whose signature was changed for it: kept in its text, for the identity it was written with
		if (w.editor.hasSignature && w.editor.hasSignature()) {
			w.sigEditedFor = identityOf(w).id;
		}
		paintSignature(w);
		// A draft with variables of a template: they follow the recipient again (piece: the newest linked one)
		if (w.editor.variables && w.editor.variables().length) {
			const linked = d.linked || [];
			w.tpl = { id: 0, lang: '', piece: linked.length ? linked[0].type + ':' + linked[0].id : '', pieces: linked, kind: '', subjectRaw: '', subject: null, to: refTo(w), identity: +$('.ibx-js-from', dlg).value };
			paintVars(w);
		}
		if (w.editor.on) {
			w.editor.on('notice', n => {
				if (n && n.code === 'picture_too_big') {
					toast(t('InboxComposePictureTooBig', n.name || '', '5 MB'), { error: true });
				}
			});
		}
		const edBox = $('.ibx-js-editor', dlg);
		edBox.addEventListener('contextmenu', e => {
			// Shift: the menu of the browser, always (interface §6 bis); outside a table too (spelling)
			if (e.shiftKey || !e.target.closest('td, th')) {
				return;
			}
			e.preventDefault();
			w.editor.placeAt(e.clientX, e.clientY);
			textMenu(w, e.clientX, e.clientY);
		});
		edBox.addEventListener('keydown', e => {
			if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
				e.preventDefault();
				const box = w.editor.selectionBox();
				textMenu(w, box ? box.left : 100, box ? box.bottom + 4 : 100);
			}
		});
		['mouseup', 'keyup'].forEach(ev => edBox.addEventListener(ev, () => setTimeout(() => bubble(w), 0)));
		w.editor.on('blur', () => setTimeout(() => bubble(w), 150));
		$('.ibx-compose__body', dlg).addEventListener('scroll', () => bubble(w), { passive: true });
		// The keyboard of a phone opened, closed or the page panned: the strip and the whole toolbar follow it
		if (window.visualViewport) {
			const vv = window.visualViewport;
			const follow = () => {
				if (w.closed) {
					vv.removeEventListener('resize', follow);
					vv.removeEventListener('scroll', follow);
					return;
				}
				keyboardInset(w);
				if (w.bubble && !w.bubble.hidden) {
					bubble(w);
				}
			};
			vv.addEventListener('resize', follow);
			vv.addEventListener('scroll', follow);
		}
		// A click in the empty space of the writing (under the signature): the cursor at the end of the text
		$('.ibx-compose__body', dlg).addEventListener('mousedown', e => {
			if (e.target === e.currentTarget) {
				e.preventDefault();
				w.editor.focus('end');
			}
		});
		paintAiButton(w);
		paintDictateButton(w);
		// Escape stops the voice typing
		dlg.addEventListener('keydown', e => {
			if (e.key === 'Escape' && w.rec) {
				e.stopPropagation();
				dictateStop(w);
			}
		}, true);
		w.editor.on('change', ev => {
			paintColorButtons(w);
			paintTableButton(w);
			// The changed signature removed from the text by hand: the one of the identity offered again
			if (w.editor.hasSignature && w.sigEditedShown !== w.editor.hasSignature()) {
				paintSignature(w);
			}
			const al = $('[data-cmd="align"] .ibx-tbtn__icon', dlg);
			const now = ['center', 'right'].find(v => w.editor.isActive('align', v)) || 'left';
			if (al && al.dataset.align !== now) {
				al.dataset.align = now;
				al.innerHTML = ic('fmt-align-' + now);
			}
			if ((w.bubble && !w.bubble.hidden) || (w.imgBubble && !w.imgBubble.hidden) || window.matchMedia('(max-width: 39.9375rem)').matches) {
				bubble(w);
			}
			$$('.ibx-compose__tools [aria-pressed]:not([data-cmd="source"]):not(.ibx-splitbtn__main)', dlg).forEach(b => b.setAttribute('aria-pressed', String(w.editor.isActive(b.dataset.cmd))));
			if (!ev || !ev.selection) {
				w.changed();
			}
		});
		// Default template of a new mail or of an answer (1.118.0): only on an empty text (not a mailto: body)
		if (!o.restore && ['new', 'reply', 'replyall', 'replylist'].includes(w.mode) && w.editor.isEmpty()) {
			w.defaultTpl = { id: 0, level: '' };
			applyDefault(w, false);
		}
		// The cursor where the user writes: the first empty field, else the text
		if (!d.to.length && mode !== 'draft' && mode !== 'editnew') {
			w.to.focus();
		} else {
			w.editor.focus('start');
		}
		Dolibarr.executeHook('inbox:compose:open', { mode, source: w.source, token: w.token });
		return w;
	}

	// A writing is never lost: saved when the tab goes to the background, a warning when the tab closes unsaved
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'hidden') {
			writings.forEach(w => save(w));
		}
	});
	window.addEventListener('beforeunload', e => {
		if (writings.some(w => (w.dirty && hasContent(w)) || w.saving || w.sending)) {
			e.preventDefault();
			e.returnValue = '';
		}
	});
	window.addEventListener('resize', () => place());

	// ---------- Writing in a window of its own (1.148.0) ----------
	/**
	 * Ctrl+click on « New mail », « Reply »...: the same writing in a browser window of its own
	 * (index.php?window=compose). Only what opens it goes in the address (mode, mail, mailbox, recipient).
	 * @param {object} o As compose()
	 * @returns {Promise<boolean>} false: blocked by the browser
	 */
	async function composeWindow(o) {
		const q = new URLSearchParams({ window: 'compose', mode: o.mode || 'new' });
		if (o.mail) {
			q.set('mail', String(o.mail));
		}
		if (o.account) {
			q.set('account', String(o.account));
		}
		if (o.to) {
			q.set('to', String(o.to));
		}
		return !!(await I.openWindow(location.pathname + '?' + q.toString(), 'compose'));
	}

	/** Channel of the writings moved to a window of their own: the page gives, the window takes (nothing on the disk) */
	const handoffChannel = () => ('BroadcastChannel' in window ? new BroadcastChannel(I.scope('inbox-handoff')) : null);

	/**
	 * ⧉ of a writing: it moves to a window of its own with what was typed, its recipients, its attachments (same
	 * writing on the server). Removed from the page only once the window has it; kept there otherwise.
	 * @param {object} w Writing
	 */
	async function detach(w) {
		const bc = handoffChannel();
		if (!bc || w.sending) {
			return;
		}
		const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
		let done = false;
		const stop = () => {
			clearTimeout(timer);
			bc.close();
		};
		const timer = setTimeout(() => {
			if (!done) {
				stop();
				toast(t('InboxComposeHandoffFailed'), { error: true });
			}
		}, 10000);
		bc.onmessage = ev => {
			const msg = ev.data || {};
			if (msg.id !== id) {
				return;
			}
			if (msg.type === 'ask') {
				const d = data(w);
				bc.postMessage({ type: 'give', id, data: Object.assign({}, w.data, {
					token: w.token, compose: w.token, identity: d.identity, to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, html: d.html,
					quote_off: w.quote ? 0 : 1, signature_off: w.signature ? 0 : 1, receipt: d.receipt, new_thread: d.new_thread, attachments: w.attachments.filter(a => !a.pending),
					detached: { mode: w.mode, source: w.source, saved: !!w.saved, dirty: !!w.dirty },
				}) });
			} else if (msg.type === 'taken') {
				// The window has it: gone from the page, never closed on the server (the same writing goes on there)
				done = true;
				stop();
				w.closed = true;
				dictateStop(w);
				finish(w);
			}
		};
		if (!await I.openWindow(location.pathname + '?window=compose&handoff=' + encodeURIComponent(id), 'compose')) {
			stop();
		}
	}

	/** A window of its own: closed once nothing is left in it (writing, bar of a sending), the toast seen first */
	let popupTimer = 0;
	function popupDone() {
		if (!I.popup) {
			return;
		}
		clearTimeout(popupTimer);
		popupTimer = setTimeout(() => {
			if (!writings.length && !bars.size) {
				window.close();
			}
		}, 1500);
	}

	/** Title of a window of its own: the subject, else « New mail » */
	function popupTitle() {
		const w = writings[0];
		const subject = w ? $('.ibx-js-subject', w.dlg).value.trim() : '';
		document.title = (subject || t('InboxNewMail')) + ' - ' + t('InboxAppName');
	}

	/** Said in the empty window when the writing could not open */
	function popupFailed(text) {
		$('#ibx-app').innerHTML = '<div class="ibx-empty">' + ic('warning', 'ibx-empty__icon') + '<div>' + esc(text) + '</div></div>';
	}

	Dolibarr.on('inbox:app:popup', async ctx => {
		if (ctx.kind !== 'compose') {
			return;
		}
		const q = ctx.params;
		document.title = t('InboxNewMail') + ' - ' + t('InboxAppName');
		if (!I.ctx('INBOX_CAN_SEND', false)) {
			popupFailed(t('InboxComposeNoIdentity'));
			return;
		}
		let w = null;
		const handoff = q.get('handoff') || '';
		if (handoff) {
			const bc = handoffChannel();
			const d = bc ? await new Promise(resolve => {
				const timer = setTimeout(() => resolve(null), 8000);
				bc.onmessage = ev => {
					const msg = ev.data || {};
					if (msg.id === handoff && msg.type === 'give') {
						clearTimeout(timer);
						resolve(msg.data);
					}
				};
				bc.postMessage({ type: 'ask', id: handoff });
			}) : null;
			if (!d) {
				if (bc) {
					bc.close();
				}
				popupFailed(t('InboxComposeHandoffFailed'));
				return;
			}
			w = await compose({ restore: d, mail: d.detached.source, mode: d.detached.mode });
			if (w) {
				w.mode = d.detached.mode;
				w.source = d.detached.source;
				w.saved = d.detached.saved;
				w.dirty = d.detached.dirty;
				bc.postMessage({ type: 'taken', id: handoff });
			}
			bc.close();
		} else {
			w = await compose({ mode: q.get('mode') || 'new', mail: +(q.get('mail') || 0), account: +(q.get('account') || 0), to: q.get('to') || '' });
		}
		if (!w) {
			popupFailed(t('InboxComposeHandoffFailed'));
			return;
		}
		popupTitle();
		$('.ibx-js-subject', w.dlg).addEventListener('input', popupTitle);
	});
	// Closed by the browser with something not saved: the browser asks first (a sending in its delay leaves anyway)
	window.addEventListener('beforeunload', e => {
		if (I.popup && writings.some(x => x.dirty && !x.closed && hasContent(x))) {
			e.preventDefault();
			e.returnValue = '';
		}
	});

	I.compose = compose;
	/**
	 * A mailto: link (RFC 6068) written in inbox: to, cc, bcc, subject, body
	 * @param {string} href
	 * @returns {Promise<object|null>}
	 */
	I.composeMailto = href => {
		const m = String(href || '').match(/^mailto:([^?]*)(?:\?(.*))?$/i);
		if (!m) {
			return Promise.resolve(null);
		}
		let to = '';
		try {
			to = decodeURIComponent(m[1] || '');
		} catch (e) {
			// Badly encoded address: the writing opens without it
			to = '';
		}
		const o = { mode: 'new', to };
		new URLSearchParams(m[2] || '').forEach((v, k) => {
			k = k.toLowerCase();
			if (k === 'to') {
				o.to = (o.to ? o.to + ',' : '') + v;
			} else if (['cc', 'subject', 'body'].includes(k)) {
				// No « bcc »: a link never adds a hidden recipient (audit INBX-029)
				o[k] = v;
			}
		});
		// Addresses only: a name written by the page or the mail of the link (« boss@company.com » <someone@else>)
		// would be the only thing shown in the chip (audit INBX-102)
		const bare = list => parseList(list).map(a => a.email).filter(Boolean).join(', ');
		o.to = bare(o.to);
		if (o.cc) {
			o.cc = bare(o.cc);
		}
		return compose(o);
	};
	/** Mail answered in the writing in front (presence « is writing an answer ») */
	I.composeWriting = () => {
		const w = writings.find(x => x.dlg.classList.contains('is-front') && x.source && x.mode !== 'draft' && x.mode !== 'unsubscribe' && !x.closed);
		return w ? w.source : 0;
	};
})();
