/**
 * 需求：日历分类管理三项增强 —— 三端共用（逻辑在 web store 层）
 *  1) 已有分类的颜色可以修改（管理弹窗里色块变成取色器）
 *  2) 「添加」按钮文字水平居中（.btn 加 justify-content:center）
 *  3) 删除分类后，原有日历安排统一归到默认分类
 *
 * 用法：先 npm run preview（:4173），再 node scripts/verify-category-color.mjs
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.SMARTDAY_BASE || "http://127.0.0.1:4173";
const results = [];
const ok = (name, pass, extra = "") => {
  results.push({ name, pass, extra });
  console.log(`  ${pass ? "✅" : "❌"} ${name}${extra ? "  —— " + extra : ""}`);
};

// 兼容沙箱：若默认下载目录里的版本与 playwright 期望版本不一致，则直接指定已存在的 chromium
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

const browser = await chromium.launch({
  executablePath: resolveChromium(),
  args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
});
const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));

await page.goto(BASE + "/#/calendar/month", { waitUntil: "networkidle" });
await page.waitForTimeout(1800);

// ---------- 0) 清理：反复读取最新 state 直到只剩 1 个（store 会保留最后一个分类）----------
await page.evaluate(async () => {
  for (let i = 0; i < 20; i++) {
    const s = window.__smartdayStore.getState();
    if (s.categories.length <= 1) break;
    await s.deleteCategory(s.categories[0].id).catch(() => {});
    await new Promise((r) => setTimeout(r, 120));
  }
});
await page.waitForTimeout(300);

const seeded = await page.evaluate(async () => {
  const st = () => window.__smartdayStore.getState();
  // 现有 1 个残留分类 → 改名改名复用为「甲」（保证「甲」是默认）
  const seed = st().categories[0];
  await st().updateCategory(seed.id, { name: "甲", color: "#ff0000", isDefault: true });
  await st().createCategory({ name: "乙", color: "#00ff00" });
  await new Promise((r) => setTimeout(r, 300));
  const cats = st().categories;
  const catA = cats.find((c) => c.name === "甲");
  const catB = cats.find((c) => c.name === "乙");
  for (let i = 0; i < 3; i++) {
    await st().createEvent({ title: "甲的事件" + i, start: "2026-10-09T09:00", end: "2026-10-09T10:00", categoryId: catA.id });
  }
  for (let i = 0; i < 2; i++) {
    await st().createEvent({ title: "乙的事件" + i, start: "2026-10-09T11:00", end: "2026-10-09T12:00", categoryId: catB.id });
  }
  await new Promise((r) => setTimeout(r, 400));
  return {
    catA: catA.id, catB: catB.id,
    cats: st().categories.map((c) => ({ id: c.id, name: c.name, color: c.color, isDefault: c.isDefault })),
    evCount: st().events.length,
  };
});
console.log("  种子状态：分类=" + JSON.stringify(seeded.cats.map((c) => c.name + (c.isDefault ? "(默认)" : ""))) + " 事件=" + seeded.evCount);
console.log("\n=== 1. 颜色可修改 ===");
{
  // 直接走 store：改颜色应写回
  const r = await page.evaluate(async (id) => {
    const st = window.__smartdayStore.getState();
    await st.updateCategory(id, { color: "#123456" });
    await new Promise((r) => setTimeout(r, 250));
    const c = window.__smartdayStore.getState().categories.find((x) => x.id === id);
    return c?.color;
  }, seeded.catB);
  ok("updateCategory 能改已有分类颜色", r === "#123456", `color=${r}`);
}

console.log("\n=== 2. 删除后事件归默认（删【非默认】分类）===");
{
  const r = await page.evaluate(async (ids) => {
    const st = () => window.__smartdayStore.getState();
    const before = st().events.filter((e) => e.categoryId === ids.catB).length;
    await st().deleteCategory(ids.catB);
    await new Promise((x) => setTimeout(x, 400));
    const s = st();
    const stillB = s.events.filter((e) => e.categoryId === ids.catB).length;
    const toDefault = s.events.filter((e) => e.categoryId === ids.catA).length;
    return { before, stillB, toDefault, catStillExists: s.categories.some((c) => c.id === ids.catB), total: s.events.length };
  }, seeded);
  ok("删除分类本身已移除", r.catStillExists === false);
  ok("原属该类的事件不再指向已删分类", r.stillB === 0, `残留=${r.stillB}`);
  ok("原属该类的事件已全部归到默认分类", r.toDefault === 5, `默认分类现有 ${r.toDefault} 条（原 3 条甲 + 迁入 ${r.before} 条乙）`);
  ok("事件总数不变（无丢失）", r.total === 5, `共 ${r.total} 条`);
}

console.log("\n=== 3. 删除后事件归默认（删【默认】分类 → 默认自动接替）===");
{
  const r = await page.evaluate(async (ids) => {
    const st = window.__smartdayStore.getState();
    await st.deleteCategory(ids.catA); // 删掉当前默认
    await new Promise((x) => setTimeout(x, 400));
    const s = window.__smartdayStore.getState();
    const defs = s.categories.filter((c) => c.isDefault);
    const orphan = s.events.filter((e) => !s.categories.some((c) => c.id === e.categoryId));
    return { defCount: defs.length, defName: defs[0]?.name, orphanCount: orphan.length, total: s.events.length };
  }, seeded);
  ok("删除默认分类后仍有唯一默认分类", r.defCount === 1, `默认=${r.defName}`);
  ok("没有事件指向已删分类（无孤儿事件）", r.orphanCount === 0, `孤儿=${r.orphanCount}`);
  ok("事件总数仍为 5（无丢失）", r.total === 5, `共 ${r.total} 条`);
}

console.log("\n=== 4. 边界：只剩 1 个分类时不允许删除 ===");
{
  const r = await page.evaluate(async () => {
    const st = window.__smartdayStore.getState();
    let cats = window.__smartdayStore.getState().categories;
    // 删到只剩 1 个
    while (cats.length > 1) {
      await st.deleteCategory(cats[0].id);
      await new Promise((x) => setTimeout(x, 250));
      cats = window.__smartdayStore.getState().categories;
    }
    const left = cats.length;
    await st.deleteCategory(cats[0].id);
    await new Promise((x) => setTimeout(x, 250));
    return { left, after: window.__smartdayStore.getState().categories.length };
  });
  ok("剩 1 个分类时删除被拒绝", r.after === 1, `前=${r.left} 后=${r.after}`);
}

console.log("\n=== 5. 分类管理弹窗（CalendarPage「日历分类」）===");
{
  // 注意：路由格式是 #/calendar/month（用 / 分隔），不是 ?view=
  const p2 = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  const err2 = [];
  p2.on("pageerror", (e) => err2.push(String(e).slice(0, 180)));
  await p2.goto(BASE + "/#/calendar/month", { waitUntil: "networkidle" });
  await p2.waitForTimeout(2200);

  const opened = await p2.evaluate(() => {
    const gear = document.querySelector('button[title="管理分类"]');
    if (gear) { gear.click(); return true; }
    return false;
  });
  await p2.waitForTimeout(600);

  const modal = await p2.evaluate(() => {
    const titleEl = Array.from(document.querySelectorAll("*")).find((el) => el.textContent === "日历分类" && el.children.length === 0);
    const dots = document.querySelectorAll('input[type="color"].color-dot-input').length;
    const addBtn = Array.from(document.querySelectorAll("button.btn")).find((b) => b.textContent.trim() === "添加");
    const cs = addBtn ? getComputedStyle(addBtn) : null;
    return {
      hasTitle: !!titleEl,
      dots,
      dotValues: Array.from(document.querySelectorAll('input[type="color"].color-dot-input')).map((i) => i.value),
      add: cs ? { jc: cs.justifyContent, ai: cs.alignItems, text: addBtn.textContent.trim() } : null,
    };
  });
  ok("打开「日历分类」管理弹窗", opened && modal.hasTitle, `click=${opened} title=${modal.hasTitle}`);
  ok("已有分类的色块是可点击取色器（可改色）", modal.dots >= 2, `取色器=${modal.dots} 颜色=${JSON.stringify(modal.dotValues)}`);
  ok("「添加」按钮文字水平垂直居中", !!modal.add && modal.add.jc === "center" && modal.add.ai === "center", modal.add ? JSON.stringify(modal.add) : "未找到");

  // 实际点击色块改色 → 断言 store 中颜色已变
  const changed = await p2.evaluate(async () => {
    const inp = document.querySelector('input[type="color"].color-dot-input');
    if (!inp) return null;
    const catId = inp.closest("div")?.querySelector("span") ? null : null;
    const before = inp.value;
    // React 受控组件：用原生 setter 触发 change
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    setter.call(inp, "#abcdef");
    inp.dispatchEvent(new Event("change", { bubbles: true }));
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 350));
    const has = window.__smartdayStore.getState().categories.some((c) => c.color === "#abcdef");
    return { before, has };
  });
  ok("点击取色器可真正改到分类颜色", changed && changed.has, changed ? `由 ${changed.before} → #abcdef：${changed.has}` : "无取色器");

  err2.forEach((e) => errors.push(e));
  ok("弹窗所在页面无 JS 错误", err2.length === 0, err2.slice(0, 2).join(" | "));
  await p2.close();
}

console.log("\n=== 6. 页面无 JS 错误 ===");
ok("零控制台错误", errors.length === 0, errors.slice(0, 2).join(" | "));

await browser.close();

const failed = results.filter((r) => !r.pass);
console.log(`\n===== ${results.length - failed.length}/${results.length} 项通过 =====`);
console.log(failed.length ? "RESULT: FAIL" : "RESULT: PASS");
process.exit(failed.length ? 1 : 0);
