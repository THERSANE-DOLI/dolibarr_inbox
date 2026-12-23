#!/bin/sh
# Deliver a mail to a test mailbox as a mail server does, its Sieve script run (IMAP APPEND does not run it): rules and
# automatic answers for real. The answers go to Mailpit only (http://127.0.0.1:18025). Needs dev/dovecot/run.sh.
# Usage: dev/dovecot/deliver.sh devis@inbox-test.invalid client@example.invalid < mail.eml
case "$1" in
	*@inbox-test.invalid) ;;
	*) echo "Test mailboxes only (@inbox-test.invalid)" >&2; exit 1 ;;
esac
exec docker exec -i inbox-dovecot /usr/lib/dovecot/dovecot-lda -d "$1" -f "${2:-client@example.invalid}" \
	-o submission_host=inbox-mailpit:1025 -o postmaster_address=postmaster@inbox-test.invalid -o mail_plugins=sieve
