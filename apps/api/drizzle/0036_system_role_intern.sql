-- K69 系统角色加第四档 intern（实习生）：users.system_role 的 CHECK 加 'intern'。
-- SQLite 无法就地改 CHECK。这里用「列级替换」，不要照搬 0035 的重建表写法——
-- users 被 34 张表的 65 处外键引用：foreign_keys=ON 下 DROP TABLE users 会先做隐式 DELETE，
-- 把子表的 ON DELETE SET NULL 列（归属人 / 创建人 / 修改人…）全部清空、级联子表直接丢行。
-- 列级替换不重建表，行、rowid、索引、外键都不动。
-- DROP COLUMN 前置条件（已核对）：system_role 无索引 / 视图 / 触发器 / 外键引用，仅本列自带 CHECK；
-- 需 SQLite ≥ 3.35（better-sqlite3 内置 3.53）。副作用：该列挪到列尾，访问一律按列名，无影响。
CREATE TABLE _system_role_stash (user_id INTEGER PRIMARY KEY, system_role TEXT);

INSERT INTO _system_role_stash (user_id, system_role)
SELECT id, system_role FROM users;

ALTER TABLE users DROP COLUMN system_role;
ALTER TABLE users ADD COLUMN system_role TEXT
  CHECK (system_role IN ('admin','operator','assistant','intern'));

UPDATE users
SET system_role = (SELECT system_role FROM _system_role_stash WHERE user_id = users.id);

DROP TABLE _system_role_stash;
