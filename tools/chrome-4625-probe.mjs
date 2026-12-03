// Probe: does ONE Chrome launch cause a failed Windows logon (Security event 4625)?
//
// WHY: on Windows, Chrome's password manager asks "is the OS password blank" by calling LogonUser with an
// empty password, once per fresh profile. Each call is a failed logon for the local account; enough of them
// lock the account (2026-12-02: 350 failures and 7 lockouts in three hours from the e2e checks).
// This script launches Chrome once in a chosen way, notes the pids of that Chrome, closes it, then counts
// the 4625 events whose ProcessId is one of those pids. Expected with the fix in place: 0.
//
// Run (ELEVATED shell, the Security log needs it):
//   node tools/chrome-4625-probe.mjs fresh        the old way, a bare new profile      -> expect 1
//   node tools/chrome-4625-probe.mjs lib          through apps/web/e2e/lib/chrome.mjs  -> expect 0
// Options: --hold=<seconds the browser stays open, default 8>  --keep (leave the profile dir for reading)
//          --args=<extra chrome switches, comma separated>  --seed=<json file merged into Local State>
//          --template=<dir copied into the new profile first>  --headful
// Each run is ONE Chrome launch. Do not loop it: a failing configuration adds to the lockout counter.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteerCore from "puppeteer-core";

const mode = process.argv[2] ?? "fresh";
const opt = (name, fallback) => {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.includes("=") ? hit.slice(hit.indexOf("=") + 1) : true;
};
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const hold = Number(opt("hold", 8));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (script) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" }).trim();

const dir = mkdtempSync(join(tmpdir(), `commons-probe4625-${mode}-`));
let puppeteer = puppeteerCore;
if (mode === "lib") puppeteer = (await import("../apps/web/e2e/lib/chrome.mjs")).default;
const template = opt("template", null);
if (template) cpSync(template, dir, { recursive: true });
const seed = opt("seed", null);
if (seed) {
  const file = join(dir, "Local State");
  const have = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  writeFileSync(file, JSON.stringify({ ...have, ...JSON.parse(readFileSync(seed, "utf8")) }));
}
const extra = opt("args", "") ? String(opt("args", "")).split(",") : [];

// Start the window one second early: event times and this clock are the same machine clock, the margin is for rounding.
const t0 = new Date(Date.now() - 1000);
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: !opt("headful", false), userDataDir: dir,
  args: ["--no-first-run", "--no-default-browser-check", "--disable-extensions", ...extra],
});
const page = await browser.newPage();
await page.goto("about:blank");
const pids = new Set([browser.process().pid]);
// Every chrome.exe whose command line names OUR profile dir is ours (children carry --user-data-dir too).
const mine = () => {
  const out = ps(`Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${dir.replace(/'/g, "''")}*' } | ForEach-Object { $_.ProcessId }`);
  for (const line of out.split(/\s+/)) if (/^\d+$/.test(line)) pids.add(Number(line));
};
mine();
await sleep(hold * 1000);
mine();
await browser.close();
await sleep(3000);
const t1 = new Date();

const stamp = (d) => d.toISOString();
const raw = ps(`
$ev = Get-WinEvent -FilterHashtable @{LogName='Security'; Id=4625; StartTime=[datetime]'${stamp(t0)}'; EndTime=[datetime]'${stamp(new Date(t1.getTime() + 1000))}'} -ErrorAction SilentlyContinue
$rows = @($ev | ForEach-Object { $x=[xml]$_.ToXml(); $d=@{}; $x.Event.EventData.Data | ForEach-Object { $d[$_.Name]=$_.'#text' }; [pscustomobject]@{ time=$_.TimeCreated.ToString('HH:mm:ss.fff'); pid=[Convert]::ToInt32($d.ProcessId,16); proc=$d.ProcessName; user=$d.TargetUserName } })
ConvertTo-Json -Compress -InputObject $rows
`);
const events = raw ? JSON.parse(raw) : [];
const ours = events.filter((e) => pids.has(e.pid));
const localTime = (d) => d.toTimeString().slice(0, 8);
console.log(JSON.stringify({
  mode, hold, extra, seed, template, profile: dir,
  window: `${localTime(t0)}..${localTime(t1)}`,
  ourPids: [...pids],
  events4625InWindow: events.length,
  fromChromeInWindow: events.filter((e) => /chrome\.exe$/i.test(e.proc ?? "")).length,
  fromOurPids: ours.length,
  ours,
}, null, 1));
if (!opt("keep", false)) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* a locked file is not the probe's business */ } }
