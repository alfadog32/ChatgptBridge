'use strict';

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');
const WebSocket = require('ws');

const APP_SERVER_URL = process.env.CODEX_APP_SERVER_URL || 'ws://127.0.0.1:4500';
const HTTP_HOST = process.env.VOICE_BRIDGE_HOST || '127.0.0.1';
const HTTP_PORT = Number(process.env.VOICE_BRIDGE_PORT || 4511);
const WORKSPACE = path.resolve(process.env.CODEX_WORKSPACE || path.join(__dirname, '..'));
const APPROVAL_POLICY = process.env.CODEX_APPROVAL_POLICY || 'on-request';
const READ_PERMISSION_PROFILE = process.env.CODEX_READ_PERMISSION_PROFILE || ':read-only';
const WRITE_PERMISSION_PROFILE = process.env.CODEX_WRITE_PERMISSION_PROFILE || ':workspace';
const STATE_FILE = path.join(__dirname, '.voice-thread.json');

class JsonRpcClient extends EventEmitter {
  constructor(url) {
    super();
    this.url = url;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;

      const fail = (error) => reject(error);
      ws.once('error', fail);
      ws.once('open', () => {
        ws.off('error', fail);
        resolve();
      });

      ws.on('message', (raw) => {
        let message;
        try {
          message = JSON.parse(raw.toString());
        } catch (error) {
          this.emit('protocolError', new Error(`Invalid JSON from app-server: ${error.message}`));
          return;
        }

        if (Object.prototype.hasOwnProperty.call(message, 'id') && !message.method) {
          const pending = this.pending.get(String(message.id));
          if (!pending) return;
          this.pending.delete(String(message.id));
          if (message.error) {
            pending.reject(new Error(`${message.error.message || 'JSON-RPC error'} (code ${message.error.code ?? 'unknown'})`));
          } else {
            pending.resolve(message.result);
          }
          return;
        }

        if (Object.prototype.hasOwnProperty.call(message, 'id') && message.method) {
          this.emit('serverRequest', message);
          return;
        }

        if (message.method) {
          this.emit('notification', message);
        }
      });

      ws.on('close', (code, reason) => {
        const error = new Error(`App-server WebSocket closed (${code}): ${reason.toString()}`);
        for (const pending of this.pending.values()) pending.reject(error);
        this.pending.clear();
        this.emit('close', error);
      });

      ws.on('error', (error) => this.emit('socketError', error));
    });
  }

  send(message) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('App-server connection is not open.');
    }
    this.ws.send(JSON.stringify(message));
  }

  notify(method, params = {}) {
    this.send({ method, params });
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(String(id), { resolve, reject });
      try {
        const message = { method, id };
        if (params !== undefined) message.params = params;
        this.send(message);
      } catch (error) {
        this.pending.delete(String(id));
        reject(error);
      }
    });
  }

  respond(id, result) {
    this.send({ id, result });
  }
}

const app = express();
const httpServer = http.createServer(app);
const uiServer = new WebSocket.Server({ server: httpServer, path: '/ui' });
const rpc = new JsonRpcClient(APP_SERVER_URL);

let threadId = null;
let activeTurnId = null;
let assistantText = '';
const pendingApprovals = new Map();
const uiClients = new Set();

function broadcast(type, payload = {}) {
  const message = JSON.stringify({ type, ...payload });
  for (const client of uiClients) {
    if (client.readyState === WebSocket.OPEN) client.send(message);
  }
}

function saveThreadState() {
  fs.writeFileSync(
    STATE_FILE,
    JSON.stringify({ threadId, workspace: WORKSPACE, savedAt: new Date().toISOString() }, null, 2),
    'utf8',
  );
}

function loadSavedThreadId() {
  try {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return typeof state.threadId === 'string' ? state.threadId : null;
  } catch {
    return null;
  }
}

async function openThread() {
  const saved = loadSavedThreadId();
  if (saved) {
    try {
      const resumed = await rpc.request('thread/resume', { threadId: saved });
      threadId = resumed.thread.id;
      saveThreadState();
      return { resumed: true };
    } catch (error) {
      console.warn(`Could not resume saved voice thread ${saved}: ${error.message}`);
    }
  }

  const started = await rpc.request('thread/start', {
    cwd: WORKSPACE,
    approvalPolicy: APPROVAL_POLICY,
    permissions: WRITE_PERMISSION_PROFILE,
    runtimeWorkspaceRoots: [WORKSPACE],
    serviceName: 'codex_voice_bridge',
  });
  threadId = started.thread.id;
  saveThreadState();

  try {
    await rpc.request('thread/name/set', {
      threadId,
      name: 'Codex Voice Bridge',
    });
  } catch (error) {
    console.warn(`Could not name voice thread: ${error.message}`);
  }

  return { resumed: false };
}

async function startTurn(text, mode) {
  if (!threadId) throw new Error('Voice thread is not ready.');
  if (activeTurnId) throw new Error('Codex is already working. Interrupt or wait for the current turn.');

  assistantText = '';
  const permissions = mode === 'write'
    ? WRITE_PERMISSION_PROFILE
    : READ_PERMISSION_PROFILE;

  const result = await rpc.request('turn/start', {
    threadId,
    input: [{ type: 'text', text }],
    cwd: WORKSPACE,
    approvalPolicy: APPROVAL_POLICY,
    permissions,
    runtimeWorkspaceRoots: [WORKSPACE],
  });

  activeTurnId = result.turn.id;
  broadcast('turnStarted', { turnId: activeTurnId, prompt: text, mode });
}

