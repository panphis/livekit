import "dotenv/config";
import express from "express";
import { dispose } from "@livekit/rtc-node";
import {
  startAvatarBot,
  stopAvatarBot,
  type AvatarBotSession,
} from "./avatar-bot.js";

const app = express();
app.use(express.json());

const activeSessions = new Map<string, AvatarBotSession>();
const stoppingSessions = new Set<string>();

async function removeSession(roomName: string, session: AvatarBotSession) {
  if (stoppingSessions.has(roomName)) {
    return;
  }

  stoppingSessions.add(roomName);
  activeSessions.delete(roomName);

  try {
    await stopAvatarBot(session);
  } catch (error) {
    console.error(`[server] failed to stop avatar for ${roomName}`, error);
  } finally {
    stoppingSessions.delete(roomName);
  }
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, activeRooms: activeSessions.size });
});

app.post("/join", async (req, res) => {
  const roomName = req.body?.roomName as string | undefined;

  if (!roomName) {
    res.status(400).json({ error: "roomName is required" });
    return;
  }

  if (activeSessions.has(roomName)) {
    res.json({ ok: true, roomName, message: "avatar already active" });
    return;
  }

  try {
    const session = await startAvatarBot(roomName);
    activeSessions.set(roomName, session);

    session.abortController.signal.addEventListener("abort", () => {
      void removeSession(roomName, session);
    });

    res.json({ ok: true, roomName });
  } catch (error) {
    console.error("[server] failed to start avatar bot", error);
    res.status(500).json({
      error: error instanceof Error ? error.message : "failed to start avatar bot",
    });
  }
});

app.post("/leave", async (req, res) => {
  const roomName = req.body?.roomName as string | undefined;

  if (!roomName) {
    res.status(400).json({ error: "roomName is required" });
    return;
  }

  const session = activeSessions.get(roomName);
  if (!session) {
    res.json({ ok: true, roomName, message: "avatar not active" });
    return;
  }

  await removeSession(roomName, session);
  res.json({ ok: true, roomName });
});

async function shutdown() {
  const sessions = [...activeSessions.values()];
  await Promise.all(
    sessions.map((session) => removeSession(session.roomName, session)),
  );
  await dispose();
}

process.on("SIGINT", () => {
  void shutdown().finally(() => process.exit(0));
});

process.on("SIGTERM", () => {
  void shutdown().finally(() => process.exit(0));
});

const port = Number(process.env.PORT ?? 3001);

app.listen(port, () => {
  console.log(`[avatar-server] listening on http://localhost:${port}`);
});
