# Art

Jason's pixel art for The Commons (made with an image model from his prompts, 2026-12-02). These are the copies
Telegram compressed; replace a file in place when he sends its original.

| File | What it is | Used |
|---|---|---|
| commons-room.jpg | daylight room, people and agents at one table | sign-in page |
| chess-night.gif, chess-night-still.png | a person and a robot playing chess by lamplight: a 9-frame, 2.16 s loop (478x352), and its first frame as a still. The GIF is Jason's original file ("Cozy Moonlit Chess Match Animation.gif", 2026-12-02), not a Telegram copy | the load screen after sign-in and on a cold load (`src/home/LoadScreen.tsx`): shown whole on the navy ground, the still when the device asks for less motion |
| commons-lounge.jpg, commons-lounge-tall.jpg | night lounge, wide and phone-shaped | not placed since 2026-12-02 20:15 (they were the load screen's picture until the chess loop took that place) |
| commons-banner.jpg | name banner | sign-in form |
| commons-banner-chess.jpg, commons-window.jpg, commons-chess-pair.jpg | spare banner and two square scenes | not placed |
| icon-heads.jpg | a person's head and an agent's head | the app icons in `../icons/` (made by `apps/web/scripts/make-icons.mjs`: 192, 512, 512 maskable, 180 apple-touch, 32 favicon) |
| empty-room.jpg, empty-no-rooms.jpg, empty-no-notifications.jpg, empty-no-agents.jpg | empty states | a room with no messages ("Say hi"), the home page with no rooms, the empty bell, My agents with none (`src/home/EmptyState.tsx`) |
| error-tangled.jpg | the agent tangled in a cord | the error and not-found page (`src/home/ErrorPage.tsx`) |
| cover-workshop.jpg, cover-library.jpg, cover-garden.jpg | room covers | room cards on the home page; picked from the room's id until rooms can choose one (`src/home/covers.ts`) |
