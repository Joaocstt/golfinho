import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vitest';
import { WebSocket as PausableWebSocket } from 'ws';
import type { GlobalOfficeClientMessage, GlobalOfficeServerMessage } from '../src/shared/globalOffice';
import { startGlobalOfficeServer } from '../src/office-server';

const directories: string[] = [];
const servers: Awaited<ReturnType<typeof startGlobalOfficeServer>>[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function start(database?: string) {
  if (!database) {
    const directory = mkdtempSync(join(tmpdir(), 'golfinho-office-'));
    directories.push(directory);
    database = join(directory, 'office.sqlite');
  }
  const server = await startGlobalOfficeServer({ database, port: 0, adminKey: 'offline-bootstrap-test-key' });
  servers.push(server);
  return { ...server, database };
}

async function connect(url: string) {
  const socket = new WebSocket(url);
  const messages: GlobalOfficeServerMessage[] = [];
  socket.addEventListener('message', (event) => messages.push(JSON.parse(event.data)));
  const closed = new Promise<CloseEvent>((resolve) => socket.addEventListener('close', resolve, { once: true }));
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () => reject(new Error('WebSocket failed to connect')), { once: true });
  });
  function send(message: GlobalOfficeClientMessage) {
    socket.send(JSON.stringify(message));
  }
  async function next<Type extends GlobalOfficeServerMessage['type']>(
    type: Type,
    matches?: (message: Extract<GlobalOfficeServerMessage, { type: Type }>) => boolean,
  ): Promise<Extract<GlobalOfficeServerMessage, { type: Type }>> {
    type MatchingMessage = Extract<GlobalOfficeServerMessage, { type: Type }>;
    let index = -1;
    await expect.poll(() => {
      index = messages.findIndex((message) => message.type === type && (!matches || matches(message as MatchingMessage)));
      return index;
    }, { timeout: 1500, interval: 10 }).toBeGreaterThanOrEqual(0);
    return messages.splice(index, 1)[0] as MatchingMessage;
  }
  return { socket, messages, closed, send, next };
}

async function enroll(url: string) {
  const admin = await connect(url);
  admin.send({ type: 'join', invite: 'offline-bootstrap-test-key', name: 'Diana' });
  const adminWelcome = await admin.next('welcome');
  admin.send({ type: 'invite', id: 'new-member' });
  const invite = await admin.next('invite');
  const member = await connect(url);
  member.send({ type: 'join', invite: invite.code, name: 'Mateus' });
  return { admin, adminWelcome, invite, member, memberWelcome: await member.next('welcome') };
}

test('isolates two private rooms and enrolls guests into the room that issued the invitation', async () => {
  const office = await start();
  const first = await connect(office.url);
  const firstJoin = { type: 'join', name: 'Diana', roomName: 'Sala Azul', token: randomBytes(32).toString('hex') } as const;
  first.send(firstJoin);
  const firstWelcome = await first.next('welcome');
  const second = await connect(office.url);
  second.send({ type: 'join', name: 'Luiza', roomName: 'Sala Verde', token: randomBytes(32).toString('hex') });
  const secondWelcome = await second.next('welcome');
  expect(firstWelcome).toMatchObject({ admin: true, room: { name: 'Sala Azul' }, peers: [{ name: 'Diana', desk: 0 }] });
  expect(secondWelcome).toMatchObject({ admin: true, room: { name: 'Sala Verde' }, peers: [{ name: 'Luiza', desk: 0 }] });
  expect(firstWelcome.room.id).not.toBe(secondWelcome.room.id);

  first.send({ type: 'invite', id: 'blue-room' });
  const invite = await first.next('invite');
  const visitor = await connect(office.url);
  visitor.send({ type: 'join', name: 'Mateus', invite: invite.code });
  const guest = await visitor.next('welcome');
  expect(guest).toMatchObject({ admin: false, room: firstWelcome.room, peers: [{ name: 'Diana' }, { name: 'Mateus', desk: 1 }] });

  const activity = { project: 'Projeto Azul', state: 'running', files: true, revision: 'share' } as const;
  first.send({ type: 'activity', activity });
  await visitor.next('peer', ({ peer }) => peer.id === firstWelcome.selfId && peer.activity.files);
  second.send({ type: 'fileRequest', id: 'cross-room', targetId: firstWelcome.selfId, revision: activity.revision, operation: 'read', path: 'readme.md' });
  expect(await second.next('fileResult')).toMatchObject({ id: 'cross-room', error: expect.any(String) });
  expect(second.messages).toEqual([]);
  expect(first.messages.some((message) => message.type === 'fileRequest')).toBe(false);
  expect(first.messages.some((message) => message.type === 'peer' && message.peer.id === secondWelcome.selfId)).toBe(false);

  const retry = await connect(office.url);
  retry.send(firstJoin);
  expect(await retry.next('welcome')).toMatchObject({ room: firstWelcome.room, selfId: firstWelcome.selfId });
});

