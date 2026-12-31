-- kit: guards step 2 sha256 7404578c68c186f66c60bfab16c25037a8c783fdfa47bdb2dcb290fd27e6eca9
delete from kit_guards where kind = 'key' and value <> '';
insert or ignore into kit_migrations (feature, step, applied_at) values ('guards', 2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
