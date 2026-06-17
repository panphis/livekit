import { randomUUID } from "node:crypto";
import { AccessToken } from "livekit-server-sdk";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

function getLiveKitEnv() {
  const url = process.env.LIVEKIT_URL;
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;

  if (!url || !apiKey || !apiSecret) {
    throw new Error("Missing LiveKit environment variables");
  }

  return { url, apiKey, apiSecret };
}

async function startAvatarBot(roomName: string) {
  const avatarServerUrl = process.env.AVATAR_SERVER_URL ?? "http://localhost:3001";

  const response = await fetch(`${avatarServerUrl}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomName }),
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as
      | { error?: string }
      | null;
    throw new Error(payload?.error ?? "Failed to start avatar bot");
  }
}

export async function POST() {
  try {
    const { url, apiKey, apiSecret } = getLiveKitEnv();
    const roomName = `room-${randomUUID()}`;
    const identity = `user-${randomUUID().slice(0, 8)}`;

    const token = new AccessToken(apiKey, apiSecret, {
      identity,
      name: "我",
    });

    token.addGrant({
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    await startAvatarBot(roomName);

    return NextResponse.json({
      token: await token.toJwt(),
      url,
      roomName,
      identity,
    });
  } catch (error) {
    console.error("[api/session]", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to create session",
      },
      { status: 500 },
    );
  }
}