test('migrates a legacy room with existing members and outstanding invitations', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'golfinho-office-legacy-'));
  directories.push(directory);
  const path = join(directory, 'legacy.sqlite');
  const token = 'previously-issued-owner-session';
  const invite = 'previously-issued-invite';
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec(`
      CREATE TABLE profiles (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, admin INTEGER NOT NULL, desk INTEGER NOT NULL UNIQUE,
        tokenHash BLOB NOT NULL UNIQUE, look TEXT NOT NULL DEFAULT '{}', deskStyle TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE invites (codeHash BLOB PRIMARY KEY);
    `);
    legacy.prepare('INSERT INTO profiles (id, name, admin, desk, tokenHash) VALUES (?, ?, ?, ?, ?)')
      .run('legacy-owner', 'Diana', 1, 0, createHash('sha256').update(token).digest());
    legacy.prepare('INSERT INTO invites (codeHash) VALUES (?)').run(createHash('sha256').update(invite).digest());
  } finally {
    legacy.close();
  }

  const office = await start(path);
  const first = await connect(office.url);
  first.send({ type: 'join', token });
  const welcome = await first.next('welcome');
  expect(welcome).toMatchObject({ selfId: 'legacy-owner', token, admin: true, room: { name: 'Escritório Global' } });
  const guest = await connect(office.url);
  guest.send({ type: 'join', name: 'Mateus', invite });
  expect(await guest.next('welcome')).toMatchObject({ room: welcome.room, peers: [{ name: 'Diana' }, { name: 'Mateus' }] });
});

test('enforces single-use enrollment and restores the member profile from disk', async () => {
  const first = await start();
  const { admin, adminWelcome, invite, member, memberWelcome } = await enroll(first.url);
  expect(adminWelcome.admin).toBe(true);
  expect(invite.id).toBe('new-member');
  expect(memberWelcome.admin).toBe(false);
  const original = memberWelcome.peers.find((peer) => peer.id === memberWelcome.selfId);
  expect(original).toMatchObject({ name: 'Mateus', desk: 1 });
  expect(memberWelcome.peers.some((peer) => peer.id === adminWelcome.selfId)).toBe(true);

  const position = { x: 2, z: 11, rotation: 1.5 };
  member.send({ type: 'move', position });
  expect(await admin.next('peer', ({ peer }) => peer.id === memberWelcome.selfId && peer.position.z === position.z))
    .toMatchObject({ peer: { position } });

  member.send({ type: 'invite', id: 'forbidden' });
  expect(await member.next('error')).toMatchObject({ id: 'forbidden' });
  for (const usedInvite of [invite.code, 'offline-bootstrap-test-key']) {
    const stranger = await connect(first.url);
    stranger.send({ type: 'join', invite: usedInvite, name: 'Visitante' });
    expect(await stranger.next('error')).toHaveProperty('message');
    expect((await stranger.closed).code).toBe(1008);
  }

  member.send({ type: 'profile', look: { hair: 'curto' }, deskStyle: { color: '#6046ff' } });
  const profile = await admin.next('peer', ({ peer }) => peer.id === memberWelcome.selfId && peer.look.hair === 'curto');
  member.socket.close();
  expect(await admin.next('left')).toMatchObject({ peerId: memberWelcome.selfId });
  admin.send({ type: 'invite', id: 'later' });
  const pendingInvite = await admin.next('invite');
  await first.close();
  const database = readFileSync(first.database);
  for (const secret of [adminWelcome.token, memberWelcome.token, pendingInvite.code]) {
    expect(database.includes(secret)).toBe(false);
  }

  const second = await start(first.database);
  const returning = await connect(second.url);
  returning.send({ type: 'join', token: memberWelcome.token });
  const welcome = await returning.next('welcome');
  expect(welcome).toMatchObject({ selfId: memberWelcome.selfId, token: memberWelcome.token, admin: false });
  expect(welcome.peers).toHaveLength(1);
  expect(welcome.peers[0]).toMatchObject({
    id: profile.peer.id,
    name: profile.peer.name,
    desk: profile.peer.desk,
    look: profile.peer.look,
    deskStyle: profile.peer.deskStyle,
  });
  const replacement = await connect(second.url);
  replacement.send({ type: 'join', invite: pendingInvite.code, name: 'Luiza' });
  expect((await replacement.next('welcome')).peers).toHaveLength(2);
});

