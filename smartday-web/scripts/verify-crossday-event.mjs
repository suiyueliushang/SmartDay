// 验证跨天事件在时间轴上的渲染（周视图 / 日视图）
// 事件：2026-12-06 17:25 → 2026-12-07 09:00
// 预期：12-06 段 17:25~24:00（高度约 303px，底边贴住列底）
//       12-07 段 00:00~09:00（top=0，高度约 414px）
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const HOUR_H = 46;
const DAY_H = 24 * HOUR_H; // 1104

function resolveChromium() {
  const base = path.join(process.env.LOCALAPPDATA || "", "ms-playwright");
  if (!fs.existsSync(base)) return undefined;
  for (const d of fs.readdirSync(base)) {
    if (d.startsWith("chromium-")) {
      const exe = path.join(base, d, "chrome-win64", "chrome.exe");
      if (fs.existsSync(exe)) return exe;
    }
  }
  return undefined;
}

const BASE = process.env.SMARTDAY_BASE || "http://127.0.0.1:4182";
const results = [];
const ok = (name, pass, extra = "") => {
  results.push({ name, pass });
  console.log(`  ${pass ? "✅" : "❌"} ${name}${extra ? "  —— " + extra : ""}`);
};
const near = (a, b, tol = 3) => Math.abs(a - b) <= tol;

const browser = await chromium.launch({
  executablePath: resolveChromium(),
  args: ["--no-sandbox", "--disable-gpu"],
});

const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
page.on("console", (m) => { if (m.type() === "error") errors.push("[console] " + m.text().slice(0, 160)); });

await page.goto(BASE + "/#/calendar/week/date:2026-12-06", { waitUntil: "networkidle" });
await page.waitForTimeout(1500);

// ---------- 1. 造数据 ----------
console.log("\n=== 1. 创建跨天事件 2026-12-06 17:25 → 2026-12-07 09:00 ===");
const info = await page.evaluate(async () => {
  const st = window.__smartdayStore.getState();
  const cat = st.categories.find((c) => c.visible) ?? st.categories[0];
  await st.createEvent({
    title: "值班",
    start: "2026-12-06T17:25",
    end: "2026-12-07T09:00",
    categoryId: cat.id,
  });
  await new Promise((r) => setTimeout(r, 400));
  const evs = window.__smartdayStore.getState().events.filter((e) => e.title === "值班");
  return {
    count: evs.length,
    start: evs[0]?.start,
    end: evs[0]?.end,
    weekStart: window.__smartdayStore.getState().settings.calendar.weekStart,
  };
});
ok("事件已写入 store", info.count === 1 && info.start === "2026-12-06T17:25" && info.end === "2026-12-07T09:00",
  `start=${info.start} end=${info.end} weekStart=${info.weekStart}`);

// ---------- 通用测量 ----------
async function measure(route) {
  await page.goto(BASE + route, { waitUntil: "networkidle" });
  await page.waitForTimeout(1400);
  return page.evaluate(() => {
    const cols = Array.from(document.querySelectorAll(".week-body .day-col"));
    const heads = Array.from(document.querySelectorAll(".day-col-head"));
    const blocks = [];
    cols.forEach((col, i) => {
      const colRect = col.getBoundingClientRect();
      const headEl = heads[i];
      const headText = headEl ? headEl.innerText.replace(/\s+/g, " ").trim() : "";
      Array.from(col.querySelectorAll(".week-event")).forEach((ev) => {
        const r = ev.getBoundingClientRect();
        blocks.push({
          colIndex: i,
          headText,
          cls: ev.className,
          top: Math.round(r.top - colRect.top),
          height: Math.round(r.height),
          bottom: Math.round(r.bottom - colRect.top),
          colHeight: Math.round(colRect.height),
          text: (ev.innerText || "").replace(/\s+/g, " ").trim(),
        });
      });
    });
    return { blocks, colCount: cols.length };
  });
}

// ---------- 2. 12-06 所在周 ----------
console.log("\n=== 2. 周视图（12-06 所在那一周）===");
{
  const r = await measure("/#/calendar/week/date:2026-12-06");
  const b = r.blocks.find((x) => /(^|\D)6(\D|$)/.test(x.headText) && x.text.length > 0);
  ok("12-06 列出现「值班」事件块", !!b, b ? `列头「${b.headText}」cls=${b.cls}` : `未找到，共 ${r.blocks.length} 块`);
  if (b) {
    const expectTop = (17 * 60 + 25) / 60 * 46;   // 801
    ok("12-06 段起点 = 17:25", near(b.top, expectTop), `top=${b.top} 期望≈${Math.round(expectTop)}`);
    const expectH = (DAY_H - expectTop);           // 303
    ok("12-06 段一直画到当天 24:00", near(b.height, expectH) && near(b.bottom, b.colHeight),
      `height=${b.height} 期望≈${Math.round(expectH)}，底边=${b.bottom}/列高=${b.colHeight}`);
    ok("12-06 段标记为「延续到次日」", /cont-end/.test(b.cls), `cls=${b.cls}`);
    ok("12-06 段不重复显示 00:00", !b.text.startsWith("00:00"), `文本="${b.text}"`);
  }
}

