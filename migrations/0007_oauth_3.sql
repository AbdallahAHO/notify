-- kit: oauth step 3 sha256 6631df3e8d456149c1d05ac3c3356f43fc4e00a485f98996fd964e91a1fa3771
create index if not exists oauth_tasks_by_owner on oauth (json_extract(value, '$.owner'), json_extract(value, '$.task.status.timestamp') desc, id desc) where kind = 'a2a-task';
insert or ignore into kit_migrations (feature, step, applied_at) values ('oauth', 3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
