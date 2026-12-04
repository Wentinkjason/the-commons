// What: the mock's models switch (MODEL-DOCS-SPEC CAD1d): off unless localStorage `commons.mock.models` = "1", as the
// API's MODELS_ENABLED is off unless set. Apart from api/mock-models.ts so the app's first chunk can ask the switch
// without carrying the models mock (that loads with import() only while the switch is on).
// How to tell it works: api/mock-models.test.ts (off: every call the edge's 404, no model doc in the list).
// What makes it stale: models turned on by default in the mock (the owner's call, decision 14).
export const MOCK_MODELS_FLAG = "commons.mock.models";
export function mockModelsOn(): boolean {
  try { return typeof localStorage !== "undefined" && localStorage.getItem(MOCK_MODELS_FLAG) === "1"; } catch { return false; }
}
