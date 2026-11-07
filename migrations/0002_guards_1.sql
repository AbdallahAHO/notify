-- kit: guards step 1 sha256 001b0e0864c3ec73f787f756eadec607b2c771f63ed67f9f00e818e4432101c5
create table if not exists kit_guards (kind text not null, id text not null, start integer not null, used integer not null, value text not null, expires_at integer not null, primary key (kind, id));
insert or ignore into kit_migrations (feature, step, applied_at) values ('guards', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
