import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'

it('upgrades an existing database while discarding only completed legacy replay entries', () => {
  const db = new DatabaseSync(':memory:')
  const directory = new URL('../migrations/', import.meta.url)
  const apply = (file: string) => db.exec(readFileSync(new URL(file, directory), 'utf8'))
  try {
    const files = readdirSync(directory).filter(file => file.endsWith('.sql')).sort()
    files.filter(file => file < '0006').forEach(apply)
    db.exec(`
      insert into kit_guards values ('key', 'done', 0, 1, 'old response', 100),
        ('key', 'pending', 0, 1, '', 100), ('rate', 'window', 0, 2, '', 100);
      insert into oauth values ('grant', 'existing', '{}', 100);
      insert into asks (id, sender, kind, title, actions, status, expires_at, created_at)
        values ('ask_1', 'sender', 'message', 'Keep me', '[]', 'open', 'later', 'now');
    `)
    files.filter(file => file >= '0006' && file < '0010').forEach(apply)
    expect(db.prepare('select id from kit_guards order by id').all()).toEqual([{ id: 'pending' }, { id: 'window' }])
    expect(db.prepare('select id from oauth').get()).toEqual({ id: 'existing' })
    expect(db.prepare('select title from asks').get()).toEqual({ title: 'Keep me' })
    expect(db.prepare("select name from sqlite_master where type = 'index' and name in ('oauth_tasks_by_owner', 'oauth_expires_at', 'kit_guards_expires_at')").all()).toHaveLength(3)
  } finally {
    db.close()
  }
})
