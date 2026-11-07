-- kit: asks step 1 sha256 af1a33fe2b8a8dc5abc9b575636f942a0acbdc5d7f3c31d6685b0aede9cf82d2
create table if not exists asks (id text primary key, sender text not null, kind text not null, title text not null, body text, actions text not null, status text not null, answer text, answered_by text, callback_url text, expires_at text not null, created_at text not null, finished_at text);
create index if not exists asks_created on asks (created_at);
create table if not exists deliveries (id text primary key, ask_id text not null, destination_id text not null, state text not null, answer_token_hash text unique, created_at text not null, updated_at text not null, unique (ask_id, destination_id));
create index if not exists deliveries_destination on deliveries (destination_id, state);
insert or ignore into kit_migrations (feature, step, applied_at) values ('asks', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
