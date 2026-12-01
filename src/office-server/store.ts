import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const deskCount = 16;
const pendingInviteLimit = 64;
const legacyRoom = { id: 'legacy', name: 'Escritório Global' };

type Room = { id: string; name: string };

type StoredProfile = {
  id: string;
  name: string;
  admin: number;
  desk: number;
  look: string;
  deskStyle: string;
};

function hash(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

function createSecret(): string {
  return randomBytes(32).toString('base64url');
}

function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function initialize(db: DatabaseSync) {
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON');
  transaction(db, () => {
    const columns = db.prepare('PRAGMA table_info(profiles)').all();
    const upgrade = columns.length > 0 && !columns.some(({ name }) => name === 'roomId');
    if (upgrade) {
      db.exec('ALTER TABLE profiles RENAME TO legacy_profiles; ALTER TABLE invites RENAME TO legacy_invites');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        roomId TEXT NOT NULL REFERENCES rooms(id),
        name TEXT NOT NULL,
        admin INTEGER NOT NULL,
        desk INTEGER NOT NULL,
        tokenHash BLOB NOT NULL UNIQUE,
        look TEXT NOT NULL DEFAULT '{}',
        deskStyle TEXT NOT NULL DEFAULT '{}',
        UNIQUE (roomId, desk)
      );
      CREATE TABLE IF NOT EXISTS invites (codeHash BLOB PRIMARY KEY, roomId TEXT NOT NULL REFERENCES rooms(id));
      CREATE INDEX IF NOT EXISTS invites_by_room ON invites (roomId);
    `);
    db.prepare('INSERT OR IGNORE INTO rooms (id, name) VALUES (?, ?)').run(legacyRoom.id, legacyRoom.name);
    if (upgrade) {
      db.prepare(`
        INSERT INTO profiles (id, roomId, name, admin, desk, tokenHash, look, deskStyle)
        SELECT id, ?, name, admin, desk, tokenHash, look, deskStyle FROM legacy_profiles
      `).run(legacyRoom.id);
      db.prepare('INSERT INTO invites (codeHash, roomId) SELECT codeHash, ? FROM legacy_invites').run(legacyRoom.id);
      db.exec('DROP TABLE legacy_profiles; DROP TABLE legacy_invites');
    }
  });
}

export function openOfficeStore(database: string, adminKey?: string) {
  if (database !== ':memory:') {
    database = resolve(database);
    mkdirSync(dirname(database), { recursive: true, mode: 0o700 });
    closeSync(openSync(database, 'a', 0o600));
  }
  const db = new DatabaseSync(database);
  try {
    initialize(db);
  } catch (error) {
    db.close();
    throw error;
  }

  const bootstrapHash = adminKey ? hash(adminKey) : undefined;
  const findProfile = db.prepare(`
    SELECT profiles.id, profiles.name, admin, desk, look, deskStyle, rooms.id AS roomId, rooms.name AS roomName
    FROM profiles JOIN rooms ON rooms.id = profiles.roomId WHERE tokenHash = ?
  `);
  const listDesks = db.prepare('SELECT desk FROM profiles WHERE roomId = ?');
  const addRoom = db.prepare('INSERT INTO rooms (id, name) VALUES (?, ?)');
  const addProfile = db.prepare('INSERT INTO profiles (id, roomId, name, admin, desk, tokenHash) VALUES (?, ?, ?, ?, ?, ?)');
  const updateProfile = db.prepare('UPDATE profiles SET look = ?, deskStyle = ? WHERE id = ?');
  const inviteRoom = db.prepare('SELECT id, name FROM invites JOIN rooms ON rooms.id = invites.roomId WHERE codeHash = ?');
  const consumeInvite = db.prepare('DELETE FROM invites WHERE codeHash = ?');
  const addInvite = db.prepare('INSERT INTO invites (codeHash, roomId) SELECT ?, ? WHERE (SELECT COUNT(*) FROM invites WHERE roomId = ?) < ?');

  function addMember(room: Room, name: string, admin: boolean, desk: number, requestedToken?: string) {
    const token = requestedToken ?? createSecret();
    const profile = { id: randomUUID(), name, admin: admin ? 1 : 0, desk, look: '{}', deskStyle: '{}' };
    addProfile.run(profile.id, room.id, name, profile.admin, desk, hash(token));
    return { room, profile, token };
  }

  return {
    resume(token: string) {
      const row = findProfile.get(hash(token)) as StoredProfile & { roomId: string; roomName: string } | undefined;
      if (!row) return undefined;
      const { roomId, roomName, ...profile } = row;
      return { room: { id: roomId, name: roomName }, profile, token };
    },
    createRoom(roomName: string, name: string, requestedToken?: string) {
      return transaction(db, () => {
        const room = { id: randomUUID(), name: roomName };
        addRoom.run(room.id, room.name);
        return addMember(room, name, true, 0, requestedToken);
      });
    },
    enroll(invite: string, name: string, requestedToken?: string) {
      return transaction(db, () => {
        const inviteHash = hash(invite);
        if (bootstrapHash && timingSafeEqual(bootstrapHash, inviteHash) && !listDesks.get(legacyRoom.id)) {
          return addMember(legacyRoom, name, true, 0, requestedToken);
        }

        const room = inviteRoom.get(inviteHash) as Room | undefined;
        if (!room) return undefined;
        const occupants = listDesks.all(room.id) as Pick<StoredProfile, 'desk'>[];
        const occupied = new Set(occupants.map(({ desk }) => desk));
        const desk = Array.from({ length: deskCount }, (_, index) => index).find((index) => !occupied.has(index));
        if (desk === undefined) return undefined;
        consumeInvite.run(inviteHash);
        return addMember(room, name, false, desk, requestedToken);
      });
    },
    invite(roomId: string) {
      const code = createSecret();
      return Number(addInvite.run(hash(code), roomId, roomId, pendingInviteLimit).changes) === 1 ? code : undefined;
    },
    update(id: string, look: Record<string, unknown>, deskStyle: Record<string, unknown>) {
      updateProfile.run(JSON.stringify(look), JSON.stringify(deskStyle), id);
    },
    close() {
      db.close();
    },
  };
}
