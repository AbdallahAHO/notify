-- kit: oauth step 1 sha256 8e01a7a73f08429c585ed59fe7b3413ab994c73770620e51c8befa7e068b5b0a
create table if not exists oauth (kind text not null, id text not null, value text not null, expires_at integer not null, primary key (kind, id));
insert or ignore into kit_migrations (feature, step, applied_at) values ('oauth', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