// ---------- 3. 12-07 所在周 ----------
console.log("\n=== 3. 周视图（12-07 所在那一周）===");
{
  const r = await measure("/#/calendar/week/date:2026-12-07");
  const b = r.blocks.find((x) => /(^|\D)7(\D|$)/.test(x.headText) && /↳|值班/.test(x.text));
  ok("12-07 列出现事件块的「延续段」", !!b, b ? `列头「${b.headText}」cls=${b.cls} 文本="${b.text}"` : `未找到，共 ${r.blocks.length} 块`);
  if (b) {
    ok("12-07 段从 00:00 开始", near(b.top, 0), `top=${b.top}`);
    const expectH = 9 * 46; // 414
    ok("12-07 段高度 = 9 小时", near(b.height, expectH), `height=${b.height} 期望≈${expectH}`);
    ok("12-07 段标记为「承接前一天」", /cont-start/.test(b.cls), `cls=${b.cls}`);
  }
}

// ---------- 4. 日视图 ----------
console.log("\n=== 4. 日视图 ===");
for (const [date, expTop, expH, label] of [
  ["2026-12-06", Math.round((17 * 60 + 25) / 60 * 46), Math.round(DAY_H - (17 * 60 + 25) / 60 * 46), "12-06"],
  ["2026-12-07", 0, 414, "12-07"],
]) {
  const r = await measure("/#/calendar/day/date:" + date);
  const b = r.blocks.find((x) => /值班/.test(x.text) || /↳/.test(x.text));
  ok(`日视图 ${label} 有事件块`, !!b, b ? `top=${b.top} height=${b.height}` : `未找到（共 ${r.blocks.length} 块）`);
  if (b) {
    ok(`日视图 ${label} 起点/高度正确`, near(b.top, expTop) && near(b.height, expH), `top=${b.top}(≈${expTop}) height=${b.height}(≈${expH})`);
  }
}

// ---------- 5. 普通同日事件不受影响（回归） ----------
console.log("\n=== 5. 回归：同日事件仍按真实时长绘制 ===");
{
  await page.evaluate(async () => {
    const st = window.__smartdayStore.getState();
    const cat = st.categories.find((c) => c.visible) ?? st.categories[0];
    await st.createEvent({ title: "同日会议", start: "2026-12-08T09:00", end: "2026-12-08T10:30", categoryId: cat.id });
    await new Promise((r) => setTimeout(r, 400));
  });
  const r = await measure("/#/calendar/day/date:2026-12-08");
  const b = r.blocks.find((x) => x.text.includes("同日会议"));
  ok("同日 09:00–10:30 事件高度 = 1.5h", !!b && near(b.top, 9 * 46) && near(b.height, 69),
    b ? `top=${b.top}(≈414) height=${b.height}(≈69)` : "未找到");
}

// ---------- 6. 无 JS 错误 ----------
console.log("\n=== 6. 运行期错误 ===");
ok("无 JS 错误", errors.length === 0, errors.slice(0, 3).join(" | "));

// ---------- 截图 ----------
await page.goto(BASE + "/#/calendar/week/date:2026-12-06", { waitUntil: "networkidle" });
await page.waitForTimeout(1400);
const shotDir = path.resolve(".smoke");
fs.mkdirSync(shotDir, { recursive: true });
await page.screenshot({ path: path.join(shotDir, "crossday-week.png"), fullPage: false });
await page.goto(BASE + "/#/calendar/day/date:2026-12-07", { waitUntil: "networkidle" });
await page.waitForTimeout(1400);
await page.screenshot({ path: path.join(shotDir, "crossday-day2.png"), fullPage: false });
console.log("\n截图已保存到 .smoke/crossday-*.png");

await browser.close();

const failed = results.filter((r) => !r.pass);
console.log(`\n=== RESULT: ${failed.length === 0 ? "PASS" : "FAIL"} (${results.length - failed.length}/${results.length}) ===`);
process.exit(failed.length === 0 ? 0 : 1);
