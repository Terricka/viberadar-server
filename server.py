import asyncio, json, os
from pathlib import Path
from fastapi import FastAPI, WebSocket, WebSocketDisconnect

app = FastAPI()
TOKEN = "289e32urfw9f0iqfolnfsv"
FOLDER = Path(__file__).parent
SAVED = FOLDER / "session.json"

process = None
reader = None
clients = set()
lock = asyncio.Lock()

try:
    state = json.loads(SAVED.read_text())
except (FileNotFoundError, json.JSONDecodeError):
    state = {"session": "", "matches": []}

def save():
    SAVED.write_text(json.dumps(state))

async def forward(proc):
    async for line in proc.stdout:
        text = line.decode().strip()
        if not text.startswith("DATA "):
            print(text)
            continue
        data = text[5:]
        async with lock:
            if data not in state["matches"]:
                state["matches"].append(data)
                save()
            for ws in list(clients):
                try:
                    await ws.send_text(data)
                except Exception:
                    clients.discard(ws)

@app.websocket("/ws")
async def connect(ws: WebSocket):
    global process, reader
    if ws.headers.get("x-token") != TOKEN:
        await ws.close(code=1008)
        return
    await ws.accept()
    session = ws.headers.get("x-session", "")

    try:
        async with lock:
            # A new playlist starts a new list
            if session != state["session"]:
                state["session"] = session
                state["matches"] = []
                save()

            for data in state["matches"]:
                await ws.send_text(data)
            clients.add(ws)

            if process is None or process.returncode is not None:
                process = await asyncio.create_subprocess_exec(
                    "node", "server.js",
                    cwd=FOLDER,
                    env={**os.environ, "AUDIODEV": "hw:2,0"},
                    stdout=asyncio.subprocess.PIPE,
                )
                reader = asyncio.create_task(forward(process))

        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        clients.discard(ws)