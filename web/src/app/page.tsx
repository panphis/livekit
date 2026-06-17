import ChatRoom from "@/components/avatar/chat-room";

export default function Home() {
  return (
    <div className="flex min-h-full flex-1 flex-col items-center justify-center bg-zinc-50 px-6 dark:bg-black">
      <ChatRoom />
    </div>
  );
}
