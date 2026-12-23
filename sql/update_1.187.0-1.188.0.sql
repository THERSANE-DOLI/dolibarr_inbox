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

-- Common out of office in several languages (1.188.0): language of the message, and the others (JSON, lang and text)
ALTER TABLE llx_inbox_common_away ADD COLUMN lang varchar(8) DEFAULT NULL;
ALTER TABLE llx_inbox_common_away ADD COLUMN translations mediumtext DEFAULT NULL;
