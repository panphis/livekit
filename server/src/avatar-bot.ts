import { spawn, execFile, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import {
  AudioFrame,
  AudioSource,
  LocalAudioTrack,
  LocalVideoTrack,
  Room,
  RoomEvent,
  TrackPublishOptions,
  TrackSource,
  VideoBufferType,
  VideoFrame,
  VideoSource,
} from "@livekit/rtc-node";
import { AccessToken } from "livekit-server-sdk";

const AVATAR_IDENTITY = "avatar-bot";
const execFileAsync = promisify(execFile);

type VideoMeta = {
  width: number;
  height: number;
  fps: number;
};

async function probeVideoMeta(videoPath: string): Promise<VideoMeta> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height,r_frame_rate",
    "-of",
    "json",
    videoPath,
  ]);

  const stream = JSON.parse(stdout).streams?.[0];
  if (!stream?.width || !stream?.height) {
    throw new Error(`Unable to probe video metadata for ${videoPath}`);
  }

  const [fpsNum, fpsDen] = String(stream.r_frame_rate ?? "25/1")
    .split("/")
    .map(Number);

  return {
    width: stream.width,
    height: stream.height,
    fps: fpsDen ? Math.round(fpsNum / fpsDen) : 25,
  };
}

export type AvatarBotSession = {
  roomName: string;
  room: Room;
  abortController: AbortController;
  ffmpegProcesses: ChildProcess[];
  stopping: boolean;
  videoTrack?: LocalVideoTrack;
  videoSource?: VideoSource;
  audioTrack?: LocalAudioTrack;
  audioSource?: AudioSource;
};

let cleanupPromise: Promise<void> | null = null;

export function createAvatarToken(roomName: string): Promise<string> {
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;

  if (!apiKey || !apiSecret) {
    throw new Error("Missing LIVEKIT_API_KEY or LIVEKIT_API_SECRET");
  }

  const token = new AccessToken(apiKey, apiSecret, {
    identity: AVATAR_IDENTITY,
    name: "虚拟人物",
  });

  token.addGrant({
    roomJoin: true,
    room: roomName,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });

  return token.toJwt();
}

function spawnFfmpeg(args: string[]): ChildProcess {
  const ffmpeg = spawn("ffmpeg", args, {
    stdio: ["ignore", "pipe", "pipe"],
  });

  ffmpeg.stderr.on("data", (chunk: Buffer) => {
    const message = chunk.toString();
    if (message.toLowerCase().includes("error")) {
      console.error("[ffmpeg]", message.trim());
    }
  });

  return ffmpeg;
}

async function publishVideoLoop(
  room: Room,
  videoPath: string,
  sourceMeta: VideoMeta,
  width: number,
  height: number,
  fps: number,
  abortSignal: AbortSignal,
): Promise<{ source: VideoSource; track: LocalVideoTrack; ffmpeg: ChildProcess }> {
  const source = new VideoSource(width, height);
  const track = LocalVideoTrack.createVideoTrack("avatar-video", source);

  const options = new TrackPublishOptions({
    source: TrackSource.SOURCE_CAMERA,
    videoEncoding: {
      maxFramerate: fps,
      maxBitrate: BigInt(process.env.VIDEO_MAX_BITRATE ?? 4_000_000),
    },
  });

  const localParticipant = room.localParticipant;
  if (!localParticipant) {
    throw new Error("Local participant is not available");
  }

  await localParticipant.publishTrack(track, options);

  const frameSize = width * height * 4;
  let pending = Buffer.alloc(0);
  const needsScale =
    width !== sourceMeta.width || height !== sourceMeta.height;

  const ffmpeg = spawnFfmpeg([
    "-hide_banner",
    "-loglevel",
    "error",
    "-re",
    "-stream_loop",
    "-1",
    "-i",
    videoPath,
    "-an",
    ...(needsScale
      ? ["-vf", `scale=${width}:${height}:flags=lanczos`]
      : []),
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "-",
  ]);

  ffmpeg.stdout?.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);

    while (pending.length >= frameSize) {
      const frameBuffer = pending.subarray(0, frameSize);
      pending = pending.subarray(frameSize);

      if (abortSignal.aborted) {
        return;
      }

      const frame = new VideoFrame(
        new Uint8Array(frameBuffer),
        width,
        height,
        VideoBufferType.RGBA,
      );
      source.captureFrame(frame);
    }
  });

  abortSignal.addEventListener("abort", () => {
    ffmpeg.kill("SIGTERM");
  });

  return { source, track, ffmpeg };
}

