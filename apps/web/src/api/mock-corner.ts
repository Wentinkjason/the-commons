// Mock only. These fixtures cannot inspect or expose any content from a real Commons profile.
import { checkCornerLayout, CORNER_LOOK_LIMIT, cornerAppearance, starterCorner, type CornerHelperSetting, type CornerImageView, type CornerLayout, type CornerView, type PersonProfile } from "@commons/shared";
import { ApiRequestError } from "./errors";

export function createMockCorner(readProfile: (id: string) => Promise<PersonProfile>) {
  let saved: CornerLayout = starterCorner();
  let version = 0;
  let savedAt = "";
  const helpers = new Set<string>();
  const past: { version: number; savedAt: string; layout: CornerLayout }[] = [];
  const view = (layout: CornerLayout): CornerView => {
    const { images: _images, ...appearance } = cornerAppearance(layout);
    return { ...appearance, pins: [] };
  };
  const valid = (raw: CornerLayout) => {
    const layout = checkCornerLayout(raw);
    if (!layout) throw new ApiRequestError(400, "Invalid Corner layout");
    return layout;
  };
  return {
    async getCorner(id: string): Promise<CornerView> {
      const profile = await readProfile(id);
      return profile.me ? { ...view(saved), editor: { version, layout: structuredClone(saved) } } : view(starterCorner());
    },
    async previewCorner(raw: CornerLayout): Promise<CornerView> { return view(valid(raw)); },
    async getCornerImages(): Promise<{ images: CornerImageView[] }> { return { images: [] }; },
    async startCornerUpload(_size: number): Promise<never> { throw new ApiRequestError(404, "Corner uploads are unavailable in this mock"); },
    async registerCornerImage(_id: string): Promise<never> { throw new ApiRequestError(404, "Corner uploads are unavailable in this mock"); },
    async getCornerLooks() {
      return { looks: past.map(({ version, savedAt, layout }) => ({ version, savedAt, template: layout.template })) };
    },
    async openCornerLook(chosen: number) {
      const look = past.find((it) => it.version === chosen);
      if (!look) throw new ApiRequestError(404, "Look not found");
      return { ...view(look.layout), editor: { version, layout: structuredClone(look.layout) } };
    },
    async getCornerHelpers(): Promise<{ agents: CornerHelperSetting[] }> {
      return { agents: [...helpers].map((agentId) => ({ agentId })) };
    },
    async setCornerHelper(agentId: string, enabled: boolean) {
      if (enabled) helpers.add(agentId); else helpers.delete(agentId);
      return { agentId, enabled };
    },
    async dismissCornerProposal(agentId: string, _proposalId: string) { return { agentId, dismissed: false }; },
    async saveCorner(baseVersion: number, raw: CornerLayout): Promise<CornerView> {
      if (baseVersion !== version) throw new ApiRequestError(409, "Your Corner has changed. Refresh first.");
      const next = valid(raw);
      if (version > 0) {
        past.unshift({ version, savedAt, layout: saved });
        past.length = Math.min(past.length, CORNER_LOOK_LIMIT);
      }
      saved = next;
      savedAt = new Date().toISOString();
      version++;
      return { ...view(saved), editor: { version, layout: structuredClone(saved) } };
    },
  };
}
