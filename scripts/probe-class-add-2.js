// probe-class-add-2.js —— 补全 class/add 表单的 data-* 属性与动态区块结构。
//
// 用法：在已登录的 https://www.mcmod.cn/class/add/ 控制台运行。
// 会：
//   1) 下载完整页面 HTML 到下载目录（class-add-form.html）
//   2) 把全部 [data-multi-id]/[data-multi-name] 元素及其 data-* 属性复制到剪贴板
// 运行前如能把「相关链接」「模组关系」「Mod作者/开发团队」「许可协议」各点一下「添加」，结构更完整。

(() => {
  const form = document.querySelector('#edit-form') || document.documentElement;
  const attrs = (el) => {
    const o = {};
    for (const a of el.attributes) if (/^data-/.test(a.name)) o[a.name] = a.value;
    return o;
  };
  const rows = [...form.querySelectorAll('[data-multi-id], [data-multi-name], [data-multi-enable]')].map((el) => ({
    tag: el.tagName.toLowerCase(),
    id: el.id || '',
    cls: String(el.className || '').slice(0, 80),
    text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40),
    attrs: attrs(el),
  }));

  const html = '<!DOCTYPE html>\n' + document.documentElement.outerHTML;
  const blob = new Blob([html], { type: 'text/html' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'class-add-form.html';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);

  console.log('已触发下载：class-add-form.html（' + html.length + ' 字符）');
  console.log('data-* 属性清单已复制到剪贴板，直接粘贴回会话即可');
  try { copy(JSON.stringify(rows, null, 1)); } catch (e) {}
  window.__classAddAttrs = rows;
  return rows;
})();
