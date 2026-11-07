create table if not exists kit_migrations (feature text not null, step integer not null, applied_at text not null, primary key (feature, step));
