// probe-class-add.js —— 在 MC百科「添加模组」页（需登录）控制台跑，探测表单结构。
//
// 用法：
//   1. 登录后打开 https://www.mcmod.cn/class/add/
//   2. 如有「源代码编辑器」开关，先点一下切到源代码编辑器（花海脚本提供的也点）
//   3. F12 → Console → 粘贴本文件全部内容 → 回车
//   4. 结果 JSON 自动复制到剪贴板，直接贴回会话即可
//   若字段分标签页异步加载，请把每个标签页都点一遍再运行一次。

(() => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const cls = (el) => clean(typeof (el && el.className) === 'string' ? el.className : '').slice(0, 100);
  const vis = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const form = document.querySelector('#edit-form') || document.body;

  const labelOf = (el) => {
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l) return clean(l.textContent).slice(0, 80);
    }
    const wrap = el.closest('label');
    if (wrap) return clean(wrap.textContent).slice(0, 80);
    const box = el.closest('.form-group, .row, .mb-3, li, tr, .common-rowlist-block, .edit-block, .input-group') || el.parentElement;
    const t = box && box.querySelector(':scope > .title, :scope > label, :scope > .control-label, :scope > strong, th, dt, legend, h3, h4');
    return clean(t && t.textContent).slice(0, 80);
  };

  // ① 全部输入控件（隐藏的也保留，方便看字段是否被放进 DOM）
  const fields = [];
  form.querySelectorAll('input, select, textarea').forEach((el) => {
    if (el.type === 'hidden' && /token|csrf/i.test((el.name || '') + el.id)) return; // 不打印防伪 token
    const row = {
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      name: el.getAttribute('name') || '',
      multiId: el.getAttribute('data-multi-id') || '',
      type: el.getAttribute('type') || '',
      cls: cls(el),
      label: labelOf(el),
      placeholder: el.getAttribute('placeholder') || '',
      value: (el.type === 'checkbox' || el.type === 'radio') ? el.checked
        : (el.tagName === 'SELECT' ? el.value : (el.value || '').slice(0, 60)),
      required: !!el.required,
      disabled: !!el.disabled,
      visible: vis(el),
      parent: ((el.parentElement && el.parentElement.id) || '') + ' / ' + cls(el.parentElement),
    };
    if (el.tagName === 'SELECT') {
      row.options = [...el.options].map((o) => ({ value: o.value, text: clean(o.textContent), selected: o.selected }));
    }
    fields.push(row);
  });

  // ② 单选/复选组
  const groups = [];
  form.querySelectorAll('input[type=checkbox], input[type=radio]').forEach((el) => {
    const box = el.closest('.form-group, .row, .mb-3, li, tr, .common-rowlist-block, .edit-block, .input-group') || el.parentElement;
    const key = (box && (box.id || cls(box))) || 'unknown';
    let g = groups.find((x) => x.key === key);
    if (!g) { g = { key, title: labelOf(el), items: [] }; groups.push(g); }
    g.items.push({
      text: clean(el.closest('label') ? el.closest('label').textContent : (el.parentElement && el.parentElement.textContent)).slice(0, 60),
      value: el.value,
      checked: el.checked,
      id: el.id || '',
      name: el.getAttribute('name') || '',
    });
  });

  // ③ data-multi-id 专用清单
  const multi = [...document.querySelectorAll('[data-multi-id]')].map((el) => ({
    id: el.getAttribute('data-multi-id'),
    tag: el.tagName.toLowerCase(),
    type: el.getAttribute('type') || '',
    limit: el.getAttribute('data-limit-type') || '',
    value: (el.value || '').slice(0, 30),
    label: labelOf(el),
  }));

  // ④ 按钮 / 链接（用来找上传、添加关系、切换编辑器、提交）
  const buttons = [...form.querySelectorAll('button, a[href], input[type=button], input[type=submit], .btn')].map((el) => ({
    tag: el.tagName.toLowerCase(),
    id: el.id || '',
    text: clean(el.textContent || el.value || '').slice(0, 40),
    cls: cls(el),
    href: el.getAttribute('href') || '',
    onclick: (el.getAttribute('onclick') || '').slice(0, 120),
    visible: vis(el),
  })).filter((b) => b.id || b.text);

  // ⑤ 区块标题
  const sections = [...form.querySelectorAll('.title, legend, h1, h2, h3, h4, h5, strong, .block-title, .panel-title, [class*="title"]')].map((el) => ({
    tag: el.tagName.toLowerCase(),
    id: el.id || '',
    cls: cls(el),
    text: clean(el.textContent).slice(0, 80),
  })).filter((s) => s.text).slice(0, 120);

  // ⑥ 编辑器相关（UEditor / CodeMirror / 花海脚本的源代码编辑器）
  const editors = {
    textareas: [...form.querySelectorAll('textarea')].map((el) => ({
      id: el.id || '', name: el.getAttribute('name') || '', cls: cls(el), visible: vis(el), parent: cls(el.parentElement),
    })),
    hasUEditor: !!window.UE, hasCodeMirror: !!window.CodeMirror, hasTinyMCE: !!window.tinyMCE,
    codeMirrorNodes: document.querySelectorAll('.CodeMirror').length,
    editorEls: [...document.querySelectorAll('[id*="editor" i], textarea[name*="content" i], [class*="editor"]')].slice(0, 40).map((el) => ({
      tag: el.tagName.toLowerCase(), id: el.id || '', name: el.getAttribute('name') || '', cls: cls(el), visible: vis(el),
    })),
    sourceBtns: [...document.querySelectorAll('button, a, span, label, .btn')].filter((el) => /源代码|Markdown|源稿|编辑器|批量|导入/.test(el.textContent || '')).slice(0, 30).map((el) => ({
      tag: el.tagName.toLowerCase(), id: el.id || '', text: clean(el.textContent).slice(0, 40), cls: cls(el),
    })),
  };

  const report = {
    url: location.href,
    title: document.title,
    formId: form.id || '',
    fieldCount: fields.length,
    fields, groups, multi, buttons, sections, editors,
  };
  const json = JSON.stringify(report, null, 1);
  window.__classAddProbe = report;
  window.__classAddProbeJson = json;

  console.log('%c[class/add 表单探查]', 'font-weight:bold;color:#09f', report);
  console.log('%c[字段表]', 'font-weight:bold');
  console.table(fields.map(({ options, ...r }) => r));
  console.log('%c[multi-id]', 'font-weight:bold', multi);
  console.log('%c[按钮/区块]', 'font-weight:bold', buttons, sections);
  console.log('%c[编辑器]', 'font-weight:bold', editors);
  try { copy(json); console.log('%c已把完整 JSON 复制到剪贴板，直接粘贴回会话即可', 'color:#0a0'); }
  catch (e) { console.log('复制失败，可手动执行 copy(window.__classAddProbeJson)'); }
  return report;
})();
