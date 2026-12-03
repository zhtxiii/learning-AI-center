const status = document.getElementById('launch-status');
const retry = document.getElementById('launch-retry');
const project = new URLSearchParams(location.search).get('project');

async function openPreview() {
  retry.hidden = true;
  status.textContent = '正在打开项目预览…';
  try {
    const response = await fetch('/api/projects/' + project + '/preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    const result = await response.json();
    if (response.ok && result.status === 'running') {
      location.replace(result.url);
      return;
    }
    if (response.status === 422) {
      status.textContent = '预览启动失败。请确认 AI 已生成网页，或在工作台的「预览设置」中检查启动方式。';
    } else {
      status.textContent = result.error || '预览暂不可用，请重试。';
    }
    retry.hidden = [401, 403, 404].includes(response.status);
  } catch {
    status.textContent = '暂时无法连接工作台，请重试。';
    retry.hidden = false;
  }
}

if (/^[a-f0-9-]{36}$/.test(project)) {
  retry.addEventListener('click', openPreview);
  void openPreview();
} else {
  status.textContent = '请从工作台选择一个项目再打开预览。';
}
