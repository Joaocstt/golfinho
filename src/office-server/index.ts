import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import {
  globalOfficeClientMessageSchema,
  type GlobalOfficeClientMessage,
  type GlobalOfficePeer,
  type GlobalOfficeRoom,
  type GlobalOfficeServerMessage,
} from '../shared/globalOffice.ts';
import { openOfficeStore } from './store.ts';

type Options = { host?: string; port?: number; database: string; adminKey?: string };
type FileRequest = Extract<GlobalOfficeClientMessage, { type: 'fileRequest' }>;
type FileResult = Extract<GlobalOfficeClientMessage, { type: 'fileResult' }>;
type Member = { socket: WebSocket; room: GlobalOfficeRoom; peer: GlobalOfficePeer; admin: boolean };
type PendingFile = {
  requester: Member;
  target: Member;
  request: FileRequest;
  project: string;
  timeout: NodeJS.Timeout;
};

const maxFrameBytes = 2 * 1024 * 1024;
const maxFileBytes = 256 * 1024;
const maxConnections = 64;
const maxPendingFiles = 8;
const authenticationTimeout = 5000;
const fileTimeout = 8000;
const heartbeatInterval = 30_000;
const unavailableFile = 'O compartilhamento desses arquivos não está disponível.';

function send(socket: WebSocket, message: GlobalOfficeServerMessage) {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > maxFrameBytes) {
    socket.terminate();
    return;
  }
  socket.send(JSON.stringify(message));
}

function isPathSegment(segment: string) {
  return segment.length > 0 && segment !== '.' && segment !== '..' && !/[\\/\u0000-\u001f]/.test(segment);
}

function isRelativePath(path: string, allowRoot: boolean) {
  if (path === '') return allowRoot;
  return !/^[a-z]:/i.test(path) && path.split('/').every(isPathSegment);
}

function canRead(peer: GlobalOfficePeer, revision: string, project = peer.activity.project) {
  return peer.activity.files && Boolean(project) && peer.activity.project === project && peer.activity.revision === revision;
}