async function interruptTurn() {
  if (!threadId || !activeTurnId) return;
  await rpc.request('turn/interrupt', { threadId, turnId: activeTurnId });
}

rpc.on('notification', (message) => {
  const { method, params = {} } = message;

  if (method === 'turn/started') {
    activeTurnId = params.turn?.id || activeTurnId;
    broadcast('status', { status: 'working', turnId: activeTurnId });
    return;
  }

  if (method === 'item/agentMessage/delta') {
    const delta = params.delta || '';
    assistantText += delta;
    broadcast('assistantDelta', { delta });
    return;
  }

  if (method === 'item/commandExecution/outputDelta') {
    broadcast('commandOutput', {
      delta: params.delta || params.output || '',
      itemId: params.itemId || null,
    });
    return;
  }

  if (method === 'item/started' || method === 'item/completed') {
    broadcast('item', { method, item: params.item || null });
    return;
  }

  if (method === 'turn/completed') {
    const completed = params.turn || {};
    activeTurnId = null;
    broadcast('turnCompleted', {
      status: completed.status || 'completed',
      text: assistantText.trim(),
      error: completed.error || null,
    });
    return;
  }

  if (method === 'error' || method === 'warning' || method === 'configWarning') {
    broadcast('serverNotice', { method, params });
    return;
  }

  broadcast('event', { method, params });
});

rpc.on('serverRequest', (message) => {
  const supported = new Set([
    'item/commandExecution/requestApproval',
    'item/fileChange/requestApproval',
  ]);

  if (!supported.has(message.method)) {
    console.warn(`Declining unsupported server request: ${message.method}`);
    rpc.respond(message.id, { decision: 'decline' });
    return;
  }

  pendingApprovals.set(String(message.id), message);
  broadcast('approvalRequested', {
    requestId: String(message.id),
    method: message.method,
    params: message.params || {},
  });
});

rpc.on('close', (error) => broadcast('fatal', { message: error.message }));
rpc.on('socketError', (error) => broadcast('fatal', { message: error.message }));
rpc.on('protocolError', (error) => broadcast('fatal', { message: error.message }));

uiServer.on('connection', (socket) => {
  uiClients.add(socket);
  socket.send(JSON.stringify({
    type: 'hello',
    threadId,
    workspace: WORKSPACE,
    appServerUrl: APP_SERVER_URL,
    activeTurnId,
  }));

  socket.on('message', async (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      socket.send(JSON.stringify({ type: 'error', message: 'Invalid browser message.' }));
      return;
    }

    try {
      if (message.type === 'prompt') {
        const text = String(message.text || '').trim();
        if (!text) throw new Error('Prompt cannot be empty.');
        await startTurn(text, message.mode === 'write' ? 'write' : 'read');
        return;
      }

      if (message.type === 'interrupt') {
        await interruptTurn();
        return;
      }

      if (message.type === 'approval') {
        const request = pendingApprovals.get(String(message.requestId));
        if (!request) throw new Error('That approval request is no longer pending.');
        const allowed = new Set(['accept', 'acceptForSession', 'decline', 'cancel']);
        const decision = allowed.has(message.decision) ? message.decision : 'decline';
        rpc.respond(request.id, { decision });
        pendingApprovals.delete(String(message.requestId));
        broadcast('approvalResolved', { requestId: String(message.requestId), decision });
        return;
      }

      throw new Error(`Unknown browser action: ${message.type}`);
    } catch (error) {
      socket.send(JSON.stringify({ type: 'error', message: error.message }));
    }
  });

  socket.on('close', () => uiClients.delete(socket));
});

app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (_req, res) => {
  res.json({ ok: true, threadId, activeTurnId, workspace: WORKSPACE });
});

async function main() {
  await rpc.connect();
  await rpc.request('initialize', {
    clientInfo: {
      name: 'codex_voice_bridge',
      title: 'Codex Voice Bridge',
      version: '0.1.3',
    },
    capabilities: {
      experimentalApi: true,
    },
  });
  rpc.notify('initialized', {});

  const state = await openThread();

  httpServer.listen(HTTP_PORT, HTTP_HOST, () => {
    console.log('');
    console.log('Codex Voice Bridge is ready.');
    console.log(`Browser:   http://${HTTP_HOST}:${HTTP_PORT}`);
    console.log(`Workspace: ${WORKSPACE}`);
    console.log(`Approvals: ${APPROVAL_POLICY}`);
    console.log(`Read mode: ${READ_PERMISSION_PROFILE}`);
    console.log(`Write mode:${WRITE_PERMISSION_PROFILE}`);
    console.log(`Thread ID: ${threadId}`);
    console.log(`Thread:    ${state.resumed ? 'resumed' : 'created'}`);
    console.log('');
    console.log('Attach the terminal UI to this exact thread with:');
    console.log(`codex --remote ${APP_SERVER_URL} resume ${threadId}`);
    console.log('');
  });
}

main().catch((error) => {
  console.error(`Voice bridge failed: ${error.stack || error.message}`);
  process.exitCode = 1;
});
