// mcmod-batch-page.js —— 由扩展 content.js 注入到页面主世界，
// 负责调用页面自己的 jQuery / tagsinput / selectpicker / CodeMirror / UEditor。
// 扩展的 content script 在隔离世界，看不到这些页面对象，所以必须由这里代劳。
(function () {
  if (window.__mbPageBridge) return;
  window.__mbPageBridge = true;

  window.addEventListener('message', function (ev) {
    if (!ev.data || !ev.data.__mbCall) return;
    var id = ev.data.__mbCall;
    var action = ev.data.action;
    var arg = ev.data.arg || {};
    var result = null;
    try {
      var jq = window.jQuery;
      if (action === 'tags') {
        var node = document.querySelector('[data-mb-key="' + arg.key + '"]');
        if (node && jq && typeof jq(node).tagsinput === 'function') {
          jq(node).tagsinput('removeAll');
          (arg.vals || []).forEach(function (v) { jq(node).tagsinput('add', v); });
          result = 'tagsinput';
        } else if (node) {
          // 插件没挂上时：模拟在可见输入框里打字 + 回车
          var wrap = node.previousElementSibling;
          if (!wrap || !wrap.classList || !wrap.classList.contains('bootstrap-tagsinput')) {
            wrap = node.parentElement && node.parentElement.querySelector('.bootstrap-tagsinput');
          }
          var inp = wrap && wrap.querySelector('input');
          if (inp) {
            (arg.vals || []).forEach(function (v) {
              inp.focus();
              inp.value = v;
              inp.dispatchEvent(new Event('input', { bubbles: true }));
              inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
              inp.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
            });
            result = 'simulated-enter';
          }
          node.value = (arg.vals || []).join(',');
          node.dispatchEvent(new Event('input', { bubbles: true }));
          node.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else if (action === 'select') {
        var sel = document.querySelector('[data-mb-key="' + arg.key + '"]');
        if (sel && jq && jq.fn && jq.fn.selectpicker) {
          jq(sel).selectpicker('val', arg.val);
          jq(sel).trigger('change');
          result = 'selectpicker';
        } else if (sel) {
          sel.value = arg.val;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          result = 'native-change';
        }
      } else if (action === 'content') {
        var out = [];
        var cm = document.querySelector('#mcmodder-htmleditor .CodeMirror');
        if (cm && cm.CodeMirror && cm.CodeMirror.setValue) {
          cm.CodeMirror.setValue(arg.val);
          out.push('cm');
        } else {
          var cms = [].slice.call(document.querySelectorAll('.CodeMirror')).filter(function (e) {
            return e.CodeMirror && e.CodeMirror.setValue;
          });
          if (cms.length) {
            cms.sort(function (a, b) { return b.getBoundingClientRect().height - a.getBoundingClientRect().height; });
            cms[0].CodeMirror.setValue(arg.val);
            out.push('cm-fallback');
          }
        }
        try {
          if (window.editor && typeof window.editor.setContent === 'function') {
            window.editor.setContent(arg.val);
            out.push('ue');
          }
        } catch (e) { /* 忽略 */ }
        result = out.join(',') || null;
      } else if (action === 'read-content') {
        var outObj = null;
        var cm2 = document.querySelector('#mcmodder-htmleditor .CodeMirror');
        if (cm2 && cm2.CodeMirror && cm2.CodeMirror.getValue) {
          outObj = { html: cm2.CodeMirror.getValue() || '', path: 'CodeMirror' };
        } else {
          var cms2 = [].slice.call(document.querySelectorAll('.CodeMirror')).filter(function (e) {
            return e.CodeMirror && e.CodeMirror.getValue;
          });
          if (cms2.length) {
            cms2.sort(function (a, b) { return b.getBoundingClientRect().height - a.getBoundingClientRect().height; });
            outObj = { html: cms2[0].CodeMirror.getValue() || '', path: 'cm-fallback' };
          }
        }
        if (!outObj) {
          try {
            if (window.editor && typeof window.editor.getContent === 'function') {
              var c = window.editor.getContent();
              if (c !== null && c !== undefined) outObj = { html: String(c), path: 'UEditor' };
            }
          } catch (e) { /* 忽略 */ }
        }
        if (!outObj) {
          var ifr = document.querySelector('#ueditor_0');
          if (ifr && ifr.contentDocument && ifr.contentDocument.body) {
            outObj = { html: ifr.contentDocument.body.innerHTML || '', path: 'ueditor-iframe' };
          }
        }
        if (!outObj) {
          var ta = document.querySelector('textarea.edui-sourcearea, .edui-sourcearea textarea, textarea[id*="source"]');
          if (ta) outObj = { html: ta.value || '', path: 'textarea-source' };
        }
        result = outObj;
      } else if (action === 'no-leave-tip') {
        // 编辑页 $(window).bind('beforeunload', () => isShowLeaveTips)；
        // 源码抓取没有提交，翻页时会被这个提示卡住。
        try { window.isShowLeaveTips = false; result = true; } catch (e) { result = false; }
      }
    } catch (e) {
      result = null;
    }
    window.postMessage({ __mbReply: id, result: result }, '*');
  });
})();
