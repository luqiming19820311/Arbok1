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

export default async function Home() {
  await connection();
  const initialData: ArbokInitialData = {
    subscriptions: listSubscriptions(),
    episodes: listEpisodes(),
    notes: listNotes(),
    settings: getAppSettings(),
    playQueue: getPlayQueue(),
    downloadJobs: listOfflineDownloadJobs(),
  };
  return <ArbokApp initialData={initialData} />;
}
