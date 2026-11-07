-- kit: pairing step 1 sha256 3832497ed87f92e2cfb4a4d0573241efca67f3df570cd573210062514597ad2b
create table if not exists pairings (id text primary key, secret_hash text not null, code_hash text not null, model text, fw text, hw text, status text not null, destination_id text, expires_at text not null, created_at text not null, approved_at text, claimed_at text);
create index if not exists pairings_code on pairings (code_hash, status);
insert or ignore into kit_migrations (feature, step, applied_at) values ('pairing', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
