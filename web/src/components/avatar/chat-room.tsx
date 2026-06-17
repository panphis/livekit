"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ConnectionState,
  LocalVideoTrack,
  RemoteParticipant,
  RemoteTrack,
  RemoteTrackPublication,
  Room,
  RoomEvent,
  Track,
  VideoQuality,
} from "livekit-client";
import { Phone, PhoneOff } from "lucide-react";
import { Button } from "@/components/ui/button";

import { cn } from "@/lib/utils";

type SessionInfo = {
  token: string;
  url: string;
  roomName: string;
  identity: string;
};

type CallStatus = "idle" | "connecting" | "connected" | "error";

function attachTrack(
  track: LocalVideoTrack | RemoteTrack | null,
  element: HTMLMediaElement | null,
) {
  if (!track || !element) {
    return undefined;
  }

  track.attach(element);
  return () => {
    track.detach(element);
  };
}

function getAvatarParticipant(
  room: Room | null,
): RemoteParticipant | undefined {
  if (!room) {
    return undefined;
  }

  return Array.from(room.remoteParticipants.values()).find(
    (participant) => participant.identity === "avatar-bot",
  );
}

function VideoPanel({
  label,
  description,
  track,
  mirrored = false,
  objectFit = "cover",
  placeholder,
}: {
  label: string;
  description: string;
  track: LocalVideoTrack | RemoteTrack | null;
  mirrored?: boolean;
  objectFit?: "cover" | "contain";
  placeholder: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => attachTrack(track, videoRef.current), [track]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="text-left">
          <p className="text-sm font-medium">{label}</p>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-xs",
            track
              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              : "bg-muted text-muted-foreground",
          )}
        >
          {track ? "推流中" : "等待中"}
        </span>
      </div>
      <div className="relative aspect-video overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-foreground/10">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={mirrored}
          className={cn(
            "h-full w-full",
            objectFit === "cover" ? "object-cover" : "object-contain",
            mirrored && "scale-x-[-1]",
            !track && "hidden",
          )}
        />
        {!track && (
          <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-sm text-zinc-400">
            {placeholder}
          </div>
        )}
      </div>
    </div>
  );
}

