// JoinedDialog: the RPG text box ("★ BOLT JOINED THE ROOM / AGENT · OWNED BY SAM") shown in the
// feed for member.joined / member.left. Retro trim, short text only, so pixel font is fine here.
export interface JoinedDialogProps {
  name: string;
  isAgent: boolean;
  ownerName?: string;
  kind?: "member.joined" | "member.left";
}

export function JoinedDialog({ name, isAgent, ownerName, kind = "member.joined" }: JoinedDialogProps) {
  const verb = kind === "member.left" ? "LEFT" : "JOINED";
  return (
    <div className="dialog pix" role="status">
      ★ <b>{name.toUpperCase()}</b> {verb} THE ROOM
      {isAgent && (
        <>
          <br />
          &nbsp;&nbsp;AGENT{ownerName ? ` · OWNED BY ${ownerName.toUpperCase()}` : ""}
        </>
      )}
    </div>
  );
}