async function publishAudioLoop(
  room: Room,
  videoPath: string,
  abortSignal: AbortSignal,
): Promise<{ source: AudioSource; track: LocalAudioTrack; ffmpeg: ChildProcess }> {
  const sampleRate = 48_000;
  const channels = 1;
  const source = new AudioSource(sampleRate, channels);
  const track = LocalAudioTrack.createAudioTrack("avatar-audio", source);

  const options = new TrackPublishOptions({
    source: TrackSource.SOURCE_MICROPHONE,
  });

  const localParticipant = room.localParticipant;
  if (!localParticipant) {
    throw new Error("Local participant is not available");
  }

  await localParticipant.publishTrack(track, options);

  const bytesPerSample = 2;
  const chunkSamples = 960;
  const chunkSize = chunkSamples * channels * bytesPerSample;
  let pending = Buffer.alloc(0);

  const ffmpeg = spawnFfmpeg([
    "-hide_banner",
    "-loglevel",
    "error",
    "-re",
    "-stream_loop",
    "-1",
    "-i",
    videoPath,
    "-vn",
    "-f",
    "s16le",
    "-ar",
    String(sampleRate),
    "-ac",
    String(channels),
    "-",
  ]);

  ffmpeg.stdout?.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
  });

  const pumpAudio = async () => {
    while (!abortSignal.aborted) {
      while (pending.length >= chunkSize) {
        const audioBuffer = pending.subarray(0, chunkSize);
        pending = pending.subarray(chunkSize);

        const frame = AudioFrame.create(sampleRate, channels, chunkSamples);
        frame.data.set(
          new Int16Array(
            audioBuffer.buffer,
            audioBuffer.byteOffset,
            chunkSamples,
          ),
        );

        await source.captureFrame(frame);
      }

      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  void pumpAudio();

  abortSignal.addEventListener("abort", () => {
    ffmpeg.kill("SIGTERM");
  });

  return { source, track, ffmpeg };
}

export async function startAvatarBot(roomName: string): Promise<AvatarBotSession> {
  if (cleanupPromise) {
    await cleanupPromise;
  }

  const livekitUrl = process.env.LIVEKIT_URL;
  if (!livekitUrl) {
    throw new Error("Missing LIVEKIT_URL");
  }

  const videoPath = resolve(
    process.cwd(),
    process.env.VIDEO_PATH ?? "../sample.mp4",
  );
  const sourceMeta = await probeVideoMeta(videoPath);
  const width = Number(process.env.VIDEO_WIDTH ?? sourceMeta.width);
  const height = Number(process.env.VIDEO_HEIGHT ?? sourceMeta.height);
  const fps = Number(process.env.VIDEO_FPS ?? sourceMeta.fps);

  console.log(
    `[avatar-bot] streaming ${videoPath} at ${width}x${height}@${fps}fps`,
  );

  const token = await createAvatarToken(roomName);
  const room = new Room();
  const abortController = new AbortController();
  const ffmpegProcesses: ChildProcess[] = [];

  room.on(RoomEvent.ParticipantDisconnected, (participant) => {
    if (participant.identity !== AVATAR_IDENTITY) {
      console.log(`[avatar-bot] user left room ${roomName}, stopping bot`);
      abortController.abort();
    }
  });

  room.on(RoomEvent.Disconnected, () => {
    abortController.abort();
  });

  await room.connect(livekitUrl, token, {
    autoSubscribe: true,
    dynacast: true,
  });

  console.log(`[avatar-bot] joined room ${roomName}`);

  const video = await publishVideoLoop(
    room,
    videoPath,
    sourceMeta,
    width,
    height,
    fps,
    abortController.signal,
  );
  ffmpegProcesses.push(video.ffmpeg);

  let audioTrack: LocalAudioTrack | undefined;
  let audioSource: AudioSource | undefined;

  try {
    const audio = await publishAudioLoop(room, videoPath, abortController.signal);
    ffmpegProcesses.push(audio.ffmpeg);
    audioTrack = audio.track;
    audioSource = audio.source;
    console.log(`[avatar-bot] audio track published for room ${roomName}`);
  } catch (error) {
    console.warn("[avatar-bot] audio publish failed, continuing with video only", error);
  }

  return {
    roomName,
    room,
    abortController,
    ffmpegProcesses,
    stopping: false,
    videoTrack: video.track,
    videoSource: video.source,
    audioTrack,
    audioSource,
  };
}

export async function stopAvatarBot(session: AvatarBotSession): Promise<void> {
  if (session.stopping) {
    if (cleanupPromise) {
      await cleanupPromise;
    }
    return;
  }

  session.stopping = true;

  cleanupPromise = (async () => {
    session.abortController.abort();

    for (const ffmpeg of session.ffmpegProcesses) {
      if (!ffmpeg.killed) {
        ffmpeg.kill("SIGTERM");
      }
    }

    session.room.removeAllListeners();

    try {
      await session.videoTrack?.close(false);
      await session.audioTrack?.close(false);
      await session.videoSource?.close();
      await session.audioSource?.close();
    } catch (error) {
      console.warn("[avatar-bot] failed to close tracks", error);
    }

    if (session.room.isConnected) {
      await session.room.disconnect();
    }

    console.log(`[avatar-bot] stopped room ${session.roomName}`);
  })();

  try {
    await cleanupPromise;
  } finally {
    cleanupPromise = null;
  }
}