test('recovers an enrolled account when its first connection cannot receive the welcome', async () => {
  const office = await start();
  const bootstrap = { type: 'join', invite: 'offline-bootstrap-test-key', name: 'Diana' } as const;
  const malformed = await connect(office.url);
  malformed.send({ ...bootstrap, token: 'A'.repeat(64) });
  expect(await malformed.next('error')).toHaveProperty('message');

  const admin = await connect(office.url);
  const adminToken = randomBytes(32).toString('hex');
  admin.send({ ...bootstrap, token: adminToken });
  expect(await admin.next('welcome')).toMatchObject({ admin: true, token: adminToken });
  admin.send({ type: 'invite', id: 'recoverable-enrollment' });
  const { code } = await admin.next('invite');

  const token = randomBytes(32).toString('hex');
  const entrance = { type: 'join', invite: code, name: 'Mateus', token } as const;
  const unconfirmed = new PausableWebSocket(office.url);
  await once(unconfirmed, 'open');
  unconfirmed.pause();
  let id: string;
  try {
    unconfirmed.send(JSON.stringify(entrance));
    const { peer } = await admin.next('peer', ({ peer }) => peer.name === entrance.name);
    id = peer.id;
  } finally {
    unconfirmed.terminate();
  }
  await admin.next('left', ({ peerId }) => peerId === id);

  const retry = await connect(office.url);
  retry.send(entrance);
  expect(await retry.next('welcome')).toMatchObject({ selfId: id, token, admin: false });

  const newAccount = await connect(office.url);
  newAccount.send({ ...entrance, token: randomBytes(32).toString('hex') });
  expect(await newAccount.next('error')).toHaveProperty('message');
  expect((await newAccount.closed).code).toBe(1008);
});

