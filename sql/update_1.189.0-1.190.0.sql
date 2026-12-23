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

-- Message of a common out of office with its layout (1.190.0): is_html 0 for those written before, sent as they are
ALTER TABLE llx_inbox_common_away MODIFY COLUMN message mediumtext;
ALTER TABLE llx_inbox_common_away ADD COLUMN is_html smallint DEFAULT 0 NOT NULL;
