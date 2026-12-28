// ==UserScript==
// @name         MC百科 批量新增资料（通用）
// @namespace    local.mcmod.batchadd
// @version      2.65
// @description  /item/add/* 批量新增；/item/list/* 读取列表；/item/edit/* 批量编辑资料；/class/edit/* 模组介绍再编辑；/class/add/* 模组新增
// @match        https://www.mcmod.cn/item/add/*
// @match        https://www1.mcmod.cn/item/add/*
// @match        https://www.mcmod.cn/item/list/*
// @match        https://www.mcmod.cn/item/edit/*
// @match        https://www.mcmod.cn/class/add/*
// @match        https://www.mcmod.cn/class/edit/*
// @match        https://www.mcmod.cn/verify*
// @match        https://www1.mcmod.cn/item/list/*
// @match        https://www1.mcmod.cn/item/edit/*
// @match        https://www1.mcmod.cn/class/add/*
// @match        https://www1.mcmod.cn/class/edit/*
// @match        https://www1.mcmod.cn/verify*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // 面板显示用的版本号：只在这里改，三处面板共用
  const MB_VERSION = '2.65';

  // 批量编辑队列：键与读写函数必须放在最前，
  // 因为列表页分支在 IIFE 开头就会执行（放在后面会命中 const 的暂时性死区）
  /** 把面板提升到浏览器顶层：页面若有自己的遮罩层，普通 z-index 压不过，popover 可以。
   *  不支持的浏览器静默退回普通 fixed 定位。 */
  function raiseToTopLayer(panel) {
    try {
      if (typeof panel.showPopover === 'function') {
        panel.setAttribute('popover', 'manual');
        panel.showPopover();
        return true;
      }
    } catch (e) { /* 忽略 */ }
    return false;
  }

  /** 清掉 DOM 里版本不同的旧面板：扩展与篡改猴运行在不同隔离环境，
   *  window 标记互相看不见，但 DOM 共用，所以按面板上的版本号判断。 */
  function removeStalePanels() {
    ['mb-panel', 'mb-list-panel', 'mb-edit-panel', 'mb-class-edit-panel', 'mb-class-add-panel', 'mb-verify-panel', 'mb-addq-panel'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      const txt = el.innerText || '';
      if (txt.indexOf('v' + MB_VERSION) < 0) {
        el.remove();
        console.log('[批量工具] 移除旧版本面板 #' + id + '（当前 v' + MB_VERSION + '）');
      }
    });
  }

  /** 让面板可收起/展开：默认收起，点标题栏切换，状态记在 localStorage。
   *  bodySel 为空时，把标题栏之外的所有兄弟节点包进一个 body 容器。 */
  function makeCollapsible(panel, headSel, bodySel, key) {
    const head = panel.querySelector(headSel);
    if (!head) return;
    let body = bodySel ? panel.querySelector(bodySel) : null;
    if (!body) {
      body = document.createElement('div');
      body.className = 'mb-body-wrap';
      [...panel.children].forEach((el) => { if (el !== head) body.appendChild(el); });
      panel.appendChild(body);
    }
    const STORE = 'mb-collapsed-' + key;
    let ind = head.querySelector('.mb-fold');
    if (!ind) {
      ind = document.createElement('span');
      ind.className = 'mb-fold';
      ind.style.cssText = 'margin-left:8px;font-weight:400;opacity:.9;font-size:12px';
      head.appendChild(ind);
    }
    function apply(collapsed) {
      body.style.display = collapsed ? 'none' : '';
      panel.dataset.collapsed = collapsed ? '1' : '0';
      ind.textContent = collapsed ? '▼ 展开' : '▲ 收起';
      head.style.cursor = 'pointer';
      head.title = collapsed ? '点击展开面板' : '点击收起面板';
    }
    apply(localStorage.getItem(STORE) !== '0');   // 默认收起
    head.addEventListener('click', (ev) => {
      if (ev.target.closest('input,button,a,select,label')) return;   // 不抢头部里的控件
      const next = panel.dataset.collapsed !== '1';
      apply(next);
      localStorage.setItem(STORE, next ? '1' : '0');
    });
  }

  /** 载入前先验一遍：不是 JSON 文件就直接给出人话提示，别抛 SyntaxError。 */
  function checkJsonFileText(text, fileName) {
    const head = (text || '').trimStart().slice(0, 1);
    if (head !== '[' && head !== '{') {
      const isMd = /\.(md|markdown|txt)$/i.test(fileName || '') || head === '#';
      return {
        ok: false,
        msg: (isMd
          ? '这不是 JSON：选到说明文档（' + fileName + '）了。请选以 .json 结尾的导入文件。'
          : '这不是 JSON：文件开头是「' + (head || '空') + '」，应为 [ 或 {。'),
      };
    }
    return { ok: true };
  }

  const PLAN_KEY = 'mb-edit-plan';
  function loadEditPlan() {
    try { return JSON.parse(sessionStorage.getItem(PLAN_KEY) || 'null'); } catch (e) { return null; }
  }
  function saveEditPlan(p) { sessionStorage.setItem(PLAN_KEY, JSON.stringify(p)); }

  /** 队列里一条任务对应的落地页：编辑资料走 /item/edit/<id>/，新增资料走 /item/add/<classId>-<verifyId>/ */
  function urlOfTask(item, classId) {
    if (item && item.targetUrl) return item.targetUrl;
    if (item && item.kind === '新增' && item.verifyId) {
      return '/item/add/' + (classId || '31864') + '-' + item.verifyId + '/';
    }
    return '/item/edit/' + (item && item.id) + '/';
  }
  function clearEditPlan() { sessionStorage.removeItem(PLAN_KEY); }

  // 同页可能同时存在「篡改猴旧版」和「扩展新版」：只有版本相同才复用，
  // 否则清掉旧面板由本脚本接管（避免旧版一直显示 v2.6）
  if (window.__mbBatchLoaded) {
    const panels = ['mb-panel', 'mb-list-panel', 'mb-edit-panel', 'mb-class-edit-panel', 'mb-class-add-panel', 'mb-verify-panel', 'mb-addq-panel']
      .map((id) => document.getElementById(id)).filter(Boolean);
    const sameVer = panels.some((el) => (el.innerText || '').indexOf('v' + MB_VERSION) >= 0);
    if (sameVer) {
      const p = document.getElementById('mb-panel');
      if (p) p.style.display = p.style.display === 'none' ? 'block' : 'none';
      return;
    }
    panels.forEach((el) => el.remove());
    console.log('[批量工具] 检测到旧版本面板，已由 v' + MB_VERSION + ' 接管');
  }
  window.__mbBatchLoaded = true;

  const classId = (location.pathname.match(/\/item\/add\/(\d+)/) || [])[1] || 'unknown';

  // 退回条目重交：URL 形如 /item/add/<classId>-<verifyId>/，若有待执行队列则走队列执行端
  const addQueueMatch = location.pathname.match(/\/item\/add\/\d+-(\d+)/);
  if (addQueueMatch) {
    const pending = loadEditPlan();
    if (pending && pending.items && pending.items[pending.index]) {
      initAddQueueRunner(addQueueMatch[1]);
      return;
    }
  }

  // ---------- 列表页模式（只读：读取分类/名称/资料 id/编辑链接） ----------
  const listMatch = location.pathname.match(/\/item\/list\/(\d+)-(\d+)\.html/);
  if (listMatch) {
    removeStalePanels();
    initListPanel(listMatch[1], listMatch[2]);
    return;
  }

  // ---------- 审核列表模式（/verify*）：读取已退回/审核中/已通过 ----------
  if (/^\/verify/.test(location.pathname)) {
    removeStalePanels();
    initVerifyPanel();
    return;
  }

  // ---------- 编辑页模式（批量编辑队列执行端） ----------
  const editMatch = location.pathname.match(/\/item\/edit\/(\d+)/);
  if (editMatch) {
    removeStalePanels();
    initEditPanel(editMatch[1]);
    return;
  }

  // ---------- 模组介绍编辑页（/class/edit/<classId>-<subId>/） ----------
  const classEditMatch = location.pathname.match(/\/class\/edit\/(\d+)/);
  if (classEditMatch) {
    removeStalePanels();
    if (initClassHarvestRunner('模组介绍')) return;
    if (initClassPlanRunner('模组介绍')) return;
    initClassEditPanel(classEditMatch[1]);
    return;
  }

  // ---------- 模组新增页（/class/add/） ----------
  const classAddIdMatch = location.pathname.match(/^\/class\/add\/(\d+)\/?$/);
  if (classAddIdMatch) {
    removeStalePanels();
    if (initClassHarvestRunner('模组')) return;
    if (initClassPlanRunner('模组')) return;
    initClassAddPanel();
    return;
  }
  if (/^\/class\/add\/?$/.test(location.pathname)) {
    removeStalePanels();
    initClassAddPanel();
    return;
  }

  const STATE_KEY = 'mcmod-batch-v2-' + classId;

  let items = [];
  let running = false;
  let state = loadState();

  function loadState() {
    try {
      const s = JSON.parse(localStorage.getItem(STATE_KEY));
      if (s && Array.isArray(s.done)) return s;
    } catch (e) {}
    return { index: 0, done: [] };
  }
  function saveState() { localStorage.setItem(STATE_KEY, JSON.stringify(state)); }

  // 注意：这三个必须写成 function 声明（会提升），
  // 列表页/编辑页分支在 IIFE 开头就执行，用 const 箭头函数会命中暂时性死区
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
  function q(sel) { return document.querySelector(sel); }
  function qm(k) { return document.querySelector('[data-multi-id="' + k + '"]'); }

  // 扩展字段解析：站上 data-multi-id 可能挂在**容器 div** 上（不是 input 本身），
  // 直接 setVal 容器 = 静默无效（2026-11-17 编辑实测：同页 maxstack/regname 能填，
  // damage(最大耐久)/oredict(矿物词典) 填不上 → 容器结构）。统一走 resolveInput。
  function innerInput(el) {
    if (!el) return null;
    if (el.matches && el.matches('input,textarea,select')) return el;
    const inside = el.querySelector && el.querySelector('input,textarea,select');
    return inside || null;
  }
  function findByPh(re) {
    const el = [...document.querySelectorAll('input,textarea')]
      .find((x) => re.test((x.getAttribute('placeholder') || '') + (x.name || '') + (x.id || '')));
    return el || null;
  }
  /** 按候选 data-multi-id → 内层 input → placeholder 三级解析 */
  function resolveExt(keys, phRe) {
    for (const k of keys) {
      const hit = innerInput(qm(k));
      if (hit) return hit;
    }
    return findByPh(phRe);
  }
  function qDurability() {
    // 2026-11-16 probe：最大耐久 = data-multi-id="damage"（在「扩展信息」页签）
    return resolveExt(['damage', 'maxdamage', 'maxDurability', 'duration', 'max_damage'], /最大耐久|耐久度|耐久/);
  }
  function qOredict() {
    return resolveExt(['oredict', 'ore_dictionary', 'oredicts'], /矿物词典|矿物辞|ore\s*dict/i);
  }

  function setVal(el, v) {
    if (!el || v === undefined || v === null || v === '') return false;
    const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
    if (d && d.set) d.set.call(el, String(v)); else el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  /** 有值就写，没值就清空。批量填表必须这样做，否则会带上一条的残留。 */
  function clearOrSet(el, v) {
    if (!el) return false;
    if (v === undefined || v === null || v === '') {
      const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
      if (d && d.set) d.set.call(el, ''); else el.value = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    return setVal(el, v);
  }

  /** 扩展字段所在页签可能是懒渲染：解析不到就点开含「扩展」的页签再试一次 */
  async function ensureExtendTab() {
    const cands = [...document.querySelectorAll('a,li,div,span,button')].filter((el) => {
      const t = (el.innerText || '').trim();
      if (!/扩展|更多信息|附加信息/.test(t) || t.length > 12) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    if (!cands.length) return false;
    cands.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
    cands[0].click();
    await sleep(450);
    return true;
  }

  function findConfirm() {
    const els = [...document.querySelectorAll('button,a,div,span,p')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && (el.innerText || '').trim() === '确定提交';
    });
    if (!els.length) return null;
    els.sort((a, b) => {
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return ra.width * ra.height - rb.width * rb.height;
    });
    return els[0];
  }

  function log(msg, color) {
    const box = q('#mb-log');
    if (box) {
      const div = document.createElement('div');
      div.textContent = msg;
      if (color) div.style.color = color;
      box.appendChild(div);
      box.scrollTop = box.scrollHeight;
    }
    console.log('[批量新增] ' + msg);
  }

  // ---- 资料类型：默认「物品/方块」，可在数据里用 type 覆盖 ----
  function ensureType(typeName) {
    const want = typeName || '物品/方块';
    const cur = document.querySelector(".common-item-mold-list li a[data-category-selected='true']");
    if (cur && (cur.innerText || '').includes(want)) return true;
    const a = [...document.querySelectorAll('.common-item-mold-list li a')].find((x) => (x.innerText || '').includes(want));
    if (!a) return false;
    a.click();
    return true;
  }

  // ---- 资料分类：已有同名就直接选，没有就自定义新建 ----
  function setCategory(cat) {
    if (!cat) return false;
    const sel = q('#item-type-select');
    if (!sel) return false;
    const has = [...sel.options].some((o) => o.value === cat);
    if (has) {
      setVal(sel, cat);
      try { if (window.jQuery && window.jQuery(sel).selectpicker) window.jQuery(sel).selectpicker('refresh'); } catch (e) {}
      return true;
    }
    setVal(sel, '');
    const custom = q('#item-type-custom');
    if (custom) setVal(custom, cat);
    return true;
  }

  /** 按字段分别设置「删除大图标 / 删除小图标」两个勾选（v2.41 起支持独立控制）。
   *  - 没给 icon32 → 勾「删除小图标」
   *  - 没给 icon128 → 勾「删除大图标」；但**若给了 icon32** 则不勾：
   *    站方上传小图标后会自动同步出大图标，勾了反而把同步出来的大图删掉（v2.37 的老坑）
   *  - 两个都没给 → 两个都勾
   *  @param {boolean} has32  是否提供了 icon32
   *  @param {boolean} has128 是否提供了 icon128
   */
  /** 按字段分别设置「删除大图标 / 删除小图标」两个勾选（v2.41 起支持独立控制，v2.60 起支持显式布尔）。**
   *
   * 优先级：
   *  1. 行里明确写了 deleteSmallIcon / deleteLargeIcon（布尔）→ 完全按它来；
   *  2. 抽象资料（用于综合的父资料、引用文本、通用文本）→ 两个都勾；
   *  3. 维度 / 自然生成 → 两个都勾（本身没有图标）；
   *  4. 实体没有 icon32 → **不勾**「删除小图标」（实体小图标应是头像，缺了先别删，等补图）；
   *  5. 其余按老启发式：没 icon32 勾「删除小图标」，没 icon128 且没 icon32 勾「删除大图标」。
   *
   * @param {object} it 行数据（含 icon32 / icon128 / type / category / regname / deleteSmallIcon / deleteLargeIcon）
   */
  function syncIconDeleteBoxes(it) {
    const has32 = !!it.icon32;
    const has128 = !!it.icon128;
    const ownLbl = (el) => {
      if (el.labels && el.labels.length) {
        return [...el.labels].map((l) => l.textContent || '').join(' ');
      }
      let n = el.nextSibling, out = '';
      for (let i = 0; n && i < 3; i += 1, n = n.nextSibling) {
        out += (n.textContent || '') + ' ';
      }
      return out;
    };
    const labelOf = (el) => {
      const lbl = ownLbl(el).replace(/\s/g, '');
      const attr = ((el.getAttribute('title') || '') + (el.name || '') + (el.id || '')).replace(/\s/g, '');
      return lbl + attr;
    };
    const isDel = (el) => /删除(大|小|大小)图标/.test(labelOf(el));
    const boxes = [...document.querySelectorAll('input[type=checkbox]')].filter(isDel);
    if (!boxes.length) return { found: 0, changed: 0 };

    // ---- 默认值判定 ----
    const type = String(it.type || '');
    const cat = String(it.category || '');
    const isAbstract = !String(it.regname || '').trim() && !has32 && !has128;
    const isReference = /引用文本|通用文本|抽象/.test(type + cat);
    const isDimension = /维度|自然生成/.test(type + cat);
    const isEntity = /实体|生物/.test(type);

    let wantSmall;
    let wantBig;
    if (typeof it.deleteSmallIcon === 'boolean') {
      wantSmall = it.deleteSmallIcon;
    } else if (isAbstract || isReference || isDimension) {
      wantSmall = true;
    } else if (isEntity && !has32) {
      wantSmall = false;             // 实体缺小图标：不删，等补头像
    } else {
      wantSmall = !has32;
    }

    if (typeof it.deleteLargeIcon === 'boolean') {
      wantBig = it.deleteLargeIcon;
    } else if (isAbstract || isReference || isDimension) {
      wantBig = true;
    } else if (isEntity && !has32) {
      wantBig = !has128;             // 没小图标时大图标仍按有无判定
    } else {
      wantBig = !has128 && !has32;   // 只给 icon32 时不勾：站方会自动同步大图标
    }

    let changed = 0;
    for (const box of boxes) {
      const text = labelOf(box);
      const isSmall = /删除小图标/.test(text) || (!/删除(大)图标/.test(text) && /小/.test(text));
      const isBig = /删除大图标/.test(text);
      let want;
      if (isSmall) want = wantSmall;
      else if (isBig) want = wantBig;
      else want = wantSmall && wantBig;   // 合并框：两个都要删才勾
      if (box.checked !== want) { box.click(); changed += 1; }
    }
    if (changed) {
      log('图标勾选已调整 ' + changed + ' 个（icon32=' + (has32 ? '有' : '无') +
          '，icon128=' + (has128 ? '有' : '无') +
          '，删除小=' + (wantSmall ? '勾' : '不勾') + '，删除大=' + (wantBig ? '勾' : '不勾') + '）');
    }
    return { found: boxes.length, changed };
  }
  async function fillOne(it) {
    ensureType(it.type);
    await sleep(1200);
    setCategory(it.category);
    await sleep(400);

    // 注意：必须是「有值才写、没值就清空」。只写有值的字段会保留上一条的残留，
    // 实测过一次「试听语音」的次要名称带出了上一条 BUFF 的英文名。
    setVal(qm('name'), it.name);
    clearOrSet(qm('ename'), it.ename);
    clearOrSet(qm('regname'), it.regname);
    clearOrSet(qm('maxstack'), it.maxstack);
    let durEl = qDurability(), odEl = qOredict();
    if (!durEl || !odEl) {
      const opened = await ensureExtendTab();
      if (opened) { durEl = qDurability(); odEl = qOredict(); }
    }
    const _durV = it.durability !== undefined ? it.durability : it.damage;
    if (!durEl && _durV) log('⚠ 最大耐久字段未找到（值 ' + _durV + ' 未写入）——点「诊断字段」发我结果', '#f87171');
    if (!odEl && it.oredict) log('⚠ 矿物词典字段未找到（值 ' + it.oredict + ' 未写入）', '#f87171');
    // 注意：qDurability() 的候选第一名就是 [data-multi-id="damage"]，与 qm('damage') 是
    // 同一个 input。以前这里再写一行 clearOrSet(qm('damage'), it.damage)：JSON 用 durability
    // 字段时 it.damage 为 undefined → 刚写入的耐久被这一行立即清空（2026-11-17 实测）。
    // 现在只写一次，且兼容只用 damage 字段的旧数据。
    clearOrSet(durEl, _durV);
    clearOrSet(odEl, it.oredict);
    setVal(qm('remark'), it.remark || ('批量录入 ' + classId));

    // 无图标的条目也要勾选「删除大小图标」——不能只在有图标时才处理
    syncIconDeleteBoxes(it);
    // v2.50（2026-11-16 审核附言）：没图标必须**显式清空** base64。
    // 「删除小/大图标」勾选只负责「以后谁传了都不显示」，它删不掉编辑面板里
    // 这次带进来的那张图；面板里残留上一张，提交就带着它一起走。所以一律走 clearOrSet。
    clearOrSet(q('#icon-32x-editor'), it.icon32);
    clearOrSet(q('#icon-32x'), it.icon32);
    await sleep(400);
    if (it.icon32 || it.icon128) {
      if (it.icon128) {
        clearOrSet(q('#icon-128x-editor'), it.icon128);
        clearOrSet(q('#icon-128x'), it.icon128);
        await sleep(400);
      } else {
        const sync = [...document.querySelectorAll('button')].find((b) => (b.innerText || '').includes('同步至大图标'));
        if (sync) sync.click();
        await sleep(600);
      }
    } else {
      // 两张都没有：大图标栏同样显式清空
      clearOrSet(q('#icon-128x-editor'), '');
      clearOrSet(q('#icon-128x'), '');
      await sleep(200);
    }

    // html 字段存在就写，空字符串表示「显式清空正文」
    if (it.html !== undefined) {
      const cm = q('.CodeMirror');
      if (cm && cm.CodeMirror) cm.CodeMirror.setValue(it.html);
      else {
        const frame = q('#ueditor_0');
        if (frame && frame.contentDocument && frame.contentDocument.body) frame.contentDocument.body.innerHTML = it.html;
        // UEditor 空内容时需要清掉残留的占位段落
        if (it.html === '') {
          try {
            const ue = frame && frame.contentWindow && frame.contentWindow.UE;
            const ed = ue && ue.getEditor && ue.getEditor('ueditor_0');
            if (ed && ed.setContent) ed.setContent('');
          } catch (e) { /* 忽略 */ }
        }
      }
    }
    await sleep(500);
    // 填表过程中「同步至大图标」等操作可能重绘并恢复勾选，这里兜底一次（无图标同样兜底）
    syncIconDeleteBoxes(it);
    await sleep(200);
  }

  async function submitOne() {
    const btn = q('#edit-submit-button');
    if (!btn) { log('找不到提交按钮', '#f87171'); return false; }
    btn.click();
    await sleep(2200);
    const ok = findConfirm();
    if (!ok) { log('没等到确认弹窗（可能被校验拦住）', '#f87171'); return false; }
    ok.click();
    await sleep(3600);
    const success = /成功提交/.test(document.body.innerText);
    const next = findConfirm();
    if (next) { next.click(); await sleep(1500); }
    return success;
  }

  async function runBatch() {
    if (running) return;
    running = true;
    updateStatus();
    const doneSet = new Set(state.done);
    for (let i = state.index; i < items.length; i++) {
      if (!running) { log('已暂停', '#fbbf24'); break; }
      const it = items[i];
      if (!it.force && doneSet.has(it.regname)) { log('跳过（本机已提交）' + (it.name || ''), '#5d6678'); state.index = i + 1; saveState(); continue; }
      state.index = i;
      saveState();
      log('▶ ' + (i + 1) + '/' + items.length + ' ' + (it.name || it.regname || ''));
      try {
        await fillOne(it);
        const ok = await submitOne();
        log((ok ? '✔ 已提交 ' : '✖ 未确认 ') + (it.name || ''), ok ? '#4ade80' : '#f87171');
        if (ok) { state.done.push(it.regname || it.name); state.index = i + 1; saveState(); }
        else { log('停止：避免在失败状态下继续', '#f87171'); break; }
      } catch (e) {
        log('异常：' + e.message, '#f87171');
        break;
      }
      await sleep(700);
    }
    running = false;
    updateStatus();
    log('—— 批次结束 ——');
  }

  function updateStatus() {
    const el = q('#mb-status');
    if (el) {
      el.textContent = 'class ' + classId + ' ｜ 共 ' + items.length + ' 条 ｜ 已提交 ' + state.done.length +
        ' ｜ 下一条 ' + (state.index + 1) + (running ? ' ｜ 运行中…' : '');
    }
  }

  function buildPanel() {
    // 站点 CSS 会覆盖我们的字体/颜色，所以关键属性一律带 !important
    const CSS = [
      '#mb-panel{position:fixed !important;left:50% !important;top:92px !important;transform:translateX(-50%) !important;',
      'z-index:2147483647 !important;width:480px !important;background:#ffffff !important;color:#111827 !important;',
      'border:2px solid #2563eb !important;border-radius:10px !important;padding:14px 16px !important;',
      'box-shadow:0 12px 36px rgba(0,0,0,.35) !important;font-family:"Microsoft YaHei",sans-serif !important;',
      'font-size:14px !important;line-height:1.6 !important;display:none;text-align:left !important;pointer-events:auto !important;}',
      '#mb-panel *{box-sizing:border-box !important;font-family:inherit !important}',
      '#mb-head{display:flex !important;align-items:center !important;margin-bottom:10px !important}',
      '#mb-title{font-size:16px !important;font-weight:700 !important;color:#111827 !important}',
      '#mb-ver{font-size:12px !important;color:#6b7280 !important;margin-left:6px !important}',
      '#mb-close{margin-left:auto !important;cursor:pointer !important;color:#6b7280 !important;font-size:18px !important}',
      '#mb-status{font-size:13.5px !important;color:#1d4ed8 !important;margin-bottom:10px !important}',
      '#mb-file{width:100% !important;margin-bottom:10px !important;color:#111827 !important;font-size:13px !important;',
      'background:#f3f4f6 !important;border:1px solid #d1d5db !important;border-radius:8px !important;padding:6px 8px !important}',
      '#mb-pick{width:100% !important;margin-bottom:10px !important;padding:6px 8px !important;border-radius:8px !important;',
      'border:1px solid #d1d5db !important;background:#ffffff !important;color:#111827 !important;font-size:13px !important}',
      '#mb-btns{display:flex !important;gap:8px !important;flex-wrap:wrap !important}',
      '#mb-btns button{height:34px !important;border:1px solid #1d4ed8 !important;border-radius:8px !important;cursor:pointer !important;',
      'font-size:13px !important;font-weight:600 !important;padding:0 12px !important}',
      '#mb-fill{background:#0ea5e9 !important;color:#fff !important;border-color:#0284c7 !important}',
      '#mb-run{background:#2563eb !important;color:#fff !important}',
      '#mb-stop{background:#6b7280 !important;color:#fff !important;border-color:#4b5563 !important}',
      '#mb-reset{background:#ffffff !important;color:#111827 !important;border-color:#9ca3af !important}',
      '#mb-log{margin-top:10px !important;height:200px !important;overflow:auto !important;background:#f9fafb !important;',
      'border:1px solid #e5e7eb !important;border-radius:8px !important;padding:10px !important;',
      'font-family:Consolas,monospace !important;font-size:12.5px !important;line-height:1.7 !important;color:#111827 !important;',
      'white-space:pre-wrap !important}',
    ].join('');
    if (!document.getElementById('mb-style')) {
      const st = document.createElement('style');
      st.id = 'mb-style';
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    if (document.getElementById('mb-panel')) return;

    const d = document.createElement('div');
    d.id = 'mb-panel';
    d.innerHTML =
      '<div id="mb-head">' +
      '<span id="mb-title">MC百科 批量新增</span><span id="mb-ver">v' + MB_VERSION + '</span>' +
      '<span id="mb-close">✕</span>' +
      '</div>' +
      '<div id="mb-status">未载入数据</div>' +
      '<input type="file" id="mb-file" accept=".json">' +
      '<select id="mb-pick"></select>' +
      '<div id="mb-btns">' +
      '<button id="mb-fill">只填充（不提交）</button>' +
      '<button id="mb-run">开始批量</button>' +
      '<button id="mb-stop">暂停</button>' +
      '<button id="mb-reset">重置</button>' +
      '<button id="mb-diag">诊断字段</button>' +
      '</div>' +
      '<div id="mb-log"></div>';
    document.body.appendChild(d);
    makeCollapsible(d, '#mb-head', null, 'add');

    q('#mb-close').onclick = () => { d.style.display = 'none'; };
    if (q('#mb-diag')) q('#mb-diag').onclick = () => {
      const desc = (e) => e ? (e.tagName + (e.id ? '#' + e.id : '') +
        ' name=' + (e.name || '-') + ' ph=' + (e.getAttribute('placeholder') || '-')) : '未找到';
      const lines = [];
      lines.push('location: ' + location.href);
      const mids = [...document.querySelectorAll('[data-multi-id]')]
        .map((e) => e.getAttribute('data-multi-id') + '→' + e.tagName +
          (e.querySelector('input,textarea,select') ? '(容器含input)' : ''));
      lines.push('data-multi-id 共 ' + mids.length + ': ' + mids.join(' | '));
      const inputs = [...document.querySelectorAll('input,textarea')]
        .filter((e) => (e.getAttribute('placeholder') || '').length > 0)
        .map((e) => e.getAttribute('placeholder') + '→' + e.tagName + (e.id ? '#' + e.id : '') + ' name=' + (e.name || '-'));
      lines.push('带 placeholder 的输入框 ' + inputs.length + ': ' + inputs.join(' | '));
      lines.push('最大耐久解析: ' + desc(qDurability()));
      lines.push('矿物词典解析: ' + desc(qOredict()));
      lines.forEach((s) => log(s));
      console.log('[批量新增][字段诊断]\n' + lines.join('\n'));
    };
    q('#mb-file').addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = () => {
        try {
          const chk3 = checkJsonFileText(fr.result, f.name);
          if (!chk3.ok) return log(chk3.msg, '#f87171');
          const arr = JSON.parse(fr.result);
          if (!Array.isArray(arr)) throw new Error('顶层必须是数组（编辑计划是对象格式，别拿到这里用）');
          items = arr;
          state.index = 0;
          saveState();
          const doneSet = new Set(state.done);
          const skip = items.filter(function (x) { return doneSet.has(x.regname) && !x.force; }).length;
          const pick = q('#mb-pick');
          if (pick) {
            pick.innerHTML = '';
            items.forEach((it, i) => {
              const op = document.createElement('option');
              op.value = String(i);
              op.textContent = (it.name || it.regname || ('#' + i)) +
                (it.icon128 ? '' : '（无大图标）');
              pick.appendChild(op);
            });
          }
          log('已载入 ' + items.length + ' 条' + (skip ? '（其中 ' + skip + ' 条本机已提交过，会自动跳过）' : ''));
          updateStatus();
        } catch (err) { log('载入失败：' + err.message, '#f87171'); }
      };
      fr.readAsText(f, 'utf-8');
    });
    q('#mb-fill').onclick = async () => {
      if (!items.length) return log('先选择数据文件', '#f87171');
      const pick = q('#mb-pick');
      const idx = pick ? Number(pick.value || 0) : 0;
      const it = items[idx];
      if (!it) return log('没选到条目', '#f87171');
      log('只填充：' + (it.name || it.regname) + '（不提交）', '#7fb4ff');
      try {
        await fillOne(it);
        log('已填充，请人工检查后点页面上的提交按钮。', '#4ade80');
      } catch (err) {
        log('填充失败：' + err.message, '#f87171');
      }
    };

    q('#mb-run').onclick = () => {
      if (!items.length) return log('先选择数据文件', '#f87171');
      if (!/\/item\/add\//.test(location.pathname)) return log('当前不是新增资料页', '#f87171');
      runBatch();
    };
    q('#mb-stop').onclick = () => { running = false; log('已请求暂停'); };
    q('#mb-reset').onclick = () => {
      if (!confirm('清空本机「已提交」记录？（站点上的资料不受影响）')) return;
      state = { index: 0, done: [] }; saveState(); updateStatus(); log('进度已重置');
    };
  }

  function injectToolbarButton() {
    if (document.getElementById('mb-open')) return true;
    const inNav = (el) => !!el.closest('nav,header,.navbar,.mcmod-header,.header');
    const vis = (el) => el.getBoundingClientRect().width > 0;
    const all = [...document.querySelectorAll('button,a,span,label,div,li,p')];

    const makeBtn = (style) => {
      const btn = document.createElement('button');
      btn.id = 'mb-open';
      btn.textContent = '批量新增';
      btn.className = 'btn btn-sm ' + (style || '');
      btn.type = 'button';
      btn.style.cursor = 'pointer';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const p = document.getElementById('mb-panel');
        p.style.display = (p.style.display === 'block') ? 'none' : 'block';
      });
      return btn;
    };

    // 1) 首选：编辑帮助里的「批量导入：《如何批量添加资料》」下面
    const importLink = all.find((el) => el.tagName === 'A' && (el.innerText || '').includes('如何批量添加资料'));
    if (importLink) {
      const block = importLink.closest('li') || importLink.closest('p') || importLink.parentElement;
      const btn = makeBtn('btn-secondary');
      btn.style.display = 'inline-block';
      btn.style.marginTop = '8px';
      block.parentElement.insertBefore(btn, block.nextSibling);
      console.log('[批量新增] 按钮已注入：批量导入下方');
      return true;
    }

    // 2) 退路：编辑器工具栏「读取 (Ctrl+O)」后面
    const readBtn = all.find((b) => /Ctrl\s*[\+＋]\s*O/i.test(b.innerText || '') && !inNav(b) && vis(b))
                 || all.find((b) => (b.innerText || '').trim() === '正文预览' && !inNav(b) && vis(b));
    if (readBtn) {
      const btn = makeBtn(readBtn.className && readBtn.className.indexOf('btn') > -1 ? readBtn.className : '');
      btn.style.marginLeft = '10px';
      const holder = readBtn.closest('label') || readBtn;
      holder.parentElement.insertBefore(btn, holder.nextSibling);
      console.log('[批量新增] 按钮已注入：工具栏读取按钮旁');
      return true;
    }

    return false;
  }
  buildPanel();

  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    if (injectToolbarButton() || tries > 60) clearInterval(timer);
  }, 500);

  if (state.done.length) log('本机已提交 ' + state.done.length + ' 条');
  updateStatus();

  // ================= 列表页：读取与导出（第一阶段，只读） =================

  function initListPanel(classId, typeId) {
    if (document.getElementById('mb-list-panel')) return;

    const style = document.createElement('style');
    style.id = 'mb-list-style';
    style.textContent = [
      '#mb-list-panel{position:fixed !important;right:18px !important;top:96px !important;',
      'z-index:2147483647 !important;width:430px !important;pointer-events:auto !important;',
      'background:#ffffff !important;color:#111827 !important;border:2px solid #2563eb !important;',
      'border-radius:10px !important;box-shadow:0 10px 30px rgba(0,0,0,.35) !important;',
      'font-size:13.5px !important;font-family:"Microsoft YaHei",sans-serif !important;overflow:hidden !important;}',
      '#mb-list-panel .mb-hd{display:flex !important;justify-content:space-between !important;align-items:center !important;',
      'padding:9px 12px !important;background:#2563eb !important;color:#ffffff !important;font-weight:700 !important;font-size:14px !important;}',
      '#mb-list-panel .mb-bd{padding:10px 12px !important;background:#ffffff !important;color:#111827 !important;max-height:60vh !important;overflow:auto !important;}',
      '#mb-list-panel button{margin:3px 6px 3px 0 !important;padding:6px 12px !important;border-radius:6px !important;',
      'border:1px solid #1d4ed8 !important;background:#2563eb !important;color:#ffffff !important;',
      'font-size:13px !important;font-weight:600 !important;cursor:pointer !important;}',
      '#mb-list-panel button:hover{background:#1d4ed8 !important;}',
      '#mb-list-panel pre{margin:8px 0 0 !important;padding:8px !important;background:#f3f4f6 !important;',
      'color:#111827 !important;border:1px solid #d1d5db !important;border-radius:6px !important;',
      'max-height:34vh !important;overflow:auto !important;font-size:12px !important;white-space:pre-wrap !important;}',
    ].join('');
    document.head.appendChild(style);

    const panel = document.createElement('div');
    panel.id = 'mb-list-panel';
    panel.innerHTML =
      '<div class="mb-hd"><span>MC百科 列表工具 · v' + MB_VERSION + '</span><span style="cursor:pointer" id="mb-list-x">✕</span></div>' +
      '<div class="mb-bd">' +
      '<div id="mb-list-info">未读取</div>' +
      '<div style="margin:8px 0">' +
      '<button id="mb-list-read">读取列表</button>' +
      '<button id="mb-list-copy">复制 JSON</button>' +
      '<button id="mb-list-dl">下载 JSON</button>' +
      '<button id="mb-list-quick">切换快速编辑</button>' +
      '<button id="mb-list-edit">批量编辑…</button>' +
      '<button id="mb-list-harvest">抓取全部原文</button>' +
      '<label style="display:inline-block;margin-left:6px;color:#111827 !important;font-size:13px !important;">' +
      '<input type="checkbox" id="mb-list-auto" style="vertical-align:-2px;margin-right:4px;">自动执行</label>' +
      '<input type="file" id="mb-list-plan" accept=".json" style="display:none">' +
      '</div><pre id="mb-list-out"></pre></div>';
    document.body.appendChild(panel);
    raiseToTopLayer(panel);
    makeCollapsible(panel, '.mb-hd', '.mb-bd', 'list');

    const info = (s) => { const el = document.getElementById('mb-list-info'); if (el) el.textContent = s; };
    const out = (s) => { const el = document.getElementById('mb-list-out'); if (el) el.textContent = s; };

    /** 从一个 document（主页或「查看更多」子页）里抽出条目。 */
    function parseListFrom(doc) {
      const rows = [];
      doc.querySelectorAll('table.item-list-table tbody tr, tbody tr').forEach((tr) => {
        const th = tr.querySelector('th.item-list-type-left');
        const cat = th ? (th.innerText || '').trim() : '';
        tr.querySelectorAll('td.item-list-type-right ul li span a[href*="/item/"]').forEach((a) => {
          const mm = (a.getAttribute('href') || '').match(/\/item\/(\d+)\.html/);
          if (!mm) return;
          const id = Number(mm[1]);
          const name = (a.innerText || '').trim();
          const en = a.getAttribute('data-en') || '';
          const hit = rows.find((r) => r.id === id);
          if (hit) {
            if (!hit.name && name) hit.name = name;
            if (!hit.en && en) hit.en = en;
            return;
          }
          rows.push({ category: cat, name, en, id, edit: '/item/edit/' + id + '/' });
        });
      });
      // 合并快速编辑暴露的「编辑」链接
      doc.querySelectorAll('a[href*="/item/edit/"]').forEach((a) => {
        const mm = (a.getAttribute('href') || '').match(/\/item\/edit\/(\d+)/);
        if (!mm) return;
        const id = Number(mm[1]);
        const hit = rows.find((r) => r.id === id);
        if (hit) hit.edit = a.getAttribute('href');
      });
      return rows;
    }

    /** 收集页面上所有「查看更多」子页链接。 */
    function collectMoreLinks(doc) {
      return [...doc.querySelectorAll('a.more[href*="/item/list/"], a[href*="/item/list/"][class*="more"]')]
        .map((a) => a.getAttribute('href') || '')
        .filter(Boolean)
        .map((h) => (h.startsWith('http') ? h : location.origin + h));
    }

    /** 读取列表：主页面 + 全部「查看更多」子页（递归两层），按资料 id 去重。 */
    async function parseListAll() {
      const main = parseListFrom(document);
      const seen = new Set(main.map((r) => r.id));
      let queue = collectMoreLinks(document);
      const visited = new Set();
      let fetched = 0;

      while (queue.length) {
        const url = queue.shift();
        if (visited.has(url) || visited.size > 40) continue;
        visited.add(url);
        try {
          const res = await fetch(url, { credentials: 'include' });
          const html = await res.text();
          const doc = new DOMParser().parseFromString(html, 'text/html');
          parseListFrom(doc).forEach((r) => {
            if (seen.has(r.id)) return;
            seen.add(r.id);
            main.push(r);
          });
          // 子页里可能还有下一层「查看更多」
          collectMoreLinks(doc).forEach((u) => { if (!visited.has(u)) queue.push(u); });
          fetched += 1;
          info('跟进「查看更多」子页 ' + fetched + ' 个，累计 ' + main.length + ' 条…');
        } catch (e) {
          console.warn('[批量工具] 子页抓取失败', url, e);
        }
      }
      return main;
    }

    let rows = [];
    document.getElementById('mb-list-read').addEventListener('click', async () => {
      info('正在读取列表（含「查看更多」子页）…');
      rows = await parseListAll();
      const byCat = {};
      rows.forEach((r) => { byCat[r.category] = (byCat[r.category] || 0) + 1; });
      const hasEdit = rows.filter((r) => r.edit).length;
      info('已读取 ' + rows.length + ' 条 / ' + Object.keys(byCat).length + ' 个分类' +
           (hasEdit ? '（含 ' + hasEdit + ' 条编辑链接）' : '（无编辑链接，先点「切换快速编辑」）'));
      out(JSON.stringify({ classId, typeId, total: rows.length, byCategory: byCat, rows }, null, 2).slice(0, 4000));
      console.log('[列表工具]', rows);
    });

    document.getElementById('mb-list-copy').addEventListener('click', () => {
      if (!rows.length) return info('先点「读取列表」');
      const txt = JSON.stringify({ classId, typeId, rows }, null, 2);
      navigator.clipboard.writeText(txt).then(() => info('已复制 JSON（' + rows.length + ' 条）'),
                                             () => info('复制失败，请用「下载 JSON」'));
    });

    document.getElementById('mb-list-dl').addEventListener('click', () => {
      if (!rows.length) return info('先点「读取列表」');
      const blob = new Blob([JSON.stringify({ classId, typeId, rows }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'mcmod-list-' + classId + '-' + typeId + '.json';
      a.click();
      info('已下载 JSON（' + rows.length + ' 条）');
    });

    document.getElementById('mb-list-quick').addEventListener('click', async () => {
      const btn = document.querySelector('.item-list-switch-quickedit');
      if (!btn) return info('没找到「快速编辑」开关');
      btn.click();
      await sleep(900);
      rows = await parseListAll();
      const n = rows.filter((r) => r.edit).length;
      info('已切换快速编辑，收集到 ' + n + ' 条编辑链接（共 ' + rows.length + ' 条）');
    });

    document.getElementById('mb-list-edit').addEventListener('click', () => {
      document.getElementById('mb-list-plan').click();
    });

    document.getElementById('mb-list-plan').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = async () => {
        try {
        const chk = checkJsonFileText(rd.result, f.name);
        if (!chk.ok) return info(chk.msg);
        let plan;
        try { plan = JSON.parse(rd.result); } catch (err) { return info('JSON 解析失败：' + err.message); }
        const items = plan.items || plan;
        if (!Array.isArray(items) || !items.length) return info('计划里没有 items');
        if (!rows.length) rows = await parseListAll();
        const queue = [];
        const missed = [];
        items.forEach((it) => {
          const hit = it.id ? rows.find((r) => r.id === Number(it.id))
                            : rows.find((r) => r.name === it.name);
          if (hit) queue.push(Object.assign({ id: hit.id, name: hit.name }, it));
          else missed.push(it.name || it.id);
        });
        if (!queue.length) return info('没有匹配到任何条目（检查 id/name）');
        const autoEl = document.getElementById('mb-list-auto');
        const autoRun = !!(autoEl && autoEl.checked);
        saveEditPlan({ items: queue, index: 0, done: [], missed, autoRun, paused: false });
        info('匹配 ' + queue.length + ' 条' + (missed.length ? '，未匹配 ' + missed.length + ' 条' : '') +
             (autoRun ? '；自动执行已开启' : '；手动模式（每页需点执行）') +
             '，即将跳到第一条编辑页…');
        setTimeout(() => { location.href = '/item/edit/' + queue[0].id + '/'; }, 800);
        } catch (err) {
          info('导入失败：' + err.message);
          console.error('[批量工具] 导入编辑计划失败', err);
        }
      };
      rd.readAsText(f, 'utf-8');
    });

    // 抓取全部原文：逐条 fetch 详情页，取 .item-content 里的渲染后正文
    document.getElementById('mb-list-harvest').addEventListener('click', async () => {
      if (!rows.length) rows = await parseListAll();
      if (!rows.length) return info('先点「读取列表」');
      const out = [];
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        info('抓取原文 ' + (i + 1) + '/' + rows.length + '：' + (r.name || r.id));
        try {
          const res = await fetch('/item/' + r.id + '.html', { credentials: 'include' });
          const txt = await res.text();
          const doc = new DOMParser().parseFromString(txt, 'text/html');
          const el = doc.querySelector('.item-content');
          out.push({
            id: r.id, name: r.name, category: r.category,
            html: el ? el.innerHTML.replace(/\s+style="[^"]*"/g, '').trim() : '',
          });
        } catch (e) {
          out.push({ id: r.id, name: r.name, error: String(e) });
        }
        out[out.length - 1]._n = i + 1;
        if (i % 8 === 7) info('抓取原文 ' + (i + 1) + '/' + rows.length + '…');
        await sleep(600);   // 控速
      }
      out.forEach((x) => delete x._n);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      downloadJson({ classId, typeId, total: out.length, items: out }, 'mcmod-全部原文-' + stamp + '.json');
      info('已抓取 ' + out.length + ' 条原文并下载 JSON');
    });

    document.getElementById('mb-list-x').addEventListener('click', () => panel.remove());
    console.log('[列表工具] 面板已注入', classId, typeId);
  }

  // ================= 批量编辑：执行端（编辑页） =================

  /** 编辑页与新增页的编辑器不同，这里按可能性依次尝试，返回命中的路径名。 */
  function setEditorHtml(html) {
    // 1) CodeMirror：页面可能有多个实例（编辑页实测 2 个 iframe + 多个编辑器），
    //    正文编辑器是高度最大的那个
    const cms = [...document.querySelectorAll('.CodeMirror')]
      .filter((el) => el.CodeMirror && typeof el.CodeMirror.setValue === 'function');
    if (cms.length) {
      cms.sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height);
      cms[0].CodeMirror.setValue(html);
      return 'CodeMirror(' + cms.length + ')';
    }
    // 2) UEditor 富文本 iframe
    const iframe = document.querySelector('#ueditor_0');
    if (iframe && iframe.contentDocument && iframe.contentDocument.body) {
      iframe.contentDocument.body.innerHTML = html;
      return 'ueditor-iframe';
    }
    // 3) UEditor「源代码」模式的 textarea
    const ta = document.querySelector('textarea.edui-sourcearea, .edui-sourcearea textarea, #edui1_source textarea, textarea[id*="source"]');
    if (ta) {
      const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ta), 'value');
      if (d && d.set) d.set.call(ta, html); else ta.value = html;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new Event('change', { bubbles: true }));
      return 'textarea-source';
    }
    return null;
  }

  /** 读取当前正文（覆盖前的存档用），返回 {html, path}。 */
  function getEditorHtml() {
    const cms = [...document.querySelectorAll('.CodeMirror')]
      .filter((el) => el.CodeMirror && typeof el.CodeMirror.getValue === 'function');
    if (cms.length) {
      cms.sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height);
      return { html: cms[0].CodeMirror.getValue() || '', path: 'CodeMirror' };
    }
    const iframe = document.querySelector('#ueditor_0');
    if (iframe && iframe.contentDocument && iframe.contentDocument.body) {
      return { html: iframe.contentDocument.body.innerHTML || '', path: 'ueditor-iframe' };
    }
    const ta = document.querySelector('textarea.edui-sourcearea, .edui-sourcearea textarea, textarea[id*="source"]');
    if (ta) return { html: ta.value || '', path: 'textarea-source' };
    return { html: '', path: null };
  }

  /** 等正文编辑器就绪并读出当前源码（用于「导出编辑源码」）。 */
  async function readEditorSourceNow(maxMs) {
    const limit = maxMs || 15000;
    const t0 = Date.now();
    let ed = getEditorHtml();
    while (Date.now() - t0 < limit) {
      if (ed.path === 'CodeMirror' && ed.html) return ed;
      if (Date.now() - t0 > 700 || !ed.path) {
        // 扩展隔离世界读不到 CodeMirror 的 JS 属性，改由页面主世界读源码
        const got = await pageCall('read-content', {});
        if (got && got.html) return got;
      }
      if (ed.path && ed.html) return ed;
      await sleep(350);
      ed = getEditorHtml();
    }
    return ed;
  }

  /** 源码抓取队列结束：下载 JSON 并回到来源页。 */
  function finishSourceHarvest(plan) {
    const items = plan.harvest || [];
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    suppressLeaveTip();
    const hasRows = Array.isArray(plan.rows);
    const payload = { classId: plan.classId, typeId: plan.typeId || '1', total: items.length, items };
    if (hasRows) payload.rows = plan.rows;
    downloadJson(payload, (hasRows ? 'mcmod-审核列表含源码-' : 'mcmod-编辑源码-') + stamp + '.json');
    clearEditPlan();
    const back = plan.returnUrl || (plan.classId && plan.classId !== 'unknown'
      ? '/item/list/' + plan.classId + '-' + (plan.typeId || '1') + '.html' : '/');
    setTimeout(() => { location.href = back; }, 1000);
    return items.length;
  }

  /** 关掉编辑页的「是否离开网站？」提示（页面全局 isShowLeaveTips）。 */
  async function suppressLeaveTip() {
    try { window.isShowLeaveTips = false; } catch (e) { /* 忽略 */ }
    try { await pageCall('no-leave-tip', {}); } catch (e) { /* 忽略 */ }
  }

  /** 往模组页正文编辑器写内容（兼容扩展隔离世界与篡改猴主世界）。 */
  async function setSourceContent(html) {
    const cb = document.querySelector('#settings-mcmodder-option-html');
    if (cb && !cb.checked) {
      const lab = document.querySelector('label[for="settings-mcmodder-option-html"]');
      if (lab) { lab.click(); await sleep(400); }
    }
    const val = html == null ? '' : String(html);
    const cmNow = document.querySelector('#mcmodder-htmleditor .CodeMirror');
    if (cmNow && cmNow.CodeMirror) {
      cmNow.CodeMirror.setValue(val);
      try { if (window.editor && typeof window.editor.setContent === 'function') window.editor.setContent(val); } catch (e) { /* 忽略 */ }
      return 'CodeMirror(源代码编辑器)';
    }
    const got = await pageCall('content', { val });
    if (got) return got + (/(^|,)cm(,|$)/.test(got) ? '(源代码编辑器)' : '');
    try { if (window.editor && typeof window.editor.setContent === 'function') window.editor.setContent(val); } catch (e) { /* 忽略 */ }
    const p = setEditorHtml(val);
    return p || 'UEditor';
  }

  /** 只比较正文文本与图片地址：用来判断本页是否已经是目标内容（再导入时自动跳过）。 */
  function sourceKey(html) {
    const s = String(html || '');
    const text = s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, '');
    const imgs = (s.match(/<img\b[^>]*>/gi) || []).map((tag) => {
      const m = tag.match(/\bsrc\s*=\s*"([^"]*)"/i) || tag.match(/\bsrc\s*=\s*'([^']*)'/i);
      return m ? m[1] : '';
    }).join('|');
    return text + '##' + imgs;
  }

  /** 抓取记录：保留来源行（status/mod/againHref 等）的元数据，再写入 html/path。 */
  function makeHarvestRecord(item, ed) {
    const rec = Object.assign({}, item || {});
    delete rec._tr; delete rec._again; delete rec._retire; delete rec.html; delete rec.path;
    rec.id = rec.id || null;
    rec.name = rec.name || '';
    rec.kind = rec.kind || '';
    rec.verifyId = rec.verifyId || null;
    rec.targetUrl = rec.targetUrl || '';
    rec.html = (ed && ed.html) || '';
    rec.path = (ed && ed.path) || null;
    return rec;
  }

  /** 模组页（/class/add/<id>/、/class/edit/...）上的源码抓取队列执行端。 */
  function initClassHarvestRunner(label) {
    const plan = loadEditPlan();
    if (!plan || plan.mode !== 'harvest' || !plan.items || !plan.items[plan.index]) return false;
    if (document.getElementById('mb-ch-panel')) return true;
    const item = plan.items[plan.index];
    const st = document.createElement('style');
    st.id = 'mb-ch-style';
    st.textContent = [
      '#mb-ch-panel{position:fixed !important;right:18px !important;bottom:24px !important;z-index:2147483647 !important;',
      'width:400px !important;background:#ffffff !important;color:#111827 !important;border:2px solid #7c3aed !important;',
      'border-radius:10px !important;box-shadow:0 10px 30px rgba(0,0,0,.35) !important;font-size:13.5px !important;',
      'font-family:"Microsoft YaHei",sans-serif !important;overflow:hidden !important;}',
      '#mb-ch-panel .mb-hd{padding:9px 12px !important;background:#7c3aed !important;color:#fff !important;font-weight:700 !important;cursor:pointer !important;}',
      '#mb-ch-panel .mb-bd{padding:10px 12px !important;background:#ffffff !important;color:#111827 !important;}',
      '#mb-ch-panel #mb-ch-info{color:#111827 !important;font-size:13px !important;line-height:1.5 !important;}',
      '#mb-ch-panel button{margin:8px 6px 0 0 !important;padding:6px 12px !important;border-radius:6px !important;',
      'border:1px solid #6d28d9 !important;background:#7c3aed !important;color:#fff !important;font-size:12.5px !important;',
      'font-weight:600 !important;cursor:pointer !important;}',
      '#mb-ch-panel pre{margin:8px 0 0 !important;padding:8px !important;background:#f3f4f6 !important;color:#111827 !important;',
      'border:1px solid #d1d5db !important;border-radius:6px !important;max-height:24vh !important;overflow:auto !important;',
      'font-size:12px !important;white-space:pre-wrap !important;}',
    ].join('');
    document.head.appendChild(st);
    const panel = document.createElement('div');
    panel.id = 'mb-ch-panel';
    panel.innerHTML = '<div class="mb-hd">' + (label || '模组') + '源码抓取 · v' + MB_VERSION + '</div><div class="mb-bd">' +
      '<div id="mb-ch-info"></div><button id="mb-ch-skip">跳过本条</button><pre id="mb-ch-out"></pre></div>';
    document.body.appendChild(panel);
    raiseToTopLayer(panel);
    try { if (localStorage.getItem('mb-collapsed-classharvest') === null) localStorage.setItem('mb-collapsed-classharvest', '0'); } catch (e) { /* 忽略 */ }
    makeCollapsible(panel, '.mb-hd', '.mb-bd', 'classharvest');

    const info = (s) => { const e = document.getElementById('mb-ch-info'); if (e) e.textContent = s; };
    const out = (s) => { const e = document.getElementById('mb-ch-out'); if (e) e.textContent = s; };
    let advancing = false;
    let cancelled = false;

    info('抓取源码：第 ' + (plan.index + 1) + '/' + plan.items.length + ' 条 ' + (item.name || item.verifyId || item.id || ''));

    async function advance() {
      if (advancing) return;
      advancing = true;
      await suppressLeaveTip();
      plan.index += 1;
      saveEditPlan(plan);
      if (plan.index >= plan.items.length) {
        const n = finishSourceHarvest(plan);
        info('源码抓取完成，共 ' + n + ' 条；JSON 已下载');
        return;
      }
      const nxt = plan.items[plan.index];
      setTimeout(() => { location.href = urlOfTask(nxt, plan.classId); }, 900);
    }

    async function run() {
      info('抓取源码：' + (item.name || item.verifyId || item.id || ''));
      try {
        const ed = await readEditorSourceNow(15000);
        if (cancelled) return;
        plan.harvest = plan.harvest || [];
        plan.harvest.push(makeHarvestRecord(item, ed));
        saveEditPlan(plan);
        info('已抓取 ' + (item.name || item.verifyId || item.id) + ' 源码（' + (ed.path || '未找到编辑器') +
             '，' + ((ed.html || '').length) + ' 字）');
        out((ed.html || '').slice(0, 300));
      } catch (err) {
        plan.harvest = plan.harvest || [];
        const rec = makeHarvestRecord(item, null);
        rec.error = String(err);
        plan.harvest.push(rec);
        saveEditPlan(plan);
        info('抓取失败：' + (item.name || item.id) + '：' + err.message);
      }
      setTimeout(advance, 500);
    }

    const startTimer = setTimeout(run, 1800);
    document.getElementById('mb-ch-skip').addEventListener('click', () => {
      if (advancing) return;
      cancelled = true;
      clearTimeout(startTimer);
      info('已跳过：' + (item.name || item.verifyId || item.id || ''));
      advance();
    });
    return true;
  }

  /** 模组页（/class/add/<id>/）上的批量再编辑执行端（verify 导入计划用）。 */
  function initClassPlanRunner(label) {
    const plan = loadEditPlan();
    if (!plan || plan.mode === 'harvest' || !plan.autoRun || !plan.items || !plan.items[plan.index]) return false;
    const item = plan.items[plan.index];
    const target = String(item.targetUrl || '');
    if (target && location.pathname.indexOf(target) !== 0) return false;
    if (document.getElementById('mb-crp-panel')) return true;
    const st = document.createElement('style');
    st.id = 'mb-crp-style';
    st.textContent = [
      '#mb-crp-panel{position:fixed !important;right:18px !important;bottom:24px !important;z-index:2147483647 !important;',
      'width:400px !important;background:#ffffff !important;color:#111827 !important;border:2px solid #15803d !important;',
      'border-radius:10px !important;box-shadow:0 10px 30px rgba(0,0,0,.35) !important;font-size:13.5px !important;',
      'font-family:"Microsoft YaHei",sans-serif !important;overflow:hidden !important;}',
      '#mb-crp-panel .mb-hd{padding:9px 12px !important;background:#15803d !important;color:#fff !important;font-weight:700 !important;cursor:pointer !important;}',
      '#mb-crp-panel .mb-bd{padding:10px 12px !important;background:#ffffff !important;color:#111827 !important;}',
      '#mb-crp-panel #mb-crp-info{color:#111827 !important;font-size:13px !important;line-height:1.5 !important;}',
      '#mb-crp-panel button{margin:8px 6px 0 0 !important;padding:6px 12px !important;border-radius:6px !important;',
      'border:1px solid #166534 !important;background:#15803d !important;color:#fff !important;font-size:12.5px !important;',
      'font-weight:600 !important;cursor:pointer !important;}',
      '#mb-crp-panel pre{margin:8px 0 0 !important;padding:8px !important;background:#f3f4f6 !important;color:#111827 !important;',
      'border:1px solid #d1d5db !important;border-radius:6px !important;max-height:24vh !important;overflow:auto !important;',
      'font-size:12px !important;white-space:pre-wrap !important;}',
    ].join('');
    document.head.appendChild(st);
    const panel = document.createElement('div');
    panel.id = 'mb-crp-panel';
    panel.innerHTML = '<div class="mb-hd">' + (label || '模组') + '再编辑 · 批量 v' + MB_VERSION + '</div><div class="mb-bd">' +
      '<div id="mb-crp-info"></div><button id="mb-crp-skip">跳过本条</button><pre id="mb-crp-out"></pre></div>';
    document.body.appendChild(panel);
    raiseToTopLayer(panel);
    try { if (localStorage.getItem('mb-collapsed-classplan') === null) localStorage.setItem('mb-collapsed-classplan', '0'); } catch (e) { /* 忽略 */ }
    makeCollapsible(panel, '.mb-hd', '.mb-bd', 'classplan');

    const info = (s) => { const e = document.getElementById('mb-crp-info'); if (e) e.textContent = s; };
    const out = (s) => { const e = document.getElementById('mb-crp-out'); if (e) e.textContent = s; };
    let advancing = false;
    let cancelled = false;
    info('再编辑：第 ' + (plan.index + 1) + '/' + plan.items.length + ' 条 ' + (item.name || ''));

    async function advance() {
      if (advancing) return;
      advancing = true;
      await suppressLeaveTip();
      plan.index += 1;
      saveEditPlan(plan);
      if (plan.index >= plan.items.length) {
        const back = plan.returnUrl || '/verify.html';
        const total = plan.items.length;
        clearEditPlan();
        info('队列完成，共 ' + total + ' 条');
        setTimeout(() => { location.href = back; }, 1200);
        return;
      }
      const nxt = plan.items[plan.index];
      setTimeout(() => { location.href = urlOfTask(nxt, plan.classId); }, 900);
    }

    async function runOne() {
      info('正在填入：' + (item.name || ''));
      try {
        const wait = await readEditorSourceNow(12000);
        if (cancelled) return;
        out('编辑器：' + (wait.path || '未找到'));
        if (item.html && wait.html && sourceKey(wait.html) === sourceKey(item.html)) {
          info('本页正文已是目标内容，自动跳过：' + (item.name || ''));
          out((wait.html || '').slice(0, 300));
          await advance();
          return;
        }
        const path = await setSourceContent(item.html || '');
        if (cancelled) return;
        const rm = item.remark || item.editRemark || item.editNote || '';
        if (rm) {
          const hid = document.querySelector('[data-multi-name="class-data"][data-multi-id="remark"]');
          if (hid) setVal(hid, rm);
          const ta = document.querySelector('#mcmodder-textarea-remark');
          if (ta) setVal(ta, rm);
        }
        await sleep(500);
        info('正文已写入（' + path + '），正在提交…');
        const btn = document.querySelector('#edit-submit-button') || findSubmitButton();
        if (!btn) { plan.paused = true; saveEditPlan(plan); info('找不到提交按钮，已暂停'); return; }
        btn.click();
        await sleep(2600);
        if (cancelled) return;
        const ok = findConfirmAny();
        if (!ok) { plan.paused = true; saveEditPlan(plan); info('没等到确认按钮（可能被校验拦住，请看页面提示）'); return; }
        ok.click();
        info('已点确认「' + (ok.innerText || '').trim().slice(0, 8) + '」，等待跳转下一条…');
        await sleep(2800);
        if (cancelled) return;
        await advance();
      } catch (err) {
        plan.paused = true;
        saveEditPlan(plan);
        info('执行失败：' + err.message);
        console.error('[批量工具] 模组再编辑失败', err);
      }
    }

    const startTimer = setTimeout(runOne, 1800);
    document.getElementById('mb-crp-skip').addEventListener('click', () => {
      if (advancing) return;
      cancelled = true;
      clearTimeout(startTimer);
      info('已跳过：' + (item.name || ''));
      advance();
    });
    return true;
  }

  /** 下载 JSON（队列结束时的旧正文备份）。 */
  function downloadJson(obj, filename) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  }

  /** 加载页面主世界桥接脚本（扩展的 content script 在隔离世界，看不到 window.jQuery / editor，
   *  且页面 CSP 禁止内联 script，所以只能注入扩展自带的 page.js 外部脚本）。 */
  // 用 var：本文件在 IIFE 开头就按 URL 分流并 return，后面声明的 let/const 会停在暂时性死区
  var pageBridgePromise = null;
  function ensurePageBridge() {
    if (pageBridgePromise) return pageBridgePromise;
    pageBridgePromise = new Promise((resolve) => {
      if (window.__mbPageBridge) return resolve(true);
      const rt = (typeof chrome !== 'undefined' && chrome.runtime) || (typeof browser !== 'undefined' && browser.runtime) || null;
      if (rt && typeof rt.getURL === 'function') {
        let done = false;
        const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
        const s = document.createElement('script');
        s.src = rt.getURL('page.js');
        s.onload = () => finish(true);
        s.onerror = () => finish(false);
        (document.head || document.documentElement).appendChild(s);
        setTimeout(() => finish(true), 900);
      } else {
        resolve(false);
      }
    });
    return pageBridgePromise;
  }
  function pageCall(action, arg) {
    return ensurePageBridge().then((ok) => {
      if (!ok) return null;
      return new Promise((resolve) => {
        const id = 'mbp' + Math.random().toString(36).slice(2);
        const listener = (ev) => {
          if (!ev.data || ev.data.__mbReply !== id) return;
          window.removeEventListener('message', listener);
          resolve(ev.data.result);
        };
        window.addEventListener('message', listener);
        window.postMessage({ __mbCall: id, action, arg }, '*');
        setTimeout(() => { window.removeEventListener('message', listener); resolve(null); }, 1200);
      });
    });
  }

  /** 编辑页提交按钮可能叫「完成编辑 / 保存 / 提交」，新增页是 #edit-submit-button。 */
  function findSubmitButton() {
    // 实测：真正能提交的是 #edit-submit-button（文字为空也照样有效），
    // 所以必须先试它；可见的「完成编辑」只是文字外壳，点了不提交。
    const direct = document.querySelector('#edit-submit-button');
    if (direct) return direct;

    // 退化路径：可见且文字精确为「完成编辑/保存」等的最小元素
    const WORDS = ['完成编辑', '保存修改', '确认提交', '保存', '提交'];
    const exact = [...document.querySelectorAll('button,a,div,span,li')]
      .map((el) => ({ el, r: el.getBoundingClientRect(), txt: (el.innerText || '').replace(/\s/g, '') }))
      .filter((x) => x.r.width > 4 && x.r.height > 4 && x.txt.length <= 6 && WORDS.indexOf(x.txt) >= 0);
    if (exact.length) {
      exact.sort((a, b) => a.r.width * a.r.height - b.r.width * b.r.height);
      return exact[0].el;
    }
    return null;
  }

  /** 确认按钮：新增页是「确定提交」，编辑页实测是「编辑资料」（用户组免验证码弹窗）。
   *  优先在弹窗容器里找，词表覆盖两种页面。 */
  function findConfirmAny() {
    const WORDS = ['确定提交', '编辑资料', '确认提交', '确定', '确认', '提交'];
    const DIALOG_SEL = '.layui-layer, .modal, [role="dialog"], .ui-dialog, .dialog, .popup, .el-dialog';
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 4 && r.height > 4; };

    const pick = (root) => {
      const els = [...root.querySelectorAll('button,a,div,span,li')]
        .map((el) => ({ el, r: el.getBoundingClientRect(), txt: (el.innerText || '').replace(/\s/g, '') }))
        .filter((x) => x.r.width > 4 && x.r.height > 4 && x.txt.length <= 8 && WORDS.indexOf(x.txt) >= 0);
      els.sort((a, b) => a.r.width * a.r.height - b.r.width * b.r.height);
      return els.length ? els[0].el : null;
    };

    // 1) 弹窗容器内
    const dialogs = [...document.querySelectorAll(DIALOG_SEL)].filter(vis);
    for (const d of dialogs) {
      const hit = pick(d);
      if (hit) return hit;
    }
    // 2) 全页兜底
    const hit = pick(document);
    if (hit) return hit;
    // 3) 旧接口
    return findConfirm();
  }

  /** 按「标签文字」找对应的输入框：先看属性，再找文本节点向上 4 层。 */
  function findByLabel(keyword) {
    const els = [...document.querySelectorAll('textarea, input[type=text], input:not([type])')];
    const byAttr = els.find((el) => {
      const s = (el.id || '') + ' ' + (el.name || '') + ' ' + (el.placeholder || '');
      return s.indexOf(keyword) >= 0;
    });
    if (byAttr) return { el: byAttr, how: '属性' };

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.nodeValue || node.nodeValue.indexOf(keyword) < 0) continue;
      let parent = node.parentElement;
      for (let i = 0; i < 4 && parent; i++, parent = parent.parentElement) {
        const el = parent.querySelector('textarea, input[type=text], input:not([type])');
        if (el) return { el, how: '标签文字' };
      }
    }
    return null;
  }

  /** 填「改动附言（给审核看）」与「改动说明（给所有人看）」，返回命中情况。 */
  function fillEditMeta(item) {
    const hits = [];
    if (item.editRemark) {
      const r = findByLabel('改动附言');
      if (r && setVal(r.el, item.editRemark)) hits.push('改动附言(' + r.how + ')');
      else hits.push('改动附言未命中');
    }
    if (item.editNote) {
      const r = findByLabel('改动说明');
      if (r && setVal(r.el, item.editNote)) hits.push('改动说明(' + r.how + ')');
      else hits.push('改动说明未命中');
    }
    return hits;
  }

  async function applyEdit(item) {
    // 只写计划里出现的字段；没出现的保持页面原值（编辑是覆盖式，不能瞎填）
    if (item.regname !== undefined) setVal(qm('regname'), item.regname);
    if (item.ename !== undefined) setVal(qm('ename'), item.ename);
    if (item.remark !== undefined) setVal(qm('remark'), item.remark);
    if (item.maxstack !== undefined) setVal(qm('maxstack'), item.maxstack);
    if (item.damage !== undefined) setVal(qm('damage'), item.damage);

    // 矿物词典 / tag：值是 #ns:path，支持逗号分隔多个
    let oredictNote = '';
    if (item.oredict) {
      const el = qm('oredict');
      if (el) {
        setVal(el, item.oredict);
        oredictNote = '矿物词典';
        // 有的页面是「按回车生成标签」，补一次 Enter
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      } else {
        oredictNote = '矿物词典字段未找到';
      }
    }
    if (item.icon32) {
      setVal(q('#icon-32x-editor'), item.icon32);
      setVal(q('#icon-32x'), item.icon32);
      await sleep(500);
    }
    if (item.icon128) {
      setVal(q('#icon-128x-editor'), item.icon128);
      setVal(q('#icon-128x'), item.icon128);
      await sleep(400);
    }
    let editorPath = null;
    // html 字段存在就写，空字符串表示「显式清空正文」
    if (item.html !== undefined) {
      editorPath = setEditorHtml(item.html);
      if (!editorPath) throw new Error('没找到正文编辑器（CodeMirror / UEditor 都没命中）');
      if (item.html === '') {
        try {
          const frame = q('#ueditor_0');
          const ue = frame && frame.contentWindow && frame.contentWindow.UE;
          const ed = ue && ue.getEditor && ue.getEditor('ueditor_0');
          if (ed && ed.setContent) ed.setContent('');
        } catch (e) { /* 忽略 */ }
      }
    }
    // 覆盖前先存档旧正文，供回滚与 AI 对比
    try {
      const before = getEditorHtml();
      if (before.path) {
        plan.backup = plan.backup || [];
        plan.backup.push({ id: item.id, name: item.name, path: before.path, oldHtml: before.html });
        saveEditPlan(plan);
      }
    } catch (e) { /* 存档失败不影响主流程 */ }

    const metaHits = fillEditMeta(item);
    await sleep(400);
    const parts = [];
    if (editorPath) parts.push(editorPath);
    if (metaHits.length) parts.push(metaHits.join('、'));
    if (oredictNote) parts.push(oredictNote);
    return parts.length ? parts.join('，') : '未改任何字段';
  }

  function initEditPanel(itemId) {
    if (document.getElementById('mb-edit-panel')) return;

    const st = document.createElement('style');
    st.textContent = [
      '#mb-edit-panel{position:fixed !important;right:18px !important;bottom:24px !important;',
      'z-index:2147483647 !important;width:400px !important;pointer-events:auto !important;',
      'background:#ffffff !important;color:#111827 !important;border:2px solid #2563eb !important;',
      'border-radius:10px !important;box-shadow:0 10px 30px rgba(0,0,0,.35) !important;',
      'font-size:13.5px !important;font-family:"Microsoft YaHei",sans-serif !important;overflow:hidden !important;}',
      '#mb-edit-panel .mb-hd{padding:9px 12px !important;background:#2563eb !important;',
      'color:#ffffff !important;font-weight:700 !important;font-size:14px !important;}',
      '#mb-edit-panel .mb-bd{padding:10px 12px !important;background:#ffffff !important;color:#111827 !important;}',
      '#mb-edit-panel #mb-edit-info{color:#111827 !important;font-size:13.5px !important;}',
      '#mb-edit-panel button{margin:3px 6px 3px 0 !important;padding:6px 12px !important;',
      'border-radius:6px !important;border:1px solid #1d4ed8 !important;background:#2563eb !important;',
      'color:#ffffff !important;font-size:13px !important;font-weight:600 !important;cursor:pointer !important;}',
      '#mb-edit-panel button:hover{background:#1d4ed8 !important;}',
      '#mb-edit-panel pre{margin:8px 0 0 !important;padding:8px !important;background:#f3f4f6 !important;',
      'color:#111827 !important;border:1px solid #d1d5db !important;border-radius:6px !important;',
      'max-height:26vh !important;overflow:auto !important;font-size:12px !important;white-space:pre-wrap !important;}',
    ].join('');
    document.head.appendChild(st);

    const panel = document.createElement('div');
    panel.id = 'mb-edit-panel';
    panel.innerHTML = '<div class="mb-hd">批量编辑 · v' + MB_VERSION + '</div><div class="mb-bd">' +
      '<div id="mb-edit-info">无队列</div>' +
      '<div style="margin:8px 0">' +
      '<button id="mb-edit-run">执行本页编辑</button>' +
      '<button id="mb-edit-skip">跳过本条</button>' +
      '<button id="mb-edit-diag">诊断</button>' +
      '<button id="mb-edit-pause">暂停自动</button>' +
      '<button id="mb-edit-import">导入 JSON…</button>' +
      '<input type="file" id="mb-edit-file" accept=".json" style="display:none">' +
      '<button id="mb-edit-clear">清空队列</button>' +
      '</div><pre id="mb-edit-out"></pre></div>';
    document.body.appendChild(panel);
    raiseToTopLayer(panel);
    makeCollapsible(panel, '.mb-hd', '.mb-bd', 'edit');

    const info = (s) => { document.getElementById('mb-edit-info').textContent = s; };
    const out = (s) => { document.getElementById('mb-edit-out').textContent = s; };

    const plan = loadEditPlan();
    const noQueue = !plan || !plan.items || !plan.items[plan.index];
    if (noQueue) {
      info('没有待编辑队列（先从列表页点「批量编辑」）；诊断按钮仍可用');
    }
    const item = noQueue ? null : plan.items[plan.index];
    info('第 ' + (plan.index + 1) + '/' + plan.items.length + ' 条：' + (item.name || item.id) +
         '（资料 id ' + item.id + '，当前页 ' + itemId + '）');
    out('将写入的字段：' + Object.keys(item).filter((k) => ['id', 'name'].indexOf(k) < 0).join(', '));

    async function advance() {
      await suppressLeaveTip();
      plan.index += 1;
      saveEditPlan(plan);
      if (plan.index >= plan.items.length) {
        if (plan.backup && plan.backup.length) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          downloadJson({ classId: plan.classId, typeId: plan.typeId, items: plan.backup },
                       'mcmod-原文备份-' + stamp + '.json');
          info('队列完成，共 ' + plan.items.length + ' 条；旧正文备份已下载');
        } else {
          info('队列完成，共 ' + plan.items.length + ' 条（无旧正文备份）');
        }
        clearEditPlan();
        setTimeout(() => { location.href = '/item/list/' + (plan.classId || '31864') + '-' + (plan.typeId || '1') + '.html'; }, 1200);
        return;
      }
      const nxt = plan.items[plan.index];
      setTimeout(() => { location.href = urlOfTask(nxt, plan.classId); }, 900);
    }

    async function advanceHarvest() {
      await suppressLeaveTip();
      plan.index += 1;
      saveEditPlan(plan);
      if (plan.index >= plan.items.length) {
        const n = finishSourceHarvest(plan);
        info('源码抓取完成，共 ' + n + ' 条；JSON 已下载');
        return;
      }
      const nxt = plan.items[plan.index];
      setTimeout(() => { location.href = urlOfTask(nxt, plan.classId); }, 900);
    }

    async function harvestOne() {
      if (!item) return;
      info('抓取源码：' + (item.name || item.id));
      try {
        const ed = await readEditorSourceNow(15000);
        plan.harvest = plan.harvest || [];
        plan.harvest.push(makeHarvestRecord(item, ed));
        saveEditPlan(plan);
        info('已抓取 ' + (item.name || item.id) + ' 源码（' + (ed.path || '未找到编辑器') +
             '，' + ((ed.html || '').length) + ' 字）');
      } catch (err) {
        plan.harvest = plan.harvest || [];
        const rec = makeHarvestRecord(item, null);
        rec.error = String(err);
        plan.harvest.push(rec);
        saveEditPlan(plan);
        info('抓取失败：' + (item.name || item.id) + '：' + err.message);
      }
      setTimeout(advanceHarvest, 500);
    }

    async function doRun() {
      try {
        if (noQueue) { info('没有待编辑队列：请先在列表页点「批量编辑」载入计划'); return; }
        info('正在填写…');
        const path = await applyEdit(item);
        info('正文已写入（' + (path || '未改正文') + '），正在提交…');
        const btn = findSubmitButton();
        if (!btn) { plan.paused = true; saveEditPlan(plan); info('找不到提交按钮，已暂停自动'); return; }
        btn.click();
        await sleep(2600);
        const ok = findConfirmAny();
        if (!ok) { plan.paused = true; saveEditPlan(plan); info('没等到确认按钮（已找：弹窗内「确定提交/编辑资料/确定/确认」），已暂停自动'); return; }
        ok.click();
        info('已点确认「' + (ok.innerText || '').trim().slice(0, 8) + '」，等待跳转下一条…');
        await sleep(2600);
        advance();
      } catch (err) {
        plan.paused = true;
        saveEditPlan(plan);
        info('执行失败：' + err.message + '（已暂停自动）');
        console.error('[批量工具] 编辑执行失败', err);
      }
    }

    document.getElementById('mb-edit-run').addEventListener('click', doRun);

    // 编辑页直接导入单条 JSON：读入后以当前资料为准建立 1 条队列并刷新
    document.getElementById('mb-edit-import').addEventListener('click', () => {
      document.getElementById('mb-edit-file').click();
    });
    document.getElementById('mb-edit-file').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        try {
          const chk4 = checkJsonFileText(rd.result, f.name);
          if (!chk4.ok) return info(chk4.msg);
          const raw = JSON.parse(rd.result);
          const list = raw.items || raw;
          const arr = Array.isArray(list) ? list : [list];
          if (!arr.length) return info('JSON 里没有条目');
          // 优先取与当前页面 id 相同的那条；没有就取第一条
          const cur = arr.find((x) => String(x.id) === String(itemId)) || arr[0];
          saveEditPlan({ classId: (raw.classId || '31864'), typeId: (raw.typeId || '1'),
                         items: [Object.assign({}, cur, { id: Number(cur.id || itemId) })],
                         index: 0, autoRun: false, paused: false });
          info('已载入「' + (cur.name || cur.id) + '」，页面即将刷新以应用…');
          setTimeout(() => location.reload(), 800);
        } catch (err) {
          info('导入失败：' + err.message);
          console.error('[批量工具] 导入 JSON 失败', err);
        }
      };
      rd.readAsText(f, 'utf-8');
    });

    document.getElementById('mb-edit-pause').addEventListener('click', () => {
      if (!plan) return;
      plan.paused = true;
      saveEditPlan(plan);
      info('自动执行已暂停（仍可手动点「执行本页编辑」）');
    });

    // 抓取源码模式：不提交，只读编辑器源码，然后翻下一条
    if (!noQueue && plan.mode === 'harvest' && !plan.paused) {
      info('抓取源码中：第 ' + (plan.index + 1) + '/' + plan.items.length + ' 条 ' +
           (item.name || item.id));
      setTimeout(harvestOne, 1800);
    } else if (!noQueue && plan.autoRun && !plan.paused) {
      // 自动执行：队列里带 autoRun 时，到此页自动填写→提交→跳下一条
      info('自动执行中：第 ' + (plan.index + 1) + '/' + plan.items.length + ' 条 ' +
           (item.name || item.id) + '，1.5 秒后自动提交…');
      setTimeout(doRun, 1500);
    }

    // 鼠标被页面遮罩挡住时的后备：Alt+Q 执行、Alt+D 诊断、Alt+S 跳过
    if (!window.__mbEditHotkeys) {
      window.__mbEditHotkeys = true;
      document.addEventListener('keydown', (ev) => {
        if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
        const k = (ev.key || '').toLowerCase();
        const hit = { q: 'mb-edit-run', d: 'mb-edit-diag', s: 'mb-edit-skip' }[k];
        if (!hit) return;
        const btn = document.getElementById(hit);
        if (btn) { ev.preventDefault(); btn.click(); }
      });
    }

    document.getElementById('mb-edit-diag').addEventListener('click', () => {
      const lines = [];
      lines.push('location: ' + location.href);
      lines.push('iframe 数: ' + document.querySelectorAll('iframe').length);
      lines.push('CodeMirror: ' + !!document.querySelector('.CodeMirror'));
      lines.push('#ueditor_0: ' + !!document.querySelector('#ueditor_0'));
      const tas = [...document.querySelectorAll('textarea')].map((t) => (t.id || '-') + '|' + ((t.className || '') + '').slice(0, 24));
      lines.push('textarea(' + tas.length + '): ' + (tas.join(' ; ') || '无'));
      lines.push('contenteditable: ' + document.querySelectorAll('[contenteditable=true]').length);
      const btnWords = /提交|确定|完成|保存|确认|发布/;
      const btns = [...document.querySelectorAll('button,a,div,span')]
        .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
        .map((e) => ({ t: (e.innerText || '').trim().slice(0, 14), id: e.id || '', c: ((e.className || '') + '').slice(0, 20) }))
        .filter((x) => btnWords.test(x.t));
      lines.push('按钮候选(' + btns.length + '):');
      btns.slice(0, 8).forEach((b) => lines.push('  「' + b.t + '」id=' + (b.id || '-') + ' cls=' + (b.c || '-')));
      const _od = qOredict(), _du = qDurability();
      const _desc = (e) => e ? (e.tagName + '#' + (e.id || '-') + ' name=' + (e.name || '-') + ' ph=' + (e.getAttribute('placeholder') || '-')) : '未找到';
      lines.push('矿物词典字段: ' + _desc(_od));
      lines.push('最大耐久字段: ' + _desc(_du));

      ['改动附言', '改动说明'].forEach((kw) => {
        const r = findByLabel(kw);
        lines.push(kw + '定位: ' + (r ? ('命中 ' + (r.el.tagName + '#' + (r.el.id || '-') + '.' + ((r.el.className || '') + '').slice(0, 16)) + ' [' + r.how + ']') : '未命中'));
      });
      const done = findSubmitButton();
      lines.push('findSubmitButton: ' + (done
        ? ('命中 ' + done.tagName + ' cls=' + (((done.className || '') + '').slice(0, 18)) + ' 「' + (done.innerText || '').trim().slice(0, 12) + '」')
        : '未命中'));
      out(lines.join('\n'));
      console.log('[批量工具][诊断]\n' + lines.join('\n'));
      info('诊断结果已输出到下方');
    });

    document.getElementById('mb-edit-skip').addEventListener('click', () => {
      if (noQueue) { info('没有待编辑队列，无可跳过'); return; }
      info('跳过本条'); advance();
    });
    document.getElementById('mb-edit-clear').addEventListener('click', () => { clearEditPlan(); info('队列已清空'); });
  }

  // ================= 审核列表（/verify*）：读取与撤回 =================

  function parseVerifyRows() {
    // 实测结构：<tr><td>昵称</td><td><i class="fa fa-edit|fa-plus"> … 操作文字</td>
    //                    <td>创建时间</td><td>审核状态</td></tr>
    // 注意：操作列不一定有资料链接（教程 / 模组整体的编辑就没有），
    //       所以不能拿「有没有 /item/ 链接」当过滤条件。
    const scope = document.querySelector('.verify-list-list') || document.body;
    const STATUS = /已撤回|已退回|审核中|已通过|待审核|已取消/;
    const KINDS = ['物品/方块', 'BUFF/DEBUFF', '生物/实体', '世界/维度', '绑定热键',
                   '游戏设定', '多方块结构', '自然生成', '附魔/魔咒', '群系/群落', '教程'];

    const trs = [...scope.querySelectorAll('tr')].filter((tr) => {
      const tds = tr.querySelectorAll('td');
      if (tds.length < 3) return false;
      const txt = tr.innerText || '';
      return STATUS.test(txt) || /再编辑|撤回/.test(txt) || tr.querySelector('a[href*="/item/"]');
    });

    return trs.map((tr, index) => {
      const txt = (tr.innerText || '').replace(/\n+/g, ' | ');
      const tds = [...tr.querySelectorAll('td')];

      // 动作链接（不是资料链接）
      const pickAction = (word) => [...tr.querySelectorAll('a,button,span,div')]
        .find((x) => (x.innerText || '').trim() === word);
      const againEl = pickAction('再编辑') || pickAction('编辑');
      const retireEl = pickAction('撤回');
      const againAnchor = againEl
        ? (againEl.tagName === 'A' ? againEl : (againEl.closest && againEl.closest('a')))
        : null;
      const againHref = againAnchor ? (againAnchor.getAttribute('href') || '') : '';

      // 资料链接（可能没有）
      const itemA = [...tr.querySelectorAll('a[href]')].find((a) => {
        const h = a.getAttribute('href') || '';
        const txtA = (a.innerText || '').trim();
        if (['再编辑', '新提交', '撤回', '催审', '查看'].indexOf(txtA) >= 0) return false;
        return /\/item\/\d+\.html/.test(h) || /\/item\/(add|edit)\/\d+/.test(h);
      });

      let id = null, verifyId = null, kind = '';
      if (itemA) {
        const href = itemA.getAttribute('href') || '';
        let mm = href.match(/\/item\/(add|edit)\/(\d+)(?:-(\d+))?/);
        if (mm) { id = Number(mm[2]); verifyId = mm[3] ? Number(mm[3]) : null; kind = mm[1] === 'add' ? '新增' : '编辑'; }
        else {
          mm = href.match(/\/item\/(\d+)\.html/);
          if (mm) id = Number(mm[1]);
        }
      }
      if (!kind) {
        const icon = tr.querySelector('[class*="fa-plus"], [class*="fa-edit"], [class*="fa-cube"], [class*="fa-pen"]');
        const cls = icon ? (icon.className || '').toString() : '';
        if (/fa-plus/.test(cls)) kind = '新增';
        else if (/fa-edit|fa-pen/.test(cls)) kind = '编辑';
        else kind = '操作';
      }

      // 审核项 id 从「再编辑」链接里取（新增/编辑两类 URL 都带）
      const vm = againHref.match(/\/item\/(?:add|edit)\/\d+-(\d+)/);
      if (vm) verifyId = Number(vm[1]);

      // 名称：优先资料链接文字；否则从操作列文字里剥出目标
      let name = itemA ? (itemA.innerText || '').trim() : '';
      if (!name) {
        const cell = tds[1] ? tds[1].innerText.replace(/[\u00a0\s]+/g, ' ').trim() : '';
        // 操作列句式：「… 中添加 XXX 游戏设定。」「… 中的 XXX 物品/方块。」
        const m2 = cell.match(/(?:中添加|中的)\s*(.+?)\s*(物品\/方块|BUFF\/DEBUFF|生物\/实体|世界\/维度|绑定热键|游戏设定|多方块结构|自然生成|附魔\/魔咒|群系\/群落|教程)/);
        if (m2) name = m2[1].trim();
        if (!name) {
          let s = cell
            .replace(/^编辑模组\s*/, '').replace(/^新增模组\s*/, '')
            .replace(/^编辑\s*/, '').replace(/^新增\s*/, '');
          s = s.replace(/^[^。]*?(?:中添加|中的)\s*/, '');
          s = s.replace(new RegExp('(' + KINDS.join('|').replace(/\//g, '\\/') + ')。?$'), '').trim();
          name = s.replace(/。$/, '').trim().slice(0, 40);
        }
      }

      const kindLabel = KINDS.find((k) => txt.indexOf(k) >= 0) || '';
      const statusCell = tds.length ? tds[tds.length - 1].innerText : '';
      const sMatch = statusCell.match(STATUS) || txt.match(STATUS);
      const status = sMatch ? sMatch[0] : '';
      const timeCell = tds[2] ? (tds[2].innerText || '').trim() : '';

      const modM = txt.match(/在模组\s*([^\s|]+)\s*(?:中|里)/);
      const mod = modM ? modM[1] : '';

      return {
        index: index + 1, kind, id, verifyId, status, name, kindLabel, mod,
        time: timeCell.replace(/\s+/g, ' ').slice(0, 30),
        hasRetire: !!retireEl, hasAgain: !!againEl, againHref,
        isItem: !!id,
        _tr: tr, _again: againEl || null, _retire: retireEl || null,
        raw: txt.slice(0, 160),
      };
    });
  }

  function initVerifyPanel() {
    if (document.getElementById('mb-verify-panel')) return;
    const st = document.createElement('style');
    st.textContent = [
      '#mb-verify-panel{position:fixed !important;right:18px !important;top:96px !important;z-index:2147483647 !important;',
      'width:460px !important;background:#ffffff !important;color:#111827 !important;border:2px solid #2563eb !important;',
      'border-radius:10px !important;box-shadow:0 10px 30px rgba(0,0,0,.35) !important;font-size:13.5px !important;',
      'font-family:"Microsoft YaHei",sans-serif !important;pointer-events:auto !important;overflow:hidden !important;}',
      '#mb-verify-panel .mb-hd{padding:9px 12px !important;background:#2563eb !important;color:#fff !important;font-weight:700 !important;}',
      '#mb-verify-panel .mb-bd{padding:10px 12px !important;max-height:64vh !important;overflow:auto !important;}',
      '#mb-verify-panel button{margin:3px 6px 3px 0 !important;padding:6px 12px !important;border-radius:6px !important;',
      'border:1px solid #1d4ed8 !important;background:#2563eb !important;color:#fff !important;font-weight:600 !important;cursor:pointer !important;}',
      '#mb-verify-panel .mb-vsel{width:18px !important;height:18px !important;margin:0 !important;cursor:pointer !important;flex:0 0 18px !important;}',
      '#mb-verify-panel .mb-vrow{cursor:pointer !important;border-radius:6px !important;padding-left:4px !important;user-select:none !important;}',
      '#mb-verify-panel .mb-vrow:hover{background:#f1f5f9 !important;}',
      '#mb-verify-panel .mb-vrow.mb-on{background:#e0f2fe !important;}',
      '#mb-verify-panel #mb-verify-count{display:inline-block !important;margin:3px 0 0 8px !important;font-size:13px !important;color:#111827 !important;font-weight:700 !important;}',
      '#mb-verify-panel pre{margin:8px 0 0 !important;padding:8px !important;background:#f3f4f6 !important;color:#111827 !important;',
      'border:1px solid #d1d5db !important;border-radius:6px !important;max-height:30vh !important;overflow:auto !important;',
      'font-size:12px !important;white-space:pre-wrap !important;}',
    ].join('');
    document.head.appendChild(st);

    const panel = document.createElement('div');
    panel.id = 'mb-verify-panel';
    panel.innerHTML = '<div class="mb-hd">审核列表工具 · v' + MB_VERSION + '</div><div class="mb-bd">' +
      '<div id="mb-verify-info">未读取</div>' +
      '<div style="margin:8px 0">' +
      '<button id="mb-verify-read">读取审核列表</button>' +
      '<button id="mb-verify-export" style="background:#0f766e !important;border-color:#115e59 !important">导出 JSON（含源码）</button>' +
      '<button id="mb-verify-diag">诊断</button>' +
      '<button id="mb-verify-batchretire" style="background:#b91c1c !important;border-color:#991b1b !important">批量撤回</button>' +
      '<button id="mb-verify-selretirable" style="background:#374151 !important;border-color:#1f2937 !important">全选可撤回</button>' +
      '<button id="mb-verify-invert" style="background:#374151 !important;border-color:#1f2937 !important">反选</button>' +
      '<button id="mb-verify-selnone" style="background:#6b7280 !important;border-color:#4b5563 !important">清空勾选</button>' +
      '<span id="mb-verify-count">已选 0 条</span>' +
      '<select id="mb-verify-modfilter" style="margin:3px 0 3px 0;padding:5px 8px;border-radius:6px;border:1px solid #d1d5db;font-size:13px">' +
      '<option value="">全部模组</option></select>' +
      '<button id="mb-verify-batchagain">批量打开编辑页</button>' +
      '<button id="mb-verify-plan" style="background:#0ea5e9 !important;border-color:#0284c7 !important">导入计划并自动再编辑</button>' +
      '<input type="file" id="mb-verify-planfile" accept=".json" style="display:none">' +
      '<label style="display:inline-block;margin-left:6px;font-size:13px !important;color:#111827 !important;">' +
      '<input type="checkbox" id="mb-verify-all" style="vertical-align:-2px;margin-right:4px;">全选</label>' +
      '<label style="display:inline-block;margin-left:6px;font-size:13px !important;color:#111827 !important;">' +
      '<input type="checkbox" id="mb-verify-onlyrej" checked style="vertical-align:-2px;margin-right:4px;">只看已退回/审核中</label>' +
      '</div><div id="mb-verify-rows"></div><pre id="mb-verify-out"></pre></div>';
    document.body.appendChild(panel);
    raiseToTopLayer(panel);
    makeCollapsible(panel, '.mb-hd', '.mb-bd', 'verify');

    const info = (s) => { document.getElementById('mb-verify-info').textContent = s; };
    const out = (s) => { document.getElementById('mb-verify-out').textContent = s; };
    let rows = [];

    function renderRows() {
      const box = document.getElementById('mb-verify-rows');
      const onlyRej = document.getElementById('mb-verify-onlyrej').checked;
      let list = onlyRej
        ? rows.filter((r) => r.status === '已退回' || r.status === '审核中')
        : rows;
      const modSel = document.getElementById('mb-verify-modfilter');
      const modWant = modSel ? modSel.value : '';
      if (modWant) list = list.filter((r) => r.mod === modWant);
      // 刷新模组下拉（保留当前选择）
      if (modSel) {
        const mods = [...new Set(rows.map((r) => r.mod).filter(Boolean))].sort();
        const cur = modSel.value;
        const opts = ['<option value="">全部模组</option>'].concat(
          mods.map((m) => '<option value="' + m + '"' + (m === cur ? ' selected' : '') + '>' + m + '</option>'),
        );
        if (modSel.innerHTML !== opts.join('')) modSel.innerHTML = opts.join('');
      }
      if (!list.length) { box.innerHTML = '<div style="color:#6b7280">（没有符合条件的条目）</div>'; return; }
      box.innerHTML = list.map((r) => {
        const color = r.status === '已退回' ? '#b91c1c' : (r.status === '审核中' ? '#b45309' : '#15803d');
        const modTxt = r.mod ? ('<span style="color:#2563eb;font-weight:600">[' + r.mod + ']</span> ') : '';
        return '<div class="mb-vrow" data-i="' + r.index + '" style="display:flex;align-items:center;gap:6px;' +
          'padding:5px 0;border-bottom:1px solid #eee;font-size:12.5px;flex-wrap:wrap">' +
          '<input type="checkbox" class="mb-vsel" data-i="' + r.index + '" style="margin:0;vertical-align:middle">' +
          '<span style="color:' + color + ';min-width:44px;font-weight:600">' + (r.status || '?') + '</span>' +
          '<span style="color:#6b7280;min-width:30px">' + r.kind + '</span>' +
          '<span style="flex:1;color:#111827;min-width:180px">' + modTxt +
          (r.name || (r.id ? ('#' + r.id) : '(未识别)')) +
          '<span style="color:#9ca3af;font-size:11px"> ' + (r.kindLabel || '') + '</span>' +
          (r.isItem ? '' : '<span style="color:#9ca3af;font-size:11px"> 非资料</span>') + '</span>' +
          '<span style="color:#9ca3af;font-size:11px;min-width:74px">' + (r.time || '') + '</span>' +
          '<button data-act="again" data-i="' + r.index + '" style="padding:3px 8px !important;font-size:12px !important">再编辑</button>' +
          (r.hasRetire ? '<button data-act="retire" data-i="' + r.index + '" style="padding:3px 8px !important;font-size:12px !important;background:#b91c1c !important;border-color:#991b1b !important">撤回</button>' : '') +
          '</div>';
      }).join('');
      box.querySelectorAll('.mb-vrow').forEach((div) => {
        const c = div.querySelector('.mb-vsel');
        const sync = () => { div.classList.toggle('mb-on', !!(c && c.checked)); updateCount(); };
        div.addEventListener('click', (ev) => {
          if (ev.target && ev.target.closest && ev.target.closest('button')) return;
          if (ev.target !== c) { c.checked = !c.checked; ev.preventDefault(); }
          sync();
        });
        if (c) c.addEventListener('change', sync);
        sync();
      });

      box.querySelectorAll('button[data-act]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const r = rows.find((x) => String(x.index) === btn.getAttribute('data-i'));
          if (!r) return;
          if (btn.getAttribute('data-act') === 'again') {
            // 优先点页面自带的「再编辑」；没有就按链接跳；再退化为 /item/edit/<id>/
            if (r._again) { r._again.click(); info('已点击「再编辑」：' + (r.name || r.id)); }
            else if (r.againHref) { location.href = r.againHref; }
            else if (r.id) { location.href = '/item/edit/' + r.id + '/'; }
            else info('这条没有可用的再编辑入口');
          } else {
            if (r._retire) { r._retire.click(); info('已点击「撤回」：' + (r.name || r.id)); }
          }
        });
      });
    }

    document.getElementById('mb-verify-read').addEventListener('click', () => {
      rows = parseVerifyRows();
      const byStatus = {};
      rows.forEach((r) => { byStatus[r.status || '未知'] = (byStatus[r.status || '未知'] || 0) + 1; });
      info('读到 ' + rows.length + ' 条：' + JSON.stringify(byStatus));
      renderRows();
      out('');
    });

    document.getElementById('mb-verify-onlyrej').addEventListener('change', renderRows);

    document.getElementById('mb-verify-all').addEventListener('change', (e) => {
      document.querySelectorAll('.mb-vsel').forEach((c) => { c.checked = e.target.checked; });
      document.querySelectorAll('.mb-vrow').forEach((d) => d.classList.toggle('mb-on', e.target.checked));
      updateCount();
    });

    document.getElementById('mb-verify-selretirable').addEventListener('click', () => {
      // 只勾「当前可见、且能撤回」的行
      let n = 0;
      document.querySelectorAll('.mb-vrow').forEach((div) => {
        const i = div.getAttribute('data-i');
        const r = rows.find((x) => String(x.index) === i);
        const box = div.querySelector('.mb-vsel');
        if (r && r.hasRetire) { box.checked = true; n += 1; } else { box.checked = false; }
      });
      updateCount();
      info('已勾选可撤回 ' + n + ' 条');
    });

      document.getElementById('mb-verify-selnone').addEventListener('click', () => {
        document.querySelectorAll('.mb-vsel').forEach((c) => { c.checked = false; });
        document.querySelectorAll('.mb-vrow').forEach((d) => d.classList.remove('mb-on'));
        updateCount();
        info('已清空勾选');
      });

    document.getElementById('mb-verify-invert').addEventListener('click', () => {
      document.querySelectorAll('.mb-vsel').forEach((c) => { c.checked = !c.checked; });
      document.querySelectorAll('.mb-vrow').forEach((d) => {
        const c = d.querySelector('.mb-vsel'); d.classList.toggle('mb-on', !!(c && c.checked));
      });
      updateCount();
    });

    document.getElementById('mb-verify-modfilter').addEventListener('change', renderRows);

    function updateCount() {
      const n = document.querySelectorAll('.mb-vsel:checked').length;
      const el = document.getElementById('mb-verify-count');
      if (el) el.textContent = '已选 ' + n + ' 条';
    }

    function selectedRows() {
      const ids = [...document.querySelectorAll('.mb-vsel:checked')].map((c) => c.getAttribute('data-i'));
      return rows.filter((r) => ids.indexOf(String(r.index)) >= 0);
    }

    /** 跨同源 iframe 收集 document（MC百科的确认框有时挂在 iframe 里）。 */
    function deepDocs() {
      const docs = [document];
      document.querySelectorAll('iframe').forEach((f) => {
        try { if (f.contentDocument) docs.push(f.contentDocument); } catch (e) { /* 跨域跳过 */ }
      });
      return docs;
    }

    /** 点掉站点的「撤回确认 / 确定要撤回此项提交吗？」弹窗。
     *  实测要点（2026-11-15）：
     *   - 按钮常常不是 <button>，而是 <a>/<div>，并且监听 mousedown/pointerdown，
     *     光调 el.click() 不触发，必须依次派发 pointerdown → mousedown → pointerup → mouseup → click。
     *   - 弹窗可能在 iframe 里，遍历同源 iframe 的 document。
     *   - 兜底：全屏找可见且文字为「确定/确认」的元素（排除我们自己的面板）。
     */
    function fireClick(el) {
      // 逐事件 try：某些环境没有 PointerEvent 构造器，不能因此中断整串事件。
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const opt = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, button: 0, buttons: 1 };
      const seq = [
        ['pointerdown', 'PointerEvent'], ['mousedown', 'MouseEvent'],
        ['pointerup', 'PointerEvent'], ['mouseup', 'MouseEvent'], ['click', 'MouseEvent'],
      ];
      let fired = 0;
      for (const [type, ctorName] of seq) {
        try {
          const Ctor = window[ctorName] || window.MouseEvent;
          el.dispatchEvent(new Ctor(type, opt));
          fired += 1;
        } catch (e) { /* 单个事件失败不影响其余 */ }
      }
      try { if (typeof el.click === 'function') { el.click(); fired += 1; } } catch (e) { /* ignore */ }
      return fired > 0;
    }

    function collectDocs() {
      const docs = [document];
      document.querySelectorAll('iframe').forEach((f) => {
        try { if (f.contentDocument) docs.push(f.contentDocument); } catch (e) { /* 跨域跳过 */ }
      });
      return docs;
    }

    function visible(el) {
      const r = el.getBoundingClientRect();
      if (!(r.width > 2 && r.height > 2)) return false;
      const st = doc3(el).defaultView.getComputedStyle(el);
      return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0;
    }

    function doc3(el) { return el.ownerDocument || document; }

    function findConfirmButton(doc) {
      const panel = doc.getElementById('mb-verify-panel');
      const okText = (t) => /^(确定|确认|是)$/.test(String(t || '').replace(/\s/g, ''));
      // 1) 站点常见 class
      // 控制台实测：站点的确认框是 SweetAlert2 → <button class="swal2-confirm swal2-styled">确定</button>
      const byClass = doc.querySelectorAll('.swal2-container .swal2-confirm, .swal2-confirm, .layui-layer-btn0, .el-button--primary, .btn-primary');
      for (const el of byClass) {
        if (panel && panel.contains(el)) continue;
        if (!visible(el)) continue;
        if (/取消|cancel/i.test(el.innerText || '')) continue;
        return el;
      }
      // 2) 全屏文字兜底
      const all = doc.querySelectorAll('button, a, div, span, input[type=button], input[type=submit]');
      for (const el of all) {
        if (panel && panel.contains(el)) continue;
        if (el.children.length > 2) continue;              // 只要叶子级元素
        const txt = (el.innerText || el.value || '').trim();
        if (!okText(txt)) continue;
        if (!visible(el)) continue;
        return el;
      }
      return null;
    }

    /** 点撤回确认。返回：'confirmed'（点了确认且弹窗消失）| 'stuck'（弹窗在但没点掉）
     *  | 'nodialog'（窗口期内压根没出现弹窗——站点常把撤回做成瞬时完成）
     *  2026-11-17 编辑实测：撤回太快，弹窗一闪就没，旧逻辑等不到 → 全部误判失败。 */
    async function clickRetireConfirm(maxMs) {
      const t0 = Date.now();
      const limit = maxMs || 1200;
      let lastDiag = '';
      let sawDialog = false;
      while (Date.now() - t0 < limit) {
        for (const doc of collectDocs()) {
          const btn = findConfirmButton(doc);
          if (btn) {
            sawDialog = true;
            const ok = fireClick(btn);
            if (ok) {
              await sleep(120);
              const still = doc.querySelector('.swal2-container');
              if (!still) return 'confirmed';
            }
          }
          const dlg = [...doc.querySelectorAll('.layui-layer, [class*="dialog"], [class*="confirm"], [class*="modal"]')]
            .find((el) => /撤回确认|确定要撤回/.test(el.innerText || ''));
          if (dlg) { sawDialog = true; lastDiag = dlg.outerHTML.slice(0, 300); }
        }
        await sleep(50);
      }
      if (lastDiag) info('没点到撤回确认按钮，弹窗结构片段：' + lastDiag);
      return sawDialog ? 'stuck' : 'nodialog';
    }

    /** 撤回是否真的生效：行里出现「已撤回」或「撤回」动作消失 */
    async function retireTookEffect(r, waitMs) {
      const t0 = Date.now();
      const limit = waitMs || 1200;
      while (Date.now() - t0 < limit) {
        const tr = r._tr;
        if (!tr) return true;
        const txt = tr.innerText || '';
        if (/已撤回/.test(txt)) return true;
        const stillRetire = [...tr.querySelectorAll('a,button,span,div')]
          .some((x) => (x.innerText || '').trim() === '撤回');
        if (!stillRetire) return true;
        await sleep(60);
      }
      return false;
    }

    document.getElementById('mb-verify-batchretire').addEventListener('click', async () => {
      const sel = selectedRows().filter((r) => r._retire);
      if (!sel.length) return info('没有选中「可撤回」的条目：先点「全选可撤回」，或直接点行勾选');
      info('开始撤回 ' + sel.length + ' 条…');
      let ok = 0, instant = 0, fail = 0;
      for (let i = 0; i < sel.length; i += 1) {
        const r = sel[i];
        info('撤回 ' + (i + 1) + '/' + sel.length + '：' + (r.name || r.id));
        if (!r._retire) { fail += 1; continue; }
        r._retire.click();
        const state = await clickRetireConfirm(1200);
        let done = state === 'confirmed';
        if (!done) {
          // 弹窗一闪而过（或被站点自动确认）时，用行状态兜底判成功
          done = await retireTookEffect(r, 1500);
          if (done && state === 'nodialog') instant += 1;
        }
        if (done) ok += 1;
        else { fail += 1; info('第 ' + (i + 1) + ' 条状态未确认（' + state + '）：' + (r.name || r.id)); }
        await sleep(150);
      }
      info('撤回完成：成功 ' + ok + ' 条' + (instant ? ('（其中 ' + instant + ' 条无弹窗、按行状态判定）') : '') +
        (fail ? ('，失败 ' + fail + ' 条') : '') + '，页面即将刷新');
      setTimeout(() => location.reload(), 1800);
    });

    document.getElementById('mb-verify-plan').addEventListener('click', () => {
      document.getElementById('mb-verify-planfile').click();
    });

    document.getElementById('mb-verify-planfile').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        try {
          const chk2 = checkJsonFileText(rd.result, f.name);
          if (!chk2.ok) return info(chk2.msg);
          const raw = JSON.parse(rd.result);
          const planItems = raw.items || raw;
          if (!Array.isArray(planItems) || !planItems.length) return info('计划里没有 items');
          if (!rows.length) rows = parseVerifyRows();

          const queue = [];
          const missed = [];
          planItems.forEach((it) => {
            const norm = (s) => String(s || '').replace(/\s+/g, '');
            const nm = norm(it.name);
            const row = rows.find((r) => {
              const rn = norm(r.name);
              if (it.id && /^\d+$/.test(String(it.id)) && String(r.id) === String(it.id) && (!nm || rn === nm)) return true;
              if (!nm || !rn) return false;
              return rn === nm || rn.indexOf(nm) >= 0 || nm.indexOf(rn) >= 0;
            });
            if (!row) { missed.push(it.name || it.id); return; }
            if (!row.id && !row.againHref) { missed.push((it.name || it.id) + '（无入口）'); return; }
            queue.push(Object.assign({}, it, {
              id: row.id,
              kind: row.kind,
              verifyId: row.verifyId,
              targetUrl: row.againHref || '',
            }));
          });
          if (!queue.length) return info('没有匹配到审核列表里的条目：' + missed.join('、'));

          // 逐条算出落地页（新增走 /item/add/<classId>-<verifyId>/）
          const classId = (raw.classId || (location.search.match(/classid=(\d+)/) || [])[1] || '31864');
          queue.forEach((q) => {
            if (!q.targetUrl && q.kind === '新增' && !q.verifyId) {
              q._skipReason = '该行没取到「再编辑」链接或审核项 id，无法定位新增页';
            }
          });

          saveEditPlan({ classId, typeId: raw.typeId || '1', items: queue, index: 0,
                         autoRun: true, paused: false, returnUrl: location.href });
          info('已匹配 ' + queue.length + ' 条' + (missed.length ? '，未匹配 ' + missed.length + ' 条' : '') +
               '；开始自动再编辑…');
          const first = queue[0];
          const url = first._skipReason ? '' : urlOfTask(first, classId);
          if (!url) return info('第一条无法定位：' + (first._skipReason || '缺少 id'));
          setTimeout(() => { location.href = url; }, 700);
        } catch (err) {
          info('导入失败：' + err.message);
          console.error('[批量工具] 审核列表导入计划失败', err);
        }
      };
      rd.readAsText(f, 'utf-8');
    });

    document.getElementById('mb-verify-batchagain').addEventListener('click', () => {
      const sel = selectedRows().filter((r) => r.id || r.againHref);
      if (!sel.length) return info('没有选中条目');
      info('打开 ' + sel.length + ' 个编辑页…');
      sel.slice(0, 12).forEach((r, i) => {
        const u = r.againHref || ('/item/edit/' + r.id + '/');
        setTimeout(() => window.open(u, '_blank'), i * 400);
      });
      if (sel.length > 12) info('只打开了前 12 个（共 ' + sel.length + ' 条）');
    });

    document.getElementById('mb-verify-export').addEventListener('click', () => {
      if (!rows.length) rows = parseVerifyRows();
      const sel = selectedRows().filter((r) => r.id || r.againHref);
      if (!sel.length) return info('先在列表里勾选要导出的条目（可点「全选」）');
      const clean = sel.map((r) => {
        const o = Object.assign({}, r);
        delete o._tr; delete o._again; delete o._retire;
        return o;
      });
      const queue = clean.map((r) => Object.assign({}, r, {
        id: r.id || null, name: r.name || '', kind: r.kind || '',
        verifyId: r.verifyId || null, targetUrl: r.againHref || '',
      }));
      const classId = (location.search.match(/classid=(\d+)/) || [])[1] || '31864';
      saveEditPlan({
        classId, typeId: '1', items: queue, index: 0, mode: 'harvest', harvest: [], rows: clean,
        autoRun: false, paused: false, returnUrl: location.href,
      });
      info('已勾选 ' + queue.length + ' 条，开始抓取源码并合并导出 JSON…');
      setTimeout(() => { location.href = urlOfTask(queue[0], classId); }, 700);
    });

    document.getElementById('mb-verify-diag').addEventListener('click', () => {
      const scope = document.querySelector('.verify-list-list') || document.body;
      const trs = [...scope.querySelectorAll('tr')];
      const lines = ['容器: ' + (scope.className || scope.tagName)];
      lines.push('tr 总数: ' + trs.length + '，其中含资料链接的 tr: ' +
        trs.filter((tr) => tr.querySelector('a[href*="/item/"]')).length);
      lines.push('swiper-slide: ' + scope.querySelectorAll('.swiper-slide').length);
      const allLinks = [...scope.querySelectorAll('a[href]')]
        .filter((a) => /\/item\/(add|edit)\//.test(a.getAttribute('href') || ''));
      lines.push('资料链接数: ' + allLinks.length + '（去重后 ' +
        new Set(allLinks.map((a) => (a.getAttribute('href') || ''))).size + '）');
      const firstTr = trs.find((tr) => tr.querySelector('a[href*="/item/"]'));
      if (firstTr) lines.push('首个数据行 outerHTML(前 700):\n' + firstTr.outerHTML.slice(0, 700));
      lines.push('撤回元素数: ' + [...scope.querySelectorAll('a,button,span')].filter((x) => /撤回/.test((x.innerText || '').trim())).length);
      out(lines.join('\n'));
      console.log('[批量工具][审核列表诊断]\n' + lines.join('\n'));
    });
  }

  // ================= 新增页：队列执行端（退回条目重交，URL 形如 /item/add/31864-809903/） =================

  // ---------- 模组介绍编辑页（/class/edit/<classId>-<subId>/） ----------
  // 模组页的编辑表单与资料页不同：正文编辑器可能一样，但没有 regname/icon 这些字段，
  // 所以这里只复用 setEditorHtml + fillEditMeta，其余一律走「导入 JSON → 填入 → 提交」。
  function initClassEditPanel(classId) {
    if (document.getElementById('mb-class-edit-panel')) return;

    const st = document.createElement('style');
    st.id = 'mb-ce-style';
    st.textContent = [
      '#mb-class-edit-panel{position:fixed !important;right:18px !important;bottom:24px !important;',
      'z-index:2147483647 !important;width:430px !important;pointer-events:auto !important;',
      'background:#ffffff !important;color:#111827 !important;border:2px solid #0f766e !important;',
      'border-radius:10px !important;box-shadow:0 10px 30px rgba(0,0,0,.35) !important;',
      'font-size:13.5px !important;font-family:"Microsoft YaHei",sans-serif !important;overflow:hidden !important;}',
      '#mb-class-edit-panel .mb-hd{padding:9px 12px !important;background:#0f766e !important;',
      'color:#ffffff !important;font-weight:700 !important;font-size:14px !important;}',
      '#mb-class-edit-panel .mb-bd{padding:10px 12px !important;background:#ffffff !important;color:#111827 !important;}',
      '#mb-class-edit-panel #mb-ce-info{color:#111827 !important;font-size:13px !important;line-height:1.5 !important;}',
      '#mb-class-edit-panel button{margin:3px 6px 3px 0 !important;padding:6px 12px !important;',
      'border-radius:6px !important;border:1px solid #0f766e !important;background:#0f766e !important;',
      'color:#ffffff !important;font-size:13px !important;font-weight:600 !important;cursor:pointer !important;}',
      '#mb-class-edit-panel button:hover{background:#115e59 !important;}',
      '#mb-class-edit-panel pre{margin:8px 0 0 !important;padding:8px !important;background:#f3f4f6 !important;',
      'color:#111827 !important;border:1px solid #d1d5db !important;border-radius:6px !important;',
      'max-height:24vh !important;overflow:auto !important;font-size:12px !important;white-space:pre-wrap !important;}',
    ].join('');
    document.head.appendChild(st);

    const panel = document.createElement('div');
    panel.id = 'mb-class-edit-panel';
    panel.innerHTML = '<div class="mb-hd">模组介绍 · 批量编辑 v' + MB_VERSION + '</div><div class="mb-bd">' +
      '<div id="mb-ce-info">载入中…</div>' +
      '<div style="margin:8px 0">' +
      '<button id="mb-ce-fill">填入本页</button>' +
      '<button id="mb-ce-run">填入并提交</button>' +
      '<button id="mb-ce-diag">诊断</button>' +
      '<button id="mb-ce-import">导入 JSON…</button>' +
      '<input type="file" id="mb-ce-file" accept=".json" style="display:none">' +
      '<button id="mb-ce-copy">复制正文</button>' +
      '</div><pre id="mb-ce-out"></pre></div>';
    document.body.appendChild(panel);
    raiseToTopLayer(panel);
    makeCollapsible(panel, '.mb-hd', '.mb-bd', 'ce');

    const info = (s) => { const e = document.getElementById('mb-ce-info'); if (e) e.textContent = s; };
    const out = (s) => { const e = document.getElementById('mb-ce-out'); if (e) e.textContent = s; };

    const KEY = 'mcmod-class-edit-' + classId;
    let row = null;
    try {
      const raw = sessionStorage.getItem(KEY);
      if (raw) row = JSON.parse(raw);
    } catch (e) { /* 忽略 */ }

    function refresh() {
      if (!row) {
        info('当前模组 classId=' + classId + '，还没有载入正文。点「导入 JSON…」选再编辑 JSON。');
        return;
      }
      const h1 = (row.html.match(/\[h1=/g) || []).length;
      const h2 = (row.html.match(/\[h2=/g) || []).length;
      info('classId=' + classId + ' · ' + (row.name || '') + ' · 正文 ' + row.html.length +
           ' 字符（h1×' + h1 + '，h2×' + h2 + '）');
    }

    function pickFromJson(raw) {
      const list = raw.items || raw;
      const arr = Array.isArray(list) ? list : [list];
      const hit = arr.find((x) => String(x.classId || x.id || '') === String(classId)) || arr[0];
      return hit || null;
    }

    document.getElementById('mb-ce-import').addEventListener('click', () => {
      document.getElementById('mb-ce-file').click();
    });

    document.getElementById('mb-ce-file').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        try {
          const raw = JSON.parse(rd.result);
          const hit = pickFromJson(raw);
          if (!hit || hit.html === undefined) return info('这份 JSON 里没有 html 字段');
          row = {
            classId: Number(classId),
            name: hit.name || '',
            html: hit.html,
            editRemark: hit.editRemark || '',
            editNote: hit.editNote || '',
          };
          sessionStorage.setItem(KEY, JSON.stringify(row));
          refresh();
          out('已载入「' + (row.name || classId) + '」，点「填入本页」写入编辑器');
        } catch (err) {
          info('导入失败：' + err.message);
        }
      };
      rd.readAsText(f, 'utf-8');
    });

    function doFill() {
      if (!row) { info('还没载入正文：先点「导入 JSON…」'); return false; }
      const path = setEditorHtml(row.html);
      if (!path) {
        info('没找到正文编辑器。点「诊断」看页面结构；也可以用「复制正文」手动粘贴。');
        return false;
      }
      const hits = fillEditMeta(row);
      out('正文已写入（' + path + '）' + (hits.length ? '；' + hits.join('、') : '；附言/说明未命中'));
      return true;
    }

    document.getElementById('mb-ce-fill').addEventListener('click', () => { doFill(); });

    document.getElementById('mb-ce-run').addEventListener('click', async () => {
      if (!doFill()) return;
      info('正在提交…');
      const btn = findSubmitButton();
      if (!btn) return info('找不到提交按钮，请手动提交');
      btn.click();
      await sleep(2600);
      const ok = findConfirmAny();
      if (!ok) return info('没等到确认按钮，请手动点确认');
      ok.click();
      info('已点确认「' + (ok.innerText || '').trim().slice(0, 8) + '」');
    });

    document.getElementById('mb-ce-diag').addEventListener('click', () => {
      const cms = document.querySelectorAll('.CodeMirror').length;
      const ue = !!document.querySelector('#ueditor_0');
      const taSrc = !!document.querySelector('textarea.edui-sourcearea, .edui-sourcearea textarea, textarea[id*="source"]');
      const r = findByLabel('改动附言');
      const n = findByLabel('改动说明');
      out('CodeMirror: ' + cms + ' 个' +
          '\nUEditor iframe: ' + (ue ? '有' : '无') +
          '\n源码 textarea: ' + (taSrc ? '有' : '无') +
          '\n改动附言字段: ' + (r ? r.how : '未找到') +
          '\n改动说明字段: ' + (n ? n.how : '未找到') +
          '\n提交按钮: ' + (findSubmitButton() ? '找到' : '未找到') +
          '\n页面 URL: ' + location.pathname);
    });

    document.getElementById('mb-ce-copy').addEventListener('click', async () => {
      if (!row) return info('还没载入正文');
      try {
        await navigator.clipboard.writeText(row.html);
        info('正文已复制到剪贴板，粘贴到「源代码编辑器」即可');
      } catch (e) {
        out(row.html.slice(0, 3000));
        info('复制失败，正文已显示在下方（最多 3000 字）');
      }
    });

    refresh();
  }

  // ================= 模组新增页（/class/add/） =================

  function initClassAddPanel() {
    if (document.getElementById('mb-class-add-panel')) return;

    const st = document.createElement('style');
    st.id = 'mb-ca-style';
    st.textContent = [
      '#mb-class-add-panel{position:fixed !important;right:18px !important;top:96px !important;z-index:2147483647 !important;',
      'width:460px !important;pointer-events:auto !important;background:#ffffff !important;color:#111827 !important;',
      'border:2px solid #2563eb !important;border-radius:10px !important;box-shadow:0 10px 30px rgba(0,0,0,.35) !important;',
      'font-size:13.5px !important;font-family:"Microsoft YaHei",sans-serif !important;overflow:hidden !important;}',
      '#mb-class-add-panel *{box-sizing:border-box !important;font-family:inherit !important}',
      '#mb-class-add-panel .mb-hd{padding:9px 12px !important;background:#2563eb !important;color:#fff !important;',
      'font-weight:700 !important;font-size:14px !important;cursor:pointer !important;}',
      '#mb-class-add-panel .mb-bd{padding:10px 12px !important;background:#ffffff !important;color:#111827 !important;max-height:72vh !important;overflow:auto !important;}',
      '#mb-class-add-panel .mb-note{margin:0 0 8px !important;padding:6px 8px !important;background:#fff7ed !important;color:#9a3412 !important;',
      'border:1px solid #fed7aa !important;border-radius:6px !important;font-size:12px !important;line-height:1.5 !important;}',
      '#mb-class-add-panel input[type=file],#mb-class-add-panel select{width:100% !important;margin-bottom:8px !important;}',
      '#mb-class-add-panel button{margin:3px 6px 3px 0 !important;padding:6px 12px !important;border-radius:6px !important;',
      'border:1px solid #1d4ed8 !important;background:#2563eb !important;color:#ffffff !important;font-size:13px !important;',
      'font-weight:600 !important;cursor:pointer !important;}',
      '#mb-class-add-panel button:hover{background:#1d4ed8 !important;}',
      '#mb-class-add-panel #mb-ca-info{font-size:13px !important;color:#1d4ed8 !important;margin-bottom:6px !important;line-height:1.5 !important;}',
      '#mb-class-add-panel #mb-ca-out{margin:8px 0 0 !important;padding:8px !important;background:#f3f4f6 !important;color:#111827 !important;',
      'border:1px solid #d1d5db !important;border-radius:6px !important;max-height:24vh !important;overflow:auto !important;',
      'font-size:12px !important;white-space:pre-wrap !important;}',
    ].join('');
    document.head.appendChild(st);

    const panel = document.createElement('div');
    panel.id = 'mb-class-add-panel';
    panel.innerHTML =
      '<div class="mb-hd">模组新增 · 批量 v' + MB_VERSION + '</div>' +
      '<div class="mb-bd">' +
      '<div id="mb-ca-info">先选择 JSON 数据文件</div>' +
      '<div class="mb-note">数据约定：name 必填（有中文用中文名，ename 填英文；无中文则用英文名）；modid 有则填。⚠ 提交前请手动补充：模组作者/开发团队、许可协议（新建条件组），模组关系按需手动添加；提交成功后页面可能跳转。</div>' +
      '<input type="file" id="mb-ca-file" accept=".json">' +
      '<select id="mb-ca-pick"></select>' +
      '<div>' +
      '<button id="mb-ca-fill">只填充（不提交）</button>' +
      '<button id="mb-ca-run">填入并提交</button>' +
      '<button id="mb-ca-batch">开始批量</button>' +
      '<button id="mb-ca-stop">暂停</button>' +
      '<button id="mb-ca-reset">重置</button>' +
      '<button id="mb-ca-diag">诊断字段</button>' +
      '</div>' +
      '<pre id="mb-ca-out"></pre>' +
      '</div>';
    document.body.appendChild(panel);
    raiseToTopLayer(panel);
    makeCollapsible(panel, '.mb-hd', '.mb-bd', 'classadd');

    const info = (s) => { const e = document.getElementById('mb-ca-info'); if (e) e.textContent = s; };
    const out = (s) => { const e = document.getElementById('mb-ca-out'); if (e) e.textContent = s; };
    const clog = (msg) => {
      const e = document.getElementById('mb-ca-out');
      if (e) { e.textContent += (e.textContent ? '\n' : '') + msg; e.scrollTop = e.scrollHeight; }
      console.log('[模组新增] ' + msg);
    };

    const STATE_KEY = 'mcmod-class-add-state';
    function loadCaState() {
      try {
        const s = JSON.parse(localStorage.getItem(STATE_KEY) || 'null');
        if (s && Array.isArray(s.done)) return s;
      } catch (e) { /* 忽略 */ }
      return { done: [] };
    }
    function saveCaState() { localStorage.setItem(STATE_KEY, JSON.stringify(state)); }
    let state = loadCaState();
    let items = [];
    let running = false;

    const raw = (s) => String(s == null ? '' : s).trim();
    const clean = (s) => raw(s).replace(/\s+/g, ' ');
    function toList(v) {
      if (Array.isArray(v)) return v.map((x) => raw(x)).filter(Boolean);
      if (v === undefined || v === null || v === '') return [];
      return String(v).split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
    }

    const CAT = (id) => document.querySelector('[data-multi-name="class-data"][data-multi-id="' + id + '"]');
    const CORE_IDS = { 1: '科技', 2: '魔法', 3: '冒险', 4: '农业', 5: '装饰', 23: '实用', 24: '辅助', 21: '魔改', 7: 'LIB' };
    const API_IDS = { 1: 'Forge', 2: 'Fabric', 3: 'Rift', 4: 'LiteLoader', 5: '数据包', 6: '命令方块', 7: '文件覆盖', 8: '行为包', 9: 'Sandbox', 10: '其他', 11: 'Quilt', 13: 'NeoForge', 14: 'NilLoader', 15: 'Cleanroom', 16: '内容包', 17: 'JavaAgent' };
    const MODE_IDS = { 0: '待考证', 1: '需装', 2: '可选', 3: '无效' };
    const STATUS_IDS = { 0: '不确定', 1: '活跃', 2: '半弃坑', 3: '停更' };
    const SOURCE_IDS = { 0: '不显示', 1: '开源', 2: '闭源' };

    function pickId(v, map) {
      const s = clean(v).toLowerCase();
      if (!s) return null;
      for (const [id, name] of Object.entries(map)) {
        if (String(id) === s || String(name).toLowerCase() === s) return String(id);
      }
      return null;
    }
    function pickPlatform(v) {
      const s = clean(v).toLowerCase();
      if (/^(1|java|java版|java edition)$/.test(s)) return '1';
      if (/^(2|bedrock|基岩|基岩版|bedrock edition)$/.test(s)) return '2';
      return null;
    }
    function pickMode(v) {
      const s = clean(v).toLowerCase();
      if (!s) return null;
      if (MODE_IDS[s] !== undefined) return s;
      const hit = Object.entries(MODE_IDS).find(([, n]) => n.toLowerCase() === s);
      if (hit) return hit[0];
      if (s === 'required') return '1';
      if (s === 'optional') return '2';
      if (s === 'none' || s === 'invalid' || s === 'disabled') return '3';
      return null;
    }
    function pickByMap(v, map, aliases) {
      const s = clean(v).toLowerCase();
      if (!s) return null;
      if (map[s] !== undefined) return s;
      const hit = Object.entries(map).find(([, n]) => n.toLowerCase() === s);
      if (hit) return hit[0];
      if (aliases && aliases[s] !== undefined) return aliases[s];
      return null;
    }

    function setCheckbox(el, want) {
      if (!el) return false;
      if (el.checked !== !!want) el.click();
      return true;
    }
    function setRadio(name, val) {
      if (val === null || val === undefined) return false;
      const el = document.querySelector('input[type="radio"][name="' + name + '"][value="' + String(val) + '"]');
      if (!el) return false;
      if (!el.checked) el.click();
      return true;
    }
    function setSelect(sel, target) {
      if (!sel || target === undefined || target === null || target === '') return false;
      if (sel.tagName !== 'SELECT') {
        const inner = sel.querySelector && sel.querySelector('select');
        if (inner) sel = inner;
      }
      const t = clean(target).toLowerCase();
      let opt = [...sel.options].find((o) => clean(o.value).toLowerCase() === t || clean(o.textContent).toLowerCase() === t);
      if (!opt) opt = [...sel.options].find((o) => clean(o.textContent).toLowerCase().includes(t));
      if (!opt) return false;
      const val = opt.value;
      const key = 'mbs' + Math.random().toString(36).slice(2);
      sel.setAttribute('data-mb-key', key);
      try {
        if (window.jQuery && window.jQuery.fn && window.jQuery.fn.selectpicker) {
          window.jQuery(sel).selectpicker('val', val);
          window.jQuery(sel).trigger('change');
          sel.removeAttribute('data-mb-key');
          return true;
        }
      } catch (e) { /* 走页面主世界桥接 */ }
      setVal(sel, val);
      pageCall('select', { key, val }).then(() => sel.removeAttribute('data-mb-key'));
      return true;
    }
    function setTags(el, values) {
      if (!el) return;
      const arr = toList(values);
      const jq = window.jQuery;
      if (jq && typeof jq(el).tagsinput === 'function') {
        try {
          jq(el).tagsinput('removeAll');
          arr.forEach((v) => jq(el).tagsinput('add', v));
          return;
        } catch (e) { /* 走下面的兜底 */ }
      }
      clearOrSet(el, arr.join(','));
      const key = 'mbt' + Math.random().toString(36).slice(2);
      el.setAttribute('data-mb-key', key);
      pageCall('tags', { key, vals: arr }).then(() => el.removeAttribute('data-mb-key'));
    }

    function findCategoryAnchors() {
      return [...document.querySelectorAll('.common-class-category li a[data-multi-id="category"]')];
    }
    function resolveCategoryTarget(target, typeFilter) {
      const anchors = findCategoryAnchors();
      const t = clean(target);
      if (!t) return null;
      const ts = t.toLowerCase();
      if (/^\d+,\d+$/.test(t)) return anchors.find((a) => a.getAttribute('data-multi-value') === t) || null;
      if (/^\d+$/.test(t)) {
        return anchors.find((a) => (typeFilter === undefined || a.getAttribute('data-category-type') === String(typeFilter)) &&
          a.getAttribute('data-category-id') === t) || null;
      }
      for (const [id, name] of Object.entries(CORE_IDS)) {
        if (name.toLowerCase() === ts && (typeFilter === undefined || typeFilter === 0)) {
          return anchors.find((a) => a.getAttribute('data-category-type') === '0' && a.getAttribute('data-category-id') === id) || null;
        }
      }
      return anchors.find((a) => a.getAttribute('data-category-type') === '1' && clean(a.textContent).toLowerCase() === ts)
        || anchors.find((a) => a.getAttribute('data-category-type') === '1' && clean(a.textContent).toLowerCase().includes(ts))
        || null;
    }
    function applyCategories(it) {
      const anchors = findCategoryAnchors();
      if (!anchors.length) return { core: [], elems: [] };
      const coreRaw = toList(it.coreElements !== undefined ? it.coreElements : (it.core !== undefined ? it.core : it.coreElement));
      const elRaw = toList(it.elements !== undefined ? it.elements : (it.modElements !== undefined ? it.modElements : it.elementsList));
      const cats = Array.isArray(it.categories) ? it.categories : (it.categories ? [it.categories] : []);
      cats.forEach((c) => {
        if (c && typeof c === 'object') {
          let val = c.value;
          if (!val && c.id !== undefined) val = (c.type !== undefined ? c.type : (c.core ? 1 : 0)) + ',' + c.id;
          if (!val) return;
          if (String(val).startsWith('1,')) coreRaw.push(val); else elRaw.push(val);
          return;
        }
        const s = clean(c);
        if (/^\d+,\d+$/.test(s)) {
          if (s.startsWith('1,')) coreRaw.push(s); else elRaw.push(s);
        } else {
          const a = resolveCategoryTarget(s);
          if (a && a.getAttribute('data-category-type') === '0') coreRaw.push(s);
          else if (a) elRaw.push(s);
        }
      });
      const coreSet = new Set();
      coreRaw.forEach((x) => { const a = resolveCategoryTarget(x, 0); if (a) coreSet.add(a.getAttribute('data-multi-value')); });
      const elSet = new Set();
      elRaw.forEach((x) => { const a = resolveCategoryTarget(x, 1); if (a) elSet.add(a.getAttribute('data-multi-value')); });
      const coreVals = [...coreSet];
      if (coreVals.length > 1) clog('⚠ 核心元素只能选一个，取第一个：' + coreVals[0]);
      const keep = new Set((coreVals.length ? [coreVals[0]] : []).concat([...elSet]));
      anchors.forEach((a) => {
        if (a.getAttribute('data-category-selected') === 'true' && !keep.has(a.getAttribute('data-multi-value'))) a.click();
      });
      anchors.forEach((a) => {
        if (keep.has(a.getAttribute('data-multi-value')) && a.getAttribute('data-category-selected') !== 'true') a.click();
      });
      return { core: coreVals.slice(0, 1), elems: [...elSet] };
    }

    async function fillLinks(linksRaw) {
      const rowsToClear = [...document.querySelectorAll('.link-list li.link-row')];
      rowsToClear.forEach((row) => {
        const x = row.querySelector('.link-remove');
        if (x) x.click(); else row.remove();
      });
      if (rowsToClear.length) await sleep(120);
      let arr = [];
      if (Array.isArray(linksRaw)) arr = linksRaw;
      else if (linksRaw && typeof linksRaw === 'object') {
        if (Array.isArray(linksRaw.items)) arr = linksRaw.items;
        else arr = Object.values(linksRaw);
      }
      if (!arr.length) return;
      for (const l of arr) {
        if (!l || typeof l !== 'object') continue;
        const addBtn = document.querySelector('.link-list .link-add') || document.querySelector('.link-add');
        if (!addBtn) { clog('⚠ 未找到 [新建链接]'); break; }
        addBtn.click();
        await sleep(100);
        const rows = [...document.querySelectorAll('.link-list li.link-row')];
        const row = rows[rows.length - 1];
        if (!row) break;
        const title = raw(l.title !== undefined ? l.title : (l.type !== undefined ? l.type : (l.platform !== undefined ? l.platform : l.name)));
        const href = raw(l.href !== undefined ? l.href : (l.url !== undefined ? l.url : l.link));
        const text = raw(l.text !== undefined ? l.text : (l.remark !== undefined ? l.remark : (l.note || '')));
        const custom = raw(l.custom !== undefined ? l.custom : '');
        const sel = row.querySelector('select.link-head-select') || row.querySelector('.link-head-select');
        if (title) {
          if (!setSelect(sel, title)) clog('⚠ 链接平台未匹配：' + title);
          if (custom) { const ci = row.querySelector('.link-head-custom'); if (ci) setVal(ci, custom); }
        } else if (href) {
          setSelect(sel, '官方');
        }
        if (href) setVal(row.querySelector('.link-text-href'), href);
        if (text) setVal(row.querySelector('.link-text-text'), text);
      }
      await sleep(120);
    }

    async function setClassContent(html) {
      const cb = document.querySelector('#settings-mcmodder-option-html');
      if (cb && !cb.checked) {
        const lab = document.querySelector('label[for="settings-mcmodder-option-html"]');
        if (lab) { lab.click(); await sleep(400); }
      }
      const val = html == null ? '' : String(html);
      // 扩展环境在隔离世界，CodeMirror/editor 都得在主世界操作
      const cmNow = document.querySelector('#mcmodder-htmleditor .CodeMirror');
      if (cmNow && cmNow.CodeMirror) {
        cmNow.CodeMirror.setValue(val);
        try { if (window.editor && typeof window.editor.setContent === 'function') window.editor.setContent(val); } catch (e) { /* 忽略 */ }
        return 'CodeMirror(源代码编辑器)';
      }
      const got = await pageCall('content', { val });
      if (got) return got + (/(^|,)cm(,|$)/.test(got) ? '(源代码编辑器)' : '');
      try { if (window.editor && typeof window.editor.setContent === 'function') window.editor.setContent(val); } catch (e) { /* 忽略 */ }
      const p = setEditorHtml(val);
      return p || 'UEditor';
    }

    async function fillClassOne(it) {
      const name = raw(it.name);
      if (!name) throw new Error('name 为空');

      clearOrSet(CAT('name'), name);
      clearOrSet(CAT('ename'), raw(it.ename));
      clearOrSet(CAT('sname'), raw(it.sname));
      clearOrSet(CAT('intro'), raw(it.intro));
      setTags(CAT('modid'), it.modid);
      setTags(CAT('tags'), it.tags);
      setTags(CAT('keys'), it.keys);
      setTags(CAT('cfprojectid'), it.cfprojectid !== undefined ? it.cfprojectid : it.cfId);
      setTags(CAT('mrprojectid'), it.mrprojectid !== undefined ? it.mrprojectid : it.mrId);
      clearOrSet(CAT('remark'), raw(it.remark));
      const rt = document.querySelector('#mcmodder-textarea-remark');
      if (rt) clearOrSet(rt, raw(it.remark));
      clog('已填名称/英文名/简介/MODID等文本字段');

      const cats = applyCategories(it);
      clog('分类：核心=' + (cats.core.join(',') || '未匹配') + '；元素=' + (cats.elems.join(',') || '无'));
      await sleep(150);

      const platWanted = new Set(toList(it.platform !== undefined ? it.platform : it.platforms).map(pickPlatform).filter(Boolean));
      document.querySelectorAll('input[data-multi-id="platform"]').forEach((cb) => setCheckbox(cb, platWanted.has(cb.value)));
      if (!platWanted.size) clog('⚠ 支持平台未提供');

      const apiRaw = it.api !== undefined ? it.api : (it.apis !== undefined ? it.apis : it.loaders);
      const apiWanted = new Set(toList(apiRaw).map((v) => pickId(v, API_IDS)).filter(Boolean));
      document.querySelectorAll('input[data-multi-id="api"]').forEach((cb) => setCheckbox(cb, apiWanted.has(cb.value)));
      if (!apiWanted.size) clog('⚠ 运作方式（加载器）未提供');
      await sleep(600);

      const mcSpec = it.mcversions !== undefined ? it.mcversions
        : (it.mcVersions !== undefined ? it.mcVersions
        : (it.versions !== undefined ? it.versions : it.mcversion));
      function versionsFor(id) {
        if (mcSpec == null) return [];
        if (Array.isArray(mcSpec)) return mcSpec;
        if (typeof mcSpec === 'object') {
          const cands = [id, API_IDS[id], API_IDS[id] && API_IDS[id].toLowerCase()];
          for (const k of cands) {
            if (k === undefined) continue;
            if (mcSpec[k] !== undefined) return toList(mcSpec[k]);
            const hit = Object.keys(mcSpec).find((k2) => k2.toLowerCase() === String(k).toLowerCase());
            if (hit) return toList(mcSpec[hit]);
          }
        }
        return [];
      }
      const missing = [];
      for (const id of Object.keys(API_IDS)) {
        const group = document.querySelector('#mcversion-group-' + id);
        if (!group) continue;
        const vlist = apiWanted.has(id) ? versionsFor(id) : [];
        const wantedRaw = new Set(vlist.map((v) => clean(v).toLowerCase()));
        const cbs = [...group.querySelectorAll('input[data-multi-id="mcversion"]')];
        let any = false;
        cbs.forEach((cb) => {
          const label = cb.id ? document.querySelector('label[for="' + cb.id + '"]') : null;
          const lt = clean(label ? label.textContent : '').toLowerCase();
          const want = wantedRaw.has(String(cb.value).toLowerCase()) || wantedRaw.has(lt);
          setCheckbox(cb, want);
          if (want && cb.checked) any = true;
        });
        if (apiWanted.has(id) && vlist.length && !any) missing.push(API_IDS[id] + '[' + vlist.join('/') + ']');
      }
      if (apiWanted.size && missing.length) clog('⚠ 以下加载器的版本未命中：' + missing.join('、'));
      await sleep(150);

      const env = (it.runEnv && typeof it.runEnv === 'object') ? it.runEnv
        : (it.mode && typeof it.mode === 'object' ? it.mode
        : (it.env && typeof it.env === 'object' ? it.env : {}));
      const client = pickMode(it.mode1 !== undefined ? it.mode1
        : (it.clientMode !== undefined ? it.clientMode
        : (it.client !== undefined ? it.client : (env.client !== undefined ? env.client : env.clientMode))));
      const server = pickMode(it.mode2 !== undefined ? it.mode2
        : (it.serverMode !== undefined ? it.serverMode
        : (it.server !== undefined ? it.server : (env.server !== undefined ? env.server : env.serverMode))));
      setRadio('class-mode-1', client === null ? '0' : client);
      setRadio('class-mode-2', server === null ? '0' : server);

      const stVal = pickByMap(it.status, STATUS_IDS);
      setRadio('class-status', stVal === null ? '0' : stVal);
      const srcVal = pickByMap(it.source, SOURCE_IDS, { open: '1', closed: '2', none: '0' });
      setRadio('class-source', srcVal === null ? '0' : srcVal);

      const act = document.querySelector('select[data-multi-id="activity"]');
      if (act) {
        if (raw(it.activity)) {
          if (!setSelect(act, it.activity)) clog('⚠ 活动未匹配：' + it.activity);
        } else {
          try {
            if (window.jQuery && window.jQuery.fn && window.jQuery.fn.selectpicker) window.jQuery(act).selectpicker('val', '');
            else setVal(act, '');
          } catch (e) { setVal(act, ''); }
        }
      }

      const cover = it.cover !== undefined ? it.cover : it.coverData;
      const coverEl = document.querySelector('#class-cover');
      if (coverEl) {
        if (cover) setVal(coverEl, cover); else clearOrSet(coverEl, '');
      }

      await fillLinks(it.links !== undefined ? it.links : (it.link !== undefined ? it.link : null));

      if (it.html !== undefined || it.content !== undefined) {
        const html = it.html !== undefined ? it.html : it.content;
        const path = await setClassContent(html);
        clog('正文写入：' + (path || '未找到编辑器'));
      }
      await sleep(300);
      clog('填充完成：' + name);
      return true;
    }

    async function submitClassOne() {
      if (!confirm('提交前请确认已手动添加：\n· 模组作者/开发团队\n· 许可协议（新建条件组）\n· 模组关系（如需）\n\n继续提交？')) {
        clog('已取消提交');
        return false;
      }
      const btn = document.querySelector('#edit-submit-button');
      if (!btn) { clog('找不到提交按钮'); return false; }
      btn.click();
      await sleep(2600);
      const ok = findConfirm() || findConfirmAny();
      if (!ok) { clog('没等到确认弹窗（可能被校验拦住，请看页面提示）'); return false; }
      ok.click();
      await sleep(4200);
      return /提交成功|成功提交/.test(document.body.innerText);
    }

    async function runClassBatch() {
      if (running) return;
      if (!items.length) { clog('先选择数据文件'); return; }
      running = true;
      for (let i = 0; i < items.length; i += 1) {
        if (!running) { clog('已暂停'); break; }
        const it = items[i];
        const key = raw(it.name);
        if (!it.force && state.done.indexOf(key) >= 0) { clog('跳过（本机已提交）' + key); continue; }
        clog('▶ ' + (i + 1) + '/' + items.length + ' ' + key);
        try {
          await fillClassOne(it);
          if (it.fillOnly) { clog('（fillOnly：只填充不提交）'); continue; }
          const ok = await submitClassOne();
          if (ok) {
            state.done.push(key);
            saveCaState();
            clog('✔ 已提交 ' + key);
            await sleep(500);
          } else {
            clog('✖ 未确认提交，停止批量');
            break;
          }
        } catch (e) {
          clog('异常：' + e.message);
          break;
        }
      }
      running = false;
    }

    document.getElementById('mb-ca-file').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        try {
          const chk = checkJsonFileText(rd.result, f.name);
          if (!chk.ok) return clog(chk.msg);
          const obj = JSON.parse(rd.result);
          const arr = Array.isArray(obj) ? obj : (Array.isArray(obj.items) ? obj.items : null);
          if (!arr) throw new Error('顶层必须是数组（或 {items:[...]}）');
          items = arr;
          const pick = document.getElementById('mb-ca-pick');
          pick.innerHTML = '';
          items.forEach((it, i) => {
            const op = document.createElement('option');
            op.value = String(i);
            op.textContent = (raw(it.name) || ('#' + i)) + (raw(it.ename) ? ' / ' + raw(it.ename) : '');
            pick.appendChild(op);
          });
          clog('已载入 ' + items.length + ' 条');
          info('共 ' + items.length + ' 条，当前：' + (raw(items[0] && items[0].name) || '') + '；提交前请补作者/许可协议');
        } catch (err) { clog('载入失败：' + err.message); }
      };
      rd.readAsText(f, 'utf-8');
    });

    document.getElementById('mb-ca-fill').addEventListener('click', async () => {
      if (!items.length) return clog('先选择数据文件');
      const pick = document.getElementById('mb-ca-pick');
      const it = items[Number(pick.value || 0)];
      if (!it) return clog('没选到条目');
      clog('只填充：' + (raw(it.name) || ''));
      try {
        await fillClassOne(it);
        clog('已填充，请人工检查（作者/许可协议）后点页面提交按钮。');
      } catch (err) { clog('填充失败：' + err.message); }
    });

    document.getElementById('mb-ca-run').addEventListener('click', async () => {
      if (!items.length) return clog('先选择数据文件');
      const pick = document.getElementById('mb-ca-pick');
      const it = items[Number(pick.value || 0)];
      if (!it) return clog('没选到条目');
      try {
        await fillClassOne(it);
        clog('正在提交…');
        const ok = await submitClassOne();
        if (ok) { state.done.push(raw(it.name)); saveCaState(); clog('✔ 已提交'); }
        else clog('未确认提交，请看页面提示');
      } catch (err) { clog('失败：' + err.message); }
    });

    document.getElementById('mb-ca-batch').addEventListener('click', () => { runClassBatch(); });
    document.getElementById('mb-ca-stop').addEventListener('click', () => { running = false; clog('已请求暂停'); });
    document.getElementById('mb-ca-reset').addEventListener('click', () => {
      if (!confirm('清空本机「已提交」记录？（站点上的内容不受影响）')) return;
      state = { done: [] };
      saveCaState();
      clog('进度已重置');
    });
    document.getElementById('mb-ca-diag').addEventListener('click', () => {
      const n = (sel) => document.querySelectorAll(sel).length;
      const lines = [
        'location: ' + location.href,
        'class-data 字段: ' + n('[data-multi-name="class-data"][data-multi-id]'),
        '核心元素节点: ' + n('.common-class-category a[data-category-type="0"]') + '，已选: ' + n('.common-class-category a[data-category-type="0"][data-category-selected="true"]'),
        '平台 checkbox: ' + n('input[data-multi-id="platform"]') + '，加载器: ' + n('input[data-multi-id="api"]'),
        'MC 版本 checkbox: ' + n('input[data-multi-id="mcversion"]') + '，版本组: ' + n('#mcversion-frame fieldset'),
        '链接行: ' + n('.link-list li.link-row'),
        '源代码编辑器: ' + (document.querySelector('#mcmodder-htmleditor .CodeMirror') ? '有' : '无') + '；UEditor: ' + (document.querySelector('#ueditor_0') ? '有' : '无'),
        '提交按钮: ' + (document.querySelector('#edit-submit-button') ? '有' : '无'),
      ];
      out(lines.join('\n'));
      console.log('[模组新增][字段诊断]\n' + lines.join('\n'));
    });

    info('模组新增批量工具已就绪（v' + MB_VERSION + '）。先选择 JSON 数据文件。');
  }

  function initAddQueueRunner(verifyId) {
    if (document.getElementById('mb-addq-panel')) return;
    const plan = loadEditPlan();
    if (!plan || !plan.items || !plan.items[plan.index]) return;
    const item = plan.items[plan.index];

    const st = document.createElement('style');
    st.textContent = [
      '#mb-addq-panel{position:fixed !important;right:18px !important;bottom:24px !important;z-index:2147483647 !important;',
      'width:380px !important;background:#fff !important;color:#111827 !important;border:2px solid #0ea5e9 !important;',
      'border-radius:10px !important;box-shadow:0 10px 30px rgba(0,0,0,.35) !important;font-size:13.5px !important;',
      'font-family:"Microsoft YaHei",sans-serif !important;pointer-events:auto !important;overflow:hidden !important;}',
      '#mb-addq-panel .hd{padding:9px 12px !important;background:#0ea5e9 !important;color:#fff !important;font-weight:700 !important;}',
      '#mb-addq-panel .bd{padding:10px 12px !important;}',
      '#mb-addq-panel button{margin:3px 6px 3px 0 !important;padding:6px 12px !important;border-radius:6px !important;',
      'border:1px solid #0284c7 !important;background:#0ea5e9 !important;color:#fff !important;font-weight:600 !important;cursor:pointer !important;}',
      '#mb-addq-panel pre{margin:8px 0 0 !important;padding:8px !important;background:#f3f4f6 !important;color:#111827 !important;',
      'border:1px solid #d1d5db !important;border-radius:6px !important;max-height:22vh !important;overflow:auto !important;',
      'font-size:12px !important;white-space:pre-wrap !important;}',
    ].join('');
    document.head.appendChild(st);

    const panel = document.createElement('div');
    panel.id = 'mb-addq-panel';
    panel.innerHTML = '<div class="hd">新增页队列 · v' + MB_VERSION + '</div><div class="bd">' +
      '<div id="mb-addq-info"></div>' +
      '<div style="margin:8px 0"><button id="mb-addq-run">执行本条</button>' +
      '<button id="mb-addq-skip">跳过</button><button id="mb-addq-clear">清空队列</button></div>' +
      '<pre id="mb-addq-out"></pre></div>';
    document.body.appendChild(panel);
    raiseToTopLayer(panel);
    makeCollapsible(panel, '.hd', '.bd', 'addq');

    const info = (s) => { document.getElementById('mb-addq-info').textContent = s; };
    const out = (s) => { document.getElementById('mb-addq-out').textContent = s; };

    info('第 ' + (plan.index + 1) + '/' + plan.items.length + ' 条：' + (item.name || item.regname || item.id) +
         '（审核项 ' + verifyId + '）');
    out('将写入的字段：' + Object.keys(item).filter((k) => ['id', 'kind', 'verifyId', 'targetUrl', '_tr'].indexOf(k) < 0).join(', '));

    async function advanceAdd() {
      await suppressLeaveTip();
      plan.index += 1;
      saveEditPlan(plan);
      if (plan.index >= plan.items.length) {
        const back = plan.returnUrl || '';
        clearEditPlan();
        info('队列完成，共 ' + plan.items.length + ' 条');
        if (back) setTimeout(() => { location.href = back; }, 1200);
        return;
      }
      const nxt = plan.items[plan.index];
      setTimeout(() => { location.href = urlOfTask(nxt, plan.classId); }, 900);
    }

    async function advanceAddHarvest() {
      await suppressLeaveTip();
      plan.index += 1;
      saveEditPlan(plan);
      if (plan.index >= plan.items.length) {
        const n = finishSourceHarvest(plan);
        info('源码抓取完成，共 ' + n + ' 条；JSON 已下载');
        return;
      }
      const nxt = plan.items[plan.index];
      setTimeout(() => { location.href = urlOfTask(nxt, plan.classId); }, 900);
    }

    async function harvestAddOne() {
      info('抓取源码：' + (item.name || item.regname || item.verifyId));
      try {
        const ed = await readEditorSourceNow(15000);
        plan.harvest = plan.harvest || [];
        plan.harvest.push(makeHarvestRecord(item, ed));
        saveEditPlan(plan);
        info('已抓取 ' + (item.name || item.verifyId) + ' 源码（' + (ed.path || '未找到编辑器') +
             '，' + ((ed.html || '').length) + ' 字）');
      } catch (err) {
        plan.harvest = plan.harvest || [];
        const rec = makeHarvestRecord(item, null);
        rec.error = String(err);
        plan.harvest.push(rec);
        saveEditPlan(plan);
        info('抓取失败：' + (item.name || item.verifyId) + '：' + err.message);
      }
      setTimeout(advanceAddHarvest, 500);
    }

    async function runOne() {
      try {
        if (item.contentOnly) { await runContentOnly(); return; }
        info('正在填写…');
        const it = Object.assign({}, item);
        if (!it.remark && it.editRemark) it.remark = it.editRemark;   // 附言字段兼容
        await fillOne(it);
        info('已填写，正在提交…');
        const btn = findSubmitButton();
        if (!btn) { info('找不到提交按钮'); return; }
        btn.click();
        await sleep(2400);
        const ok = findConfirmAny();
        if (!ok) { info('点了提交但没等到确认按钮，请手动确认'); return; }
        ok.click();
        info('已提交，跳下一条…');
        await sleep(2400);
        advanceAdd();
      } catch (err) {
        info('执行失败：' + err.message);
        console.error('[批量工具] 新增页队列执行失败', err);
      }
    }

    async function runContentOnly() {
      info('正在按正文重编辑：' + (item.name || item.regname || item.id || ''));
      try {
        const wait = await readEditorSourceNow(12000);
        const cur = wait.html || '';
        if (item.html && cur && sourceKey(cur) === sourceKey(item.html)) {
          info('本页正文已是目标内容，自动跳过：' + (item.name || ''));
          await advanceAdd();
          return;
        }
        const path = await setSourceContent(item.html || '');
        const rm = item.remark || item.editRemark || '';
        if (rm) {
          const hid = document.querySelector('[data-multi-id="remark"]');
          if (hid) setVal(hid, rm);
          const ta = document.querySelector('#mcmodder-textarea-remark');
          if (ta) setVal(ta, rm);
        }
        await sleep(500);
        info('正文已写入（' + path + '），正在提交…');
        const btn = findSubmitButton();
        if (!btn) { info('找不到提交按钮'); return; }
        btn.click();
        await sleep(2400);
        const ok = findConfirmAny();
        if (!ok) { info('点了提交但没等到确认按钮，请手动确认'); return; }
        ok.click();
        info('已提交，跳下一条…');
        await sleep(2400);
        await advanceAdd();
      } catch (err) {
        info('执行失败：' + err.message);
        console.error('[批量工具] 新增页正文重编辑失败', err);
      }
    }

    document.getElementById('mb-addq-run').addEventListener('click', runOne);
    document.getElementById('mb-addq-skip').addEventListener('click', advanceAdd);
    document.getElementById('mb-addq-clear').addEventListener('click', () => { clearEditPlan(); info('队列已清空'); });

    if (plan.mode === 'harvest' && !plan.paused) {
      info('抓取源码中：第 ' + (plan.index + 1) + '/' + plan.items.length + ' 条 ' +
           (item.name || item.regname || item.verifyId));
      setTimeout(harvestAddOne, 1800);
    } else if (plan.autoRun && !plan.paused) {
      info('自动执行中：第 ' + (plan.index + 1) + '/' + plan.items.length + ' 条，1.5 秒后提交…');
      setTimeout(runOne, 1500);
    }
  }

})();
