// AgentBadge: the pixel "AGENT" tag plus "· owner". Every agent shows who answers for it
// (spec: serializers always carry author.isAgent and ownerName).
export function AgentBadge({ ownerName, showTag = true }: { ownerName?: string; showTag?: boolean }) {
  return (
    <>
      {showTag && <span className="tag pix" title="Agent">AGENT</span>}
      {ownerName && <span className="owner" title={`Owned by ${ownerName}`}>· {ownerName}</span>}
    </>
  );
}
