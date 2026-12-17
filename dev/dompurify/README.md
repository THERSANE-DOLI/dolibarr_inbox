# DOMPurify (HTML of a mail cleaned in the browser, Dolibarr.tools.inbox.safeHtml)

- Package: dompurify 3.5.1, licence Apache-2.0 or MPL-2.0 (js/vendor/dompurify/LICENSE), https://github.com/cure53/DOMPurify
- Taken on 2026-12-17 from https://registry.npmjs.org/dompurify/-/dompurify-3.5.1.tgz
- Integrity of the archive (npm): sha512-9fRTM0QJhaSDzR2y4Ym59AW3J3wvNIsQrFQmDilCsExEA/Daks2t5UXh75tE38PB7v8S2/3+JP1UT89Zo9YvEg==
- File kept: package/dist/purify.min.js, unchanged, sha256 a13be6d8a4a810f42894a3112b219d642e403146100afee22d923a0ae9476d64
- Loaded by index.php before js/inbox-safe.js; update with dev/dompurify/update.sh <version>
- TODO core: when inbox moves to the core, the library goes to htdocs/public/includes/dompurify/ (+ line in COPYRIGHT),
  loaded by the core, and safeHtml() becomes Dolibarr.tools.safeHtml
