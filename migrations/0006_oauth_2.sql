-- kit: oauth step 2 sha256 d904eb33ed5baeb7e67fb629b4528dfe3723ff5c191be091898e97440d3397f3
create index if not exists oauth_expires_at on oauth (expires_at);
insert or ignore into kit_migrations (feature, step, applied_at) values ('oauth', 2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
