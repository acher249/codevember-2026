import Link from "next/link";
import Dive from "@/17-kelp/mission-undertow/Dive";

export const metadata = {
  title: "Mission: Undertow | Codevember 2026",
  description: "Dive through the kelp forest and follow a sonar contact to the Echo 02 research station."
};

export default function UndertowPage() {
  return (
    <main style={{ position: "fixed", inset: 0 }}>
      <Dive musicUrl={process.env.UNDERTOW_MUSIC_URL} />
      <Link prefetch={false} href="/17-kelp/" style={{ position: "absolute", top: 16, left: 20, zIndex: 7, color: "#dffff9" }}>
        ← Day 17 · Kelp
      </Link>
    </main>
  );
}
