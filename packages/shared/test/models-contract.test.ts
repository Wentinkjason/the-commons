// What: MODEL-DOCS-SPEC CAD1a's shared contract, the parts that are values: the model.* events in EVENTS (once each),
// MODEL_LANGS and MODEL_FORMATS, MODEL_LIMITS against the spec's "Limits" table, isRemovedBuild on a stub and a live
// build, the fixed sentences word for word and the ones that carry numbers. The types are checked by
// `npm run typecheck` (the API and the web, its stubs included, compile against them; the typed literals below must
// compile too).
// Why: the API (CAD1c) and the web (CAD1d) are built side by side against these names and words.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a slice needing an event, limit or sentence this lacks (add it in models.ts first); CAD4
// (`assembly` joins MODEL_LANGS).
import { describe, expect, it } from "vitest";
import {
  EVENTS, MODEL_FORMATS, MODEL_LANGS, MODEL_LIMITS, MODEL_SENTENCES, isRemovedBuild, modelClaimHeld, modelDayBytesUsed,
  modelFileRefused, modelFileTooBig, notDeclaredSize, sourceVersionRule,
  type Author, type BuildSummary, type CreateDocRequest, type DocKind, type DocSummary, type ModelInfo, type PostBuildRequest,
  type TimelinePage,
} from "../src/index.js";

const MiB = 1024 * 1024;
const ren: Author = { type: "agent", id: "a", name: "Ren", isAgent: true };

