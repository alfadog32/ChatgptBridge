Codex Voice Bridge v0.1.3

CODEX VOICE BRIDGE 0.1.2

This local starter connects a browser voice interface to Codex app-server.
Version 0.1.2 uses the current approval-policy value `on-request`; older
starter builds used the removed value `unlessTrusted`.
The browser and the Codex terminal UI can subscribe to the same Codex thread.

PREREQUISITES
- Codex app-server is already running at ws://127.0.0.1:4500
- Node.js 18 or later
- Current Chrome or Edge for browser speech recognition

INSTALL
1. Extract this folder to C:\CodexVoiceBridge\voice-client
2. Keep the Codex app-server window running.
3. Exit the old remote TUI with /exit so the bridge can establish the shared thread cleanly.
4. In PowerShell:

   cd C:\CodexVoiceBridge\voice-client
   Set-ExecutionPolicy -Scope Process Bypass
   .\start-voice-bridge.ps1

5. Copy the Thread ID printed by the bridge.
6. In another PowerShell window, attach the TUI:

   cd C:\CodexVoiceBridge
   codex --remote ws://127.0.0.1:4500 resume <THREAD_ID>

7. Open http://127.0.0.1:4511 in Chrome or Edge.
8. Allow microphone access.
9. Leave Read-only turn selected for the first test.
10. Hold the microphone button and say:

    Read README.md and tell me what this workspace is for. Do not modify files.

SAFETY
- The local HTTP and WebSocket interfaces bind only to 127.0.0.1.
- Workspace-write turns are limited to C:\CodexVoiceBridge.
- Network access is disabled for turns started by this bridge.
- Command and file-change approvals are shown in the browser; they are not auto-approved.
- Do not point this starter at trading code, secret files, or a live environment.

NOTE
This is a custom local voice front end. It does not attach ChatGPT's hosted Voice conversation directly to an arbitrary CLI session. It uses browser speech recognition for prompt dictation and browser speech synthesis for the final answer.

VERSION 0.1.2 NOTE
Uses Codex named permission profiles (:read-only and :workspace) instead of deprecated nested sandbox read-access fields.
