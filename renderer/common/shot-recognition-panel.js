(function (root) {
  'use strict';
  function empty(grid, text = '按游戏截图键，或导入本地截图。') {
    const node = grid.ownerDocument.createElement('div');
    node.className = 'qs-empty';
    node.textContent = text;
    grid.replaceChildren(node);
  }

  function wireImport(button, { available, capture, isCurrent, report }) {
    let selecting = false;
    button.addEventListener('click', async () => {
      if (selecting || !available()) return;
      selecting = true;
      button.disabled = true;
      const current = isCurrent();
      try {
        const result = await capture();
        if (current() && result?.failed) report(result.failed + ' 张图片无法读取，请检查文件格式。');
      } catch {
        if (current()) report('导入失败，请重新选择截图。');
      } finally {
        selecting = false;
        button.disabled = !available();
      }
    });
  }

  root.SunMapShotPanel = { empty, wireImport };
})(globalThis);
