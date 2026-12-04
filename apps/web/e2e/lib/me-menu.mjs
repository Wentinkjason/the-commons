// What: reach the me menu (SPACES-SPEC S1: the avatar at the spine's foot; PROFILE, MY AGENTS, SIGN OUT) and follow
// one of its items, at any width: on a phone the spine is in the ☰ drawer, so the drawer opens first.
// Why: PROFILE and My agents left the room list's foot for the me menu in S1; every check that went to /profile or
// /agents through the shell goes through here, so the next move of that menu is one file to change.
// How to tell it works: agents.mjs, agents-in-rooms.mjs and spaces.mjs reach /agents and /profile through it.
// What makes it stale: the me menu's markup (.spine-me, .me-menu [data-item]) or the ☰'s name ("Open rooms").

/** Is the spine's avatar on screen (desktop, or the drawer already open)? */
async function meButtonShown(page) {
  return page.evaluate(() => {
    const b = document.querySelector(".spine-me");
    if (!b) return false;
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
  });
}

/** Open the me menu (through the ☰ drawer when the spine is off screen). */
export async function openMeMenu(page, timeout = 15_000) {
  await page.waitForSelector(".spine-me", { timeout });
  if (!(await meButtonShown(page))) {
    const burger = await page.waitForFunction(
      () => [...document.querySelectorAll("button.menu-btn")].find((b) => b.getClientRects().length && b.getBoundingClientRect().width > 0),
      { timeout },
    );
    await burger.asElement().click();
    await page.waitForFunction(() => {
      const b = document.querySelector(".spine-me");
      const r = b?.getBoundingClientRect();
      return r && r.left >= 0 && r.right <= innerWidth; // the drawer has finished sliding in
    }, { timeout });
  }
  if (!(await page.$(".me-menu"))) await page.click(".spine-me");
  await page.waitForSelector(".me-menu [data-item]", { visible: true, timeout });
}

/** Follow PROFILE, MY AGENTS or SIGN OUT: `item` is "profile", "agents" or "signout". */
export async function meMenuItem(page, item, timeout = 15_000) {
  await openMeMenu(page, timeout);
  await page.click(`.me-menu [data-item="${item}"]`);
}