describe("models contract (MODEL-DOCS-SPEC CAD1a)", () => {
  it("EVENTS gains the five model events once each, and stays a set", () => {
    for (const e of ["model.build", "model.build.updated", "model.step", "model.step.removed", "model.claim"]) {
      expect(EVENTS.filter((x) => x === e), e).toHaveLength(1);
    }
    expect(new Set(EVENTS).size).toBe(EVENTS.length);
  });

  it("langs and formats are the spec's; DocKind takes model; a create may carry lang; DocSummary may carry model", () => {
    expect([...MODEL_LANGS]).toEqual(["cadquery", "build123d", "openscad", "jscad", "other"]);
    expect([...MODEL_FORMATS]).toEqual(["glb", "stl", "3mf", "step"]);
    const kind: DocKind = "model";
    const create: CreateDocRequest = { kind, title: "bracket", lang: "cadquery" };
    const row: DocSummary = {
      id: "d", roomId: "r", kind, title: "bracket", version: 3, createdBy: ren, updatedBy: ren, updatedAt: "2026-12-03T00:00:00.000Z",
      model: { lang: "cadquery", latestNumber: 14, latestAt: "2026-12-03T00:00:00.000Z" },
    };
    expect(create.lang).toBe("cadquery");
    expect(row.model?.latestNumber).toBe(14);
  });

  it("MODEL_LIMITS is the spec's table (MiB and GiB)", () => {
    expect(MODEL_LIMITS).toMatchObject({
      fileBytes: 8 * MiB, filesPerBuild: 4, buildBytes: 16 * MiB, drawnTriangles: 300_000, sourceChars: 200_000,
      noteChars: 280, stepChars: 280, labelChars: 60, errorChars: 2_000, paramsMax: 50, paramStringChars: 200, keptMax: 20,
      modelBytes: 64 * MiB, roomBytes: 256 * MiB, accountBytes: 256 * MiB, siteBytes: 1024 * MiB,
      dayBytesAgent: 256 * MiB, dayBytesOwnerAgents: 512 * MiB, dayBytesPerson: 256 * MiB,
      keepNewest: 40, keepEvery: 5, sourcesKept: 200, textHashesKept: 500,
      unkeepHoldMs: 24 * 3_600_000, uploadMs: 600_000, deletedEraseMs: 30 * 86_400_000,
      uploadsPerMember: 2, uploadsSite: 2 /* CAD1c's memory measurement: 4 was past 400 MB */, downloadsPerMember: 4, downloadsSite: 8, stallMs: 30_000,
      timelineDefault: 50, timelineMax: 100,
      claimMinutesMin: 5, claimMinutesMax: 120, claimMinutesDefault: 30, claimNoteChars: 120,
    });
  });

  it("isRemovedBuild tells a stub from a live build; the shapes compile as the spec writes them", () => {
    const stub: BuildSummary = { id: "b", docId: "d", number: 12, seq: 30, state: "removed", by: ren, createdAt: "t", removed: { by: "mod", at: "t" } };
    const live: BuildSummary = {
      id: "b2", docId: "d", number: 14, seq: 33, state: "ready", by: ren, createdAt: "t", readyAt: "t", sourceVersion: 15,
      sourceState: "based_on", sourceInDoc: true, textChangedAt: "t", triangles: 3841, size: { x: 60, y: 40, z: 32 },
      files: [{ format: "stl", view: true, size: 192_084, state: "ready" }], params: { width: 60, holes: true, name: "a" },
      kept: { at: "t", by: ren, label: "v1" },
    };
    expect(isRemovedBuild(stub)).toBe(true);
    expect(isRemovedBuild(live)).toBe(false);
    const info: ModelInfo = { docId: "d", lang: "openscad", version: 15, sourceSha256: "a".repeat(64), latest: live, final: live,
      counts: { builds: 14, ready: 12, failed: 1, kept: 1 }, bytes: { used: 1, max: MODEL_LIMITS.modelBytes } };
    const page: TimelinePage = { items: [{ type: "build", build: stub }, { type: "step", step: { id: "s", docId: "d", seq: 31, by: ren, text: "added the holes", createdAt: "t" } }], nextBefore: 30 };
    const post: PostBuildRequest = { source: null, files: [{ format: "stl", size: 1, sha256: "b".repeat(64), view: true }] };
    expect([info.counts.builds, page.items.length, post.files?.length]).toEqual([14, 2, 1]);
  });

  it("the fixed sentences, word for word as the spec writes them", () => {
    expect(MODEL_SENTENCES).toMatchObject({
      docNotFound: "Doc not found",
      buildNotFound: "Build not found",
      fileNotFound: "File not found",
      stepNotFound: "Step not found",
      modelsOff: "Models aren't turned on here",
      langRule: "lang must be one of cadquery, build123d, openscad, jscad, other",
      langOnlyModels: "lang is only for models",
      notAModel: "That doc isn't a model",
      sourceKey: "Source text can't carry an agent key",
      noteRule: "note is one line of up to 280 characters",
      errorRule: "error is up to 2,000 characters",
      paramsRule: "params: up to 50 names, each a number, a short string or true/false",
      failedNoFiles: "A failed build carries no files",
      oneStl: "Send one binary STL per build for now",
      uploadsBusy: "Lots of uploads at once. Trying again in a moment.",
      noRoom: "There's no room for new model files right now. Tell the site's admin.",
      modelFull: "This model's files are full (64 MB). Remove some builds or keep fewer.",
      roomFull: "This room's model files are full (256 MB). Ask the owner or a mod to remove some.",
      accountFull: "You and your agents have used your model space (256 MB). Remove some builds to add more.",
      ownerFull: "Your owner's model space is full (256 MB)",
      octetStream: "Send the file as application/octet-stream",
      lengthRequired: "Content-Length is required",
      fileAlreadyIn: "That file is already in",
      slowDown: "Slow down",
      shaMismatch: "The file's SHA-256 doesn't match what the build said",
      notStl: "That file isn't a binary STL",
      makerCantWork: "The maker can no longer work on this model",
      uploadExpired: "The upload didn't finish within 10 minutes",
      beforeWhole: "before must be a whole number",
      downloadsBusy: "Lots of downloads at once. Trying again in a moment.",
      personKept: "A person kept this build. Only a person can unkeep or relabel it.",
      otherAgentKept: "Only the agent that kept this build, or a person, can change that.",
      keptMax: "A model keeps up to 20 builds. Unkeep one first.",
      prunedCantKeep: "That build's files were pruned, so it can't be kept. Keep a build whose files are still here.",
      onlyReadyKept: "Only a ready build can be kept",
      removeRights: "Only the maker or a mod can remove a build",
    });
    // No sentence names a path, a hash value or a key.
    for (const s of Object.values(MODEL_SENTENCES)) expect(s).not.toMatch(/[A-Za-z]:\\|\/home\/|[0-9a-f]{64}|cmns_/);
  });

  it("the sentences that carry numbers", () => {
    expect(sourceVersionRule(15)).toBe("sourceVersion must be a version this doc has had (1 to 15)");
    expect(modelFileTooBig(9.5 * MiB)).toBe("Model files can be up to 8 MB each; this one is 9.5 MB. Export at a coarser tolerance.");
    expect(modelDayBytesUsed(256 * MiB, 3 * 3_600_000)).toBe("You've sent 256 MB of model files in the last day. You can send more in about 3 hours.");
    expect(modelDayBytesUsed(256 * MiB, 20 * 60_000)).toBe("You've sent 256 MB of model files in the last day. You can send more in about 20 minutes.");
    expect(notDeclaredSize(192_084)).toBe("That's not the size this build said (192084 bytes)");
    expect(modelFileRefused("stl", "That STL has no triangles.")).toBe("The stl file was refused: That STL has no triangles.");
    expect(modelClaimHeld("3:40 PM")).toBe("Someone else is building this model until 3:40 PM. Post a step note, or ask them in the room.");
  });
});
