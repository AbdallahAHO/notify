-- kit: guards step 3 sha256 8938bc077748a67f3b54cf3b2616e2e8bbb54cad829b6690c5d6e4e1df6f4f83
create index if not exists kit_guards_expires_at on kit_guards (expires_at);
insert or ignore into kit_migrations (feature, step, applied_at) values ('guards', 3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