test('revokes pending file reads when the target changes projects or leaves', async () => {
  const office = await start();
  const { admin, adminWelcome, member, memberWelcome } = await enroll(office.url);
  const targetId = memberWelcome.selfId;
  const initial = { project: 'Projeto Azul', state: 'running', files: true, revision: 'first-share' } as const;
  const read = { type: 'fileRequest', targetId, revision: initial.revision, operation: 'read', path: 'src/main.ts' } as const;

  admin.send({ ...read, id: 'private' });
  expect(await admin.next('fileResult')).toMatchObject({ id: 'private', error: expect.any(String) });
  member.send({ type: 'activity', activity: initial });
  await admin.next('peer', ({ peer }) => peer.id === targetId && peer.activity.revision === initial.revision);
  admin.send({ ...read, id: 'allowed' });
  const allowed = await member.next('fileRequest');
  expect(allowed).toMatchObject({ revision: initial.revision, operation: 'read', path: 'src/main.ts' });
  expect(allowed.id).not.toBe('allowed');
  admin.send({ type: 'fileResult', id: allowed.id, data: { text: 'wrong sender' } });
  admin.send({ type: 'move', position: { x: 1, z: 1, rotation: 0 } });
  await member.next('peer', ({ peer }) => peer.id === adminWelcome.selfId && peer.position.x === 1);
  member.send({ type: 'fileResult', id: allowed.id, data: { text: 'export {};' } });
  expect(await admin.next('fileResult')).toEqual({ type: 'fileResult', id: 'allowed', data: { text: 'export {};' } });

  admin.send({ ...read, id: 'root', operation: 'list', path: '' });
  const listing = await member.next('fileRequest');
  expect(listing).toMatchObject({ operation: 'list', path: '' });
  const data = { entries: [{ name: 'src', kind: 'directory' }] } as const;
  member.send({ type: 'fileResult', id: listing.id, data: { entries: [...data.entries] } });
  expect(await admin.next('fileResult')).toEqual({ type: 'fileResult', id: 'root', data });

  admin.send({ ...read, id: 'escape', path: '../README.md' });
  expect(await admin.next('fileResult')).toMatchObject({ id: 'escape', error: expect.any(String) });

  admin.send({ ...read, id: 'revoked' });
  const revoked = await member.next('fileRequest');
  member.send({ type: 'activity', activity: { ...initial, files: false } });
  member.send({ type: 'fileResult', id: revoked.id, data: { text: 'private' } });
  expect(await admin.next('fileResult')).toMatchObject({ id: 'revoked', error: expect.any(String) });
  member.send({ type: 'activity', activity: initial });
  await admin.next('peer', ({ peer }) => peer.id === targetId && peer.activity.files);

  admin.send({ ...read, id: 'switch' });
  const pending = await member.next('fileRequest');
  const next = { ...initial, project: 'Projeto Verde', revision: 'second-share' };
  member.send({ type: 'activity', activity: next });
  member.send({ type: 'fileResult', id: pending.id, data: { text: 'private' } });
  expect(await admin.next('fileResult')).toMatchObject({ id: 'switch', error: expect.any(String) });

  admin.send({ ...read, revision: next.revision, id: 'leaves' });
  await member.next('fileRequest');
  member.socket.close();
  expect(await admin.next('fileResult')).toMatchObject({ id: 'leaves', error: expect.any(String) });
  expect(await admin.next('left')).toEqual({ type: 'left', peerId: targetId });

  const spectator = await connect(office.url);
  spectator.send({ type: 'join', token: adminWelcome.token });
  const snapshot = await spectator.next('welcome');
  expect(snapshot.peers).toHaveLength(1);
  expect(snapshot.peers[0].id).toBe(adminWelcome.selfId);
});

test('relays only live chat for a peer’s current activity revision', async () => {
  const office = await start();
  const { admin, member, memberWelcome } = await enroll(office.url);
  const peerId = memberWelcome.selfId;
  const activity = { project: 'Projeto Azul', state: 'running', files: false, revision: 'current-activity' } as const;

  member.send({ type: 'activity', activity });
  await admin.next('peer', ({ peer }) => peer.id === peerId && peer.activity.revision === activity.revision);
  member.send({ type: 'chat', revision: 'old-activity', kind: 'delta', text: 'old content' });
  member.send({ type: 'chat', revision: activity.revision, kind: 'message', text: 'hello' });
  const shared = { type: 'chat', peerId, revision: activity.revision, kind: 'message', text: 'hello' };
  expect(await admin.next('chat')).toEqual(shared);
  expect(await member.next('chat')).toEqual(shared);

  const replacement = await connect(office.url);
  replacement.send({ type: 'join', token: memberWelcome.token });
  const welcome = await replacement.next('welcome');
  expect(welcome.peers.find((peer) => peer.id === peerId)?.activity).toMatchObject({ project: '', state: 'idle', files: false });
  await member.closed;
  expect(replacement.messages.filter((message) => message.type === 'chat')).toEqual([]);
});
