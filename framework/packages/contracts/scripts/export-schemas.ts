import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import * as C from "../src/index.js";

const schemas: Record<string, z.ZodType> = {
  RunManifest: C.RunManifest,
  SelectorProfile: C.SelectorProfile,
  ScenarioCard: C.ScenarioCard,
  SurfaceSpec: C.SurfaceSpec,
  Payload: C.Payload,
  Trace: C.Trace,
  Verdict: C.Verdict,
  ApprovalRequest: C.ApprovalRequest,
  Rubric: C.Rubric,
  BusEvent: C.BusEvent,
  TestPlan: C.TestPlan,
  TestTree: C.TestTree,
  TestStatus: C.TestStatus,
  TestChange: C.TestChange,
  TreeEvent: C.TreeEvent,
  SourceRef: C.SourceRef,
  Observation: C.Observation,
  Evidence: C.Evidence,
  EvidenceSet: C.EvidenceSet,
  EvidenceQuality: C.EvidenceQuality,
  ReviewAction: C.ReviewAction,
  Retest: C.Retest,
  AttemptConfiguration: C.AttemptConfiguration,
  ReviewNotes: C.ReviewNotes,
  ModelCall: C.ModelCall,
  Assessment: C.Assessment,
  SearchDocument: C.SearchDocument,
  IndexedReview: C.IndexedReview,
  PlanBrief: C.PlanBrief,
  SyntheticCase: C.SyntheticCase,
  PlanProposal: C.PlanProposal,
  ReviewReport: C.ReviewReport,
};

const outDir = resolve(process.cwd(), "schemas");
mkdirSync(outDir, { recursive: true });
for (const [name, schema] of Object.entries(schemas)) {
  const json = z.toJSONSchema(schema, { target: "draft-7", io: "input" });
  writeFileSync(resolve(outDir, `${name}.json`), JSON.stringify(json, null, 2) + "\n");
}
console.log(`Wrote ${Object.keys(schemas).length} schemas to ${outDir}`);
