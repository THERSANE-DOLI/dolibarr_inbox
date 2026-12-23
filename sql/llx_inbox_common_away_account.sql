-- Copyright (C) 2026	John BOTELLA
--
-- This program is free software: you can redistribute it and/or modify
-- it under the terms of the GNU General Public License as published by
-- the Free Software Foundation, either version 3 of the License, or
-- (at your option) any later version.
--
-- This program is distributed in the hope that it will be useful,
-- but WITHOUT ANY WARRANTY; without even the implied warranty of
-- MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
-- GNU General Public License for more details.
--
-- You should have received a copy of the GNU General Public License
-- along with this program.  If not, see https://www.gnu.org/licenses/.

-- Mailboxes of a common out of office (1.187.0). status: 1 in, 0 taken out by the managers of the common out of
-- office, 9 taken out by a manager of the mailbox (never put back by the others). written: the script of the mailbox
-- on its server holds it, so it may answer.
CREATE TABLE llx_inbox_common_away_account(
	rowid integer AUTO_INCREMENT PRIMARY KEY NOT NULL,
	fk_common_away integer NOT NULL,
	fk_account integer NOT NULL,
	status smallint DEFAULT 1 NOT NULL,
	written smallint DEFAULT 0 NOT NULL,
	date_notified datetime DEFAULT NULL,
	fk_user_out integer DEFAULT NULL,
	date_out datetime DEFAULT NULL
) ENGINE=innodb;
