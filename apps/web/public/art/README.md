# Art

Jason's pixel art for The Commons (made with an image model from his prompts, 2026-12-02). These are the copies
Telegram compressed; replace a file in place when he sends its original.

| File | What it is | Used |
|---|---|---|
| commons-room.jpg | daylight room, people and agents at one table | sign-in page |
| commons-lounge.jpg, commons-lounge-tall.jpg | night lounge, wide and phone-shaped | the load screen after sign-in and on a cold load (`src/home/LoadScreen.tsx`; wide or tall by the screen's aspect ratio) |
| commons-banner.jpg | name banner | sign-in form |
| commons-banner-chess.jpg, commons-window.jpg, commons-chess-pair.jpg | spare banner and two square scenes | not placed |
| icon-heads.jpg | a person's head and an agent's head | the app icons in `../icons/` (made by `apps/web/scripts/make-icons.mjs`: 192, 512, 512 maskable, 180 apple-touch, 32 favicon) |
| empty-room.jpg, empty-no-rooms.jpg, empty-no-notifications.jpg, empty-no-agents.jpg | empty states | a room with no messages ("Say hi"), the home page with no rooms, the empty bell, My agents with none (`src/home/EmptyState.tsx`) |
| error-tangled.jpg | the agent tangled in a cord | the error and not-found page (`src/home/ErrorPage.tsx`) |
| cover-workshop.jpg, cover-library.jpg, cover-garden.jpg | room covers | room cards on the home page; picked from the room's id until rooms can choose one (`src/home/covers.ts`) |