export default function ChatRoom() {
  const roomRef = useRef<Room | null>(null);
  const remoteAudioElementsRef = useRef<HTMLMediaElement[]>([]);
  const attachedAudioSidsRef = useRef<Set<string>>(new Set());
  const [status, setStatus] = useState<CallStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [localVideoTrack, setLocalVideoTrack] =
    useState<LocalVideoTrack | null>(null);
  const [remoteVideoTrack, setRemoteVideoTrack] = useState<RemoteTrack | null>(
    null,
  );

  const requestAvatarVideoQuality = useCallback(
    (publication: RemoteTrackPublication | undefined) => {
      publication?.setVideoQuality(VideoQuality.HIGH);
    },
    [],
  );

  const syncRemoteTrack = useCallback(
    (room: Room) => {
      const avatar = getAvatarParticipant(room);
      const publication = avatar
        ? Array.from(avatar.videoTrackPublications.values()).find(
            (item) => item.source === Track.Source.Camera,
          )
        : undefined;

      requestAvatarVideoQuality(publication);
      setRemoteVideoTrack(publication?.track ?? null);
    },
    [requestAvatarVideoQuality],
  );

  const detachRemoteAudio = useCallback(() => {
    for (const element of remoteAudioElementsRef.current) {
      element.remove();
    }
    remoteAudioElementsRef.current = [];
    attachedAudioSidsRef.current.clear();
  }, []);

  const attachRemoteAudio = useCallback((track: RemoteTrack) => {
    const trackSid = track.sid;
    if (!trackSid || attachedAudioSidsRef.current.has(trackSid)) {
      return;
    }

    attachedAudioSidsRef.current.add(trackSid);
    const element = track.attach();
    element.style.display = "none";
    document.body.appendChild(element);
    remoteAudioElementsRef.current.push(element);
  }, []);

  const cleanupRoom = useCallback(async () => {
    const room = roomRef.current;
    roomRef.current = null;

    setLocalVideoTrack(null);
    setRemoteVideoTrack(null);
    setSession(null);
    setStatus("idle");
    detachRemoteAudio();

    if (!room) {
      return;
    }

    room.removeAllListeners();

    const localTracks = Array.from(
      room.localParticipant.trackPublications.values(),
    )
      .map((publication) => publication.track)
      .filter(Boolean);

    for (const track of localTracks) {
      track?.stop();
    }

    await room.disconnect();
  }, [detachRemoteAudio]);

  const startCall = useCallback(async () => {
    setStatus("connecting");
    setErrorMessage(null);

    try {
      const response = await fetch("/api/session", { method: "POST" });
      const payload = (await response.json()) as SessionInfo & {
        error?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error ?? "无法创建通话会话");
      }

      const room = new Room({
        adaptiveStream: false,
        dynacast: true,
      });

      roomRef.current = room;

      room
        .on(RoomEvent.ConnectionStateChanged, (state: ConnectionState) => {
          if (state === ConnectionState.Connected) {
            setStatus("connected");
          }
        })
        .on(
          RoomEvent.TrackSubscribed,
          (
            track: RemoteTrack,
            publication: RemoteTrackPublication,
            participant: RemoteParticipant,
          ) => {
            if (participant.identity !== "avatar-bot") {
              return;
            }

            if (track.kind === Track.Kind.Video) {
              requestAvatarVideoQuality(publication);
              setRemoteVideoTrack(track);
            }

            if (track.kind === Track.Kind.Audio) {
              attachRemoteAudio(track);
            }
          },
        )
        .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
          if (track.kind === Track.Kind.Video) {
            setRemoteVideoTrack(null);
          }
        })
        .on(RoomEvent.ParticipantConnected, () => {
          syncRemoteTrack(room);
        })
        .on(RoomEvent.Disconnected, () => {
          setStatus("idle");
        });

      await room.connect(payload.url, payload.token);
      await room.startAudio();
      await room.localParticipant.setCameraEnabled(true);
      await room.localParticipant.setMicrophoneEnabled(true);

      const cameraPublication = room.localParticipant.getTrackPublication(
        Track.Source.Camera,
      );
      setLocalVideoTrack(
        (cameraPublication?.track as LocalVideoTrack | undefined) ?? null,
      );

      syncRemoteTrack(room);
      setSession(payload);
      setStatus("connected");
    } catch (error) {
      console.error("[chat-room]", error);
      setErrorMessage(
        error instanceof Error ? error.message : "连接失败，请稍后重试",
      );
      setStatus("error");
      await cleanupRoom();
    }
  }, [
    attachRemoteAudio,
    cleanupRoom,
    requestAvatarVideoQuality,
    syncRemoteTrack,
  ]);

  const hangUp = useCallback(async () => {
    await cleanupRoom();
  }, [cleanupRoom]);

  useEffect(() => {
    return () => {
      void cleanupRoom();
    };
  }, [cleanupRoom]);

  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        <VideoPanel
          label="我"
          description="本地摄像头 / 麦克风"
          track={localVideoTrack}
          mirrored
          placeholder="开始通话后将显示你的画面"
        />
        <VideoPanel
          label="虚拟人物"
          description="后端 bot 推送的 MP4 流"
          track={remoteVideoTrack}
          objectFit="contain"
          placeholder="连接成功后自动显示虚拟人物画面"
        />
      </div>

      {session && (
        <div className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <p>房间：{session.roomName}</p>
          <p>身份：{session.identity}</p>
        </div>
      )}

      {errorMessage && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {errorMessage}
        </div>
      )}
      {status === "idle" || status === "error" ? (
        <Button onClick={startCall}>
          <Phone data-icon="inline-start" />
          开始通话
        </Button>
      ) : status === "connecting" ? (
        <Button disabled>
          <Phone data-icon="inline-start" />
          连接中...
        </Button>
      ) : (
        <Button variant="destructive" onClick={hangUp}>
          <PhoneOff data-icon="inline-start" />
          挂断
        </Button>
      )}
    </>
  );
}
