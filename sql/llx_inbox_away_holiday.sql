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

-- Approved leaves followed for the out of office of the personal mailboxes (1.189.0). old_*: dates of the leave before it
-- was moved or cancelled; step: reminders already made (0 to 3); fk_notification: its line in the bell
CREATE TABLE llx_inbox_away_holiday(
	rowid integer AUTO_INCREMENT PRIMARY KEY NOT NULL,
	entity integer DEFAULT 1 NOT NULL,
	fk_holiday integer NOT NULL,
	fk_account integer NOT NULL,
	fk_user integer NOT NULL,
	date_from date DEFAULT NULL,
	date_to date DEFAULT NULL,
	step smallint DEFAULT 0 NOT NULL,
	skipped smallint DEFAULT 0 NOT NULL,
	old_from date DEFAULT NULL,
	old_to date DEFAULT NULL,
	old_told smallint DEFAULT 0 NOT NULL,
	old_skipped smallint DEFAULT 0 NOT NULL,
	fk_notification integer DEFAULT NULL
) ENGINE=innodb;
