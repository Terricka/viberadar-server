# import os, subprocess
import asyncio, os
from pathlib import Path
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
# from fastapi import FastAPI, Header, HTTPException

app = FastAPI()
TOKEN = "289e32urfw9f0iqfolnfsv"
FOLDER = Path(__file__).parent
process = None
reader = None
clients = set()
lock = asyncio.Lock()

async def forward(proc):
	async for line in proc.stdout:
		text = line.decode().strip()
		if not text.startswith("DATA "):
			print(text)
			continue
		for ws in list(clients):
			try:
				await ws.send_text(text[5:])
			except Exception:
				clients.discard(ws)

@app.websocket("/ws")
async def connect(ws: WebSocket):
		global process, reader
		if ws.headers.get("x-token") != TOKEN:
			await ws.close(code=1008)
			return
		await ws.accept()
		clients.add(ws)
		async with lock:
			if process is None or process.returncode is not None:
				process = await asyncio.create_subprocess_exec(
					"node", "server.js",
					cwd=FOLDER,
					env={**os.environ, "AUDIODEV": "hw:2,0"},
					stdout=asyncio.subprocess.PIPE,
				)
				reader = asyncio.create_task(forward(process))
		try:
			while True:
				await ws.receive_text()
		except WebSocketDisconnect:
			clients.discard(ws)

# @app.post("/run")
# def run(x_token: str = Header("")):
    # global process
    # if x_token != TOKEN:
        # raise HTTPException(401)
    # if process and process.poll() is None:
        # return {"status": "already running"}
    # process = subprocess.Popen(
        # ["node", "server.js"],
        # cwd=FOLDER,
        # env={**os.environ, "AUDIODEV": "hw:2,0"},
    # )
    # return {"status": "started"}