export async function startGlobalOfficeServer({ host = '127.0.0.1', port = 8787, database, adminKey }: Options) {
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('A porta do escritório deve estar entre 0 e 65535.');
  const store = openOfficeStore(database, adminKey);
  const members = new Map<string, Member>();
  const requests = new Map<string, PendingFile>();
  const server = new WebSocketServer({ host: host.trim() || '127.0.0.1', port, maxPayload: maxFrameBytes, perMessageDeflate: false });
  const alive = new Set<WebSocket>();
  let closing: Promise<void> | undefined;

  function isCurrent(member: Member) {
    return members.get(member.peer.id) === member && member.socket.readyState === WebSocket.OPEN;
  }

  function broadcast(roomId: string, message: GlobalOfficeServerMessage, except?: Member) {
    for (const member of members.values()) {
      if (member.room.id === roomId && member !== except) send(member.socket, message);
    }
  }

  function takeRequest(id: string) {
    const pending = requests.get(id);
    if (!pending) return undefined;
    clearTimeout(pending.timeout);
    requests.delete(id);
    return pending;
  }

  function failRequest(pending: PendingFile, error: string) {
    if (isCurrent(pending.requester)) {
      send(pending.requester.socket, { type: 'fileResult', id: pending.request.id, error });
    }
  }

  function cancelRequests(member: Member) {
    for (const [id, pending] of requests) {
      if (pending.requester === member) {
        takeRequest(id);
      } else if (pending.target === member) {
        takeRequest(id);
        failRequest(pending, unavailableFile);
      }
    }
  }

  function requestFile(requester: Member, request: FileRequest) {
    const target = members.get(request.targetId);
    const reject = (error: string) => send(requester.socket, { type: 'fileResult', id: request.id, error });
    if (!target || target === requester || target.room.id !== requester.room.id || !isCurrent(target) || !canRead(target.peer, request.revision)) {
      return reject(unavailableFile);
    }
    if (!isRelativePath(request.path, request.operation === 'list')) return reject('O caminho deve ser relativo ao projeto.');

    const outgoing = [...requests.values()].filter((pending) => pending.requester === requester);
    if (outgoing.some((pending) => pending.request.id === request.id)) return;
    const incoming = [...requests.values()].filter((pending) => pending.target === target);
    if (outgoing.length >= maxPendingFiles || incoming.length >= maxPendingFiles) {
      return reject('Há muitas leituras de arquivo em andamento.');
    }

    const id = randomUUID();
    const timeout = setTimeout(() => {
      const pending = takeRequest(id);
      if (pending) failRequest(pending, 'A leitura do arquivo demorou demais.');
    }, fileTimeout);
    requests.set(id, { requester, target, request, project: target.peer.activity.project, timeout });
    send(target.socket, { type: 'fileRequest', id, revision: request.revision, operation: request.operation, path: request.path });
  }

  function relayFile(target: Member, result: FileResult) {
    const pending = requests.get(result.id);
    if (!pending || pending.target !== target) return;
    takeRequest(result.id);
    if (!isCurrent(pending.requester)) return;
    if (!canRead(target.peer, pending.request.revision, pending.project)) return failRequest(pending, unavailableFile);

    if (result.error) return failRequest(pending, result.error);
    const data = result.data;
    const id = pending.request.id;
    if (pending.request.operation === 'read' && data && 'text' in data && Buffer.byteLength(data.text) <= maxFileBytes) {
      return send(pending.requester.socket, { type: 'fileResult', id, data });
    }
    if (pending.request.operation === 'list' && data && 'entries' in data && data.entries.every(({ name }) => isPathSegment(name))) {
      return send(pending.requester.socket, { type: 'fileResult', id, data });
    }
    failRequest(pending, 'O compartilhamento retornou uma resposta inválida.');
  }

  function updatePeer(member: Member, peer: GlobalOfficePeer) {
    member.peer = peer;
    broadcast(member.room.id, { type: 'peer', peer });
  }

  function handle(member: Member, message: GlobalOfficeClientMessage) {
    const { socket, peer } = member;
    switch (message.type) {
      case 'join':
        return send(socket, { type: 'error', message: 'A sessão já está conectada.' });
      case 'invite': {
        if (!member.admin) return send(socket, { type: 'error', id: message.id, message: 'Somente administradores podem criar convites.' });
        const code = store.invite(member.room.id);
        return send(socket, code
          ? { type: 'invite', id: message.id, code }
          : { type: 'error', id: message.id, message: 'O limite de convites pendentes foi atingido.' });
      }
      case 'profile':
        store.update(peer.id, message.look, message.deskStyle);
        return updatePeer(member, { ...peer, look: message.look, deskStyle: message.deskStyle });
      case 'move':
        return updatePeer(member, { ...peer, position: message.position });
      case 'activity': {
        const updated = { ...peer, activity: message.activity };
        for (const [id, pending] of requests) {
          if (pending.target === member && !canRead(updated, pending.request.revision, pending.project)) {
            takeRequest(id);
            failRequest(pending, unavailableFile);
          }
        }
        return updatePeer(member, updated);
      }
      case 'chat':
        if (peer.activity.project && peer.activity.revision === message.revision) {
          broadcast(member.room.id, { ...message, peerId: peer.id });
        }
        return;
      case 'fileRequest':
        return requestFile(member, message);
      case 'fileResult':
        return relayFile(member, message);
    }
  }

  server.on('connection', (socket) => {
    let member: Member | undefined;
    const reject = (message: string) => {
      send(socket, { type: 'error', message });
      socket.close(1008);
    };
    socket.on('error', () => socket.terminate());
    if (server.clients.size > maxConnections) return reject('O escritório atingiu o limite de conexões.');

    alive.add(socket);
    socket.on('pong', () => alive.add(socket));
    const joinTimer = setTimeout(() => reject('A autenticação demorou demais.'), authenticationTimeout);

    socket.on('close', () => {
      clearTimeout(joinTimer);
      alive.delete(socket);
      if (member && members.get(member.peer.id) === member) {
        members.delete(member.peer.id);
        cancelRequests(member);
        if (!closing) broadcast(member.room.id, { type: 'left', peerId: member.peer.id });
      }
    });

    socket.on('message', (raw, isBinary) => {
      if (closing || socket.readyState !== WebSocket.OPEN) return;
      try {
        const result = globalOfficeClientMessageSchema.safeParse(isBinary ? undefined : JSON.parse(raw.toString()));
        if (!result.success) throw new Error('invalid message');
        const message = result.data;
        if (member) {
          if (isCurrent(member)) handle(member, message);
          return;
        }
        if (message.type !== 'join') return reject('Entre no escritório antes de enviar mensagens.');
        const { token: requestedToken, invite, name, roomName } = message;
        let account = requestedToken ? store.resume(requestedToken) : undefined;
        if (!account && name && (requestedToken === undefined || /^[a-f0-9]{64}$/.test(requestedToken))) {
          // A client can keep this token before its first welcome arrives and reuse it after a lost connection.
          if (invite) account = store.enroll(invite, name, requestedToken);
          else if (roomName) account = store.createRoom(roomName, name, requestedToken);
        }
        if (!account) return reject('Não foi possível entrar com esse convite ou sessão.');

        clearTimeout(joinTimer);
        const { room, profile, token } = account;
        const peer: GlobalOfficePeer = {
          id: profile.id,
          name: profile.name,
          desk: profile.desk,
          look: JSON.parse(profile.look),
          deskStyle: JSON.parse(profile.deskStyle),
          position: { x: ((profile.desk % 4) - 1.5) * 6, z: -Math.floor(profile.desk / 4) * 6 + 2, rotation: Math.PI },
          activity: { project: '', state: 'idle', files: false, revision: randomUUID() },
        };
        const previous = members.get(peer.id);
        member = { socket, room, peer, admin: Boolean(profile.admin) };
        members.set(peer.id, member);
        if (previous) {
          cancelRequests(previous);
          previous.socket.close(1008, 'Sessão conectada em outra janela');
        }
        const peers = [...members.values()].filter((other) => other.room.id === room.id && isCurrent(other)).map((other) => other.peer);
        send(socket, { type: 'welcome', room, selfId: peer.id, token, admin: member.admin, peers });
        broadcast(room.id, { type: 'peer', peer }, member);
      } catch {
        if (!member) reject('Não foi possível autenticar a conexão.');
        else send(socket, { type: 'error', message: 'Não foi possível processar a mensagem.' });
      }
    });
  });

  try {
    await once(server, 'listening');
  } catch (error) {
    store.close();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('O servidor do escritório não tem um endereço TCP.');
  const hostname = address.family === 'IPv6' ? `[${address.address}]` : address.address;
  const heartbeat = setInterval(() => {
    for (const socket of server.clients) {
      if (!alive.delete(socket)) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) socket.ping();
    }
  }, heartbeatInterval);

  function close(): Promise<void> {
    closing ??= new Promise((resolve, reject) => {
      clearInterval(heartbeat);
      for (const id of requests.keys()) takeRequest(id);
      for (const socket of server.clients) socket.terminate();
      server.close((error) => {
        store.close();
        if (error) reject(error);
        else resolve();
      });
    });
    return closing;
  }

  return { url: `ws://${hostname}:${address.port}`, close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = process.env.GOLFINHO_OFFICE_PORT;
  try {
    const server = await startGlobalOfficeServer({
      host: process.env.GOLFINHO_OFFICE_HOST,
      port: port === undefined ? undefined : Number(port),
      database: process.env.GOLFINHO_OFFICE_DB ?? 'global-office.sqlite',
      adminKey: process.env.GOLFINHO_OFFICE_ADMIN_KEY,
    });
    console.log(`Escritório Global em ${server.url}`);
    process.once('SIGINT', () => void server.close());
    process.once('SIGTERM', () => void server.close());
  } catch (error) {
    console.error('Falha ao iniciar o Escritório Global.', error);
    process.exitCode = 1;
  }
}
