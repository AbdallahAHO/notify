-- kit: destinations step 1 sha256 f38dd2b64ee52bb0ac73fa7dc413934a018674f272c991fe4a1029de4631d7e1
create table if not exists destinations (id text primary key, kind text not null, name text not null, tags text not null, token_hash text unique, url text, secret text, last_seen_at text, last_status text, revoked_at text, created_at text not null, updated_at text not null);
insert or ignore into kit_migrations (feature, step, applied_at) values ('destinations', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
