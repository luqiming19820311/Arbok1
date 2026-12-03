import { connection } from "next/server";
import { ArbokApp, type ArbokInitialData } from "@/components/arbok/arbok-app";
import {
  getAppSettings,
  getPlayQueue,
  listEpisodes,
  listNotes,
  listSubscriptions,
} from "@/lib/server/db";
import { listOfflineDownloadJobs } from "@/lib/server/downloads";

export const instant = false;

function loadSafeInitialData(): ArbokInitialData | undefined {
  try {
    const raw: ArbokInitialData = {
      subscriptions: listSubscriptions(),
      episodes: listEpisodes(),
      notes: listNotes(),
      settings: getAppSettings(),
      playQueue: getPlayQueue(),
      downloadJobs: listOfflineDownloadJobs(),
    };
    // Ensure strictly plain JSON objects cross the React Server -> Client boundary.
    return JSON.parse(JSON.stringify(raw)) as ArbokInitialData;
  } catch (err) {
    console.error("[Arbok SSR] Failed to load initial SQLite data:", err);
    return undefined;
  }
}

export default async function Home() {
  await connection();
  const initialData = loadSafeInitialData();
  return <ArbokApp initialData={initialData} />;
}
