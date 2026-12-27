import { parentPort, workerData } from "node:worker_threads";
import type { ReviewReport } from "@hydra/contracts";
import { compare, render, type Format } from "./report.js";

const { db, report, format } = workerData as { db: string; report: ReviewReport; format: Format };
parentPort!.postMessage(render(compare(db, report), format));
