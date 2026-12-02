const byId = id => document.getElementById(id);
const state = { account: null, project: null, preview: null, previewBusy: null, action: null };
const agentForm = byId('agent-form');
const previewForm = byId('admin-preview-form');
const actionDialog = byId('admin-action-dialog');
const actionForm = byId('admin-action-form');

async function api(path, data) {
  const response = await fetch('/api/' + path, data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });
  if (response.status === 401) location.replace('/');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '操作失败。');
  return result;
}

function node(tag, text, className) {
  const item = document.createElement(tag);
  item.textContent = text;
  if (className) item.className = className;
  return item;
}

function report(error) {
  byId('admin-error').textContent = error.message;
}

function notice(text) {
  byId('admin-error').textContent = '';
  byId('admin-notice').textContent = text;
}

const accountPath = id => 'admin/accounts/' + id;
const projectPath = id => 'admin/projects/' + id;

function item(label, selected, action) {
  const control = node('button', label, 'nav-item');
  control.type = 'button';
  if (selected) control.setAttribute('aria-current', 'true');
  control.addEventListener('click', () => { void action().catch(report); });
  return control;
}

async function loadAccounts(select = state.account?.id) {
  const { accounts } = await api('admin/accounts');
  byId('admin-accounts').replaceChildren(...accounts.map(account =>
    item(account.name + ' · ' + account.projects + ' 个项目', account.id === select, () => loadAccounts(account.id))));
  if (!accounts.length) byId('admin-accounts').append(node('p', '暂无普通账号。', 'nav-hint'));
  const account = accounts.find(candidate => candidate.id === select);
  if (!account) {
    state.account = null;
    state.project = null;
    byId('account-detail').hidden = true;
    renderProject();
    return;
  }
  const keep = state.account?.id === account.id ? state.project?.id : null;
  state.account = account;
  state.project = null;
  renderProject();
  byId('account-detail').hidden = false;
  byId('account-name').textContent = account.name;
  byId('admin-projects').replaceChildren();
  await loadProjects(account, keep);
}

async function loadProjects(account, selected) {
  const { projects } = await api(accountPath(account.id) + '/projects');
  if (state.account !== account) return;
  function renderList(id) {
    byId('admin-projects').replaceChildren(...projects.map(project =>
      item(project.name + (project.disabledReason !== null ? ' · 已禁用' : ''), project.id === id, async () => {
        renderList(project.id);
        await selectProject(project);
      })));
    if (!projects.length) byId('admin-projects').append(node('p', '这个账号尚未创建项目。', 'nav-hint'));
  }
  const project = projects.find(candidate => candidate.id === selected);
  renderList(project?.id);
  if (project) await selectProject(project);
}

async function selectProject(project) {
  state.project = project;
  state.preview = null;
  previewForm.reset();
  renderProject();
  const preview = await api(projectPath(project.id) + '/preview');
  if (state.project === project) {
    state.preview = preview;
    renderProject();
  }
}

function renderProject() {
  const project = state.project;
  byId('project-detail').hidden = !project;
  if (!project) return;
  const disabled = project.disabledReason !== null;
  byId('admin-project-name').textContent = project.name;
  byId('admin-project-disabled').hidden = !disabled;
  byId('admin-project-disabled').textContent = disabled ? '已禁用　原因：' + project.disabledReason : '';
  byId('admin-zip').href = '/api/' + projectPath(project.id) + '/zip';
  byId('admin-disable').hidden = disabled;
  byId('admin-enable').hidden = !disabled;
  const running = state.preview?.status === 'running';
  const starting = state.preview?.status === 'starting';
  const busy = state.previewBusy === project.id;
  previewForm.hidden = disabled || running || starting;
  previewForm.querySelector('button').disabled = busy || !state.preview;
  const isCommand = previewForm.elements.mode.value === 'command';
  byId('admin-preview-command').hidden = !isCommand;
  previewForm.elements.command.required = isCommand;
  byId('admin-preview-directory').hidden = isCommand;
  const link = byId('admin-preview-link');
  link.hidden = !running;
  if (running) link.href = state.preview.url;
  else link.removeAttribute('href');
  const stop = byId('admin-stop-preview');
  stop.hidden = !running && !starting;
  stop.disabled = busy;
  byId('admin-preview-status').textContent = disabled ? '预览已禁用。' : busy ? '正在处理…' :
    running ? '预览正在运行。' : starting ? '预览正在启动。' : '预览未启动。';
}

async function previewAction(action, data) {
  const project = state.project;
  if (!project || state.previewBusy) return;
  state.previewBusy = project.id;
  renderProject();
  try {
    const preview = await api(projectPath(project.id) + '/' + action, data);
    if (state.project === project) state.preview = preview;
  } catch (error) { report(error); }
  finally {
    state.previewBusy = null;
    renderProject();
  }
}

function openAction({ title, context, label, type = 'text', value = '', required = false, submit }) {
  state.action = submit;
  actionForm.reset();
  byId('admin-action-title').textContent = title;
  byId('admin-action-context').textContent = context;
  byId('admin-action-label').textContent = label || '';
  byId('admin-action-field').hidden = !label;
  byId('admin-action-error').textContent = '';
  const input = actionForm.elements.value;
  input.type = type;
  input.value = value;
  input.required = required;
  input.autocomplete = type === 'password' ? 'new-password' : 'off';
  actionDialog.showModal();
  if (label) input.focus();
}

function accountAction(action) {
  const account = state.account;
  if (!account) return;
  const context = '账号：' + account.name;
  if (action === 'rename') return openAction({
    title: '重命名账号', context, label: '新用户名', value: account.name, required: true,
    submit: name => api(accountPath(account.id) + '/rename', { name })
  });
  if (action === 'password') return openAction({
    title: '修改密码', context, label: '新密码', type: 'password', required: true,
    submit: password => api(accountPath(account.id) + '/password', { password })
  });
  openAction({
    title: '删除账号', context: context + '。确认后将删除该账号的项目和消息。',
    submit: () => api(accountPath(account.id) + '/delete', { confirm: true })
  });
}

function projectAction(action) {
  const project = state.project;
  if (!project) return;
  const context = '项目：' + project.name;
  if (action === 'disable') return openAction({
    title: '禁用项目', context, label: '禁用原因（留空显示「未知原因」）',
    submit: reason => api(projectPath(project.id) + '/disable', { reason })
  });
  if (action === 'enable') return openAction({
    title: '解除禁用', context, submit: () => api(projectPath(project.id) + '/enable', {})
  });
  openAction({
    title: '删除项目', context: context + '。确认后将删除项目文件和消息。',
    submit: () => api(projectPath(project.id) + '/delete', { confirm: true })
  });
}

for (const [id, action] of [['rename-account', 'rename'], ['reset-password', 'password'], ['delete-account', 'delete']]) {
  byId(id).addEventListener('click', () => accountAction(action));
}
for (const [id, action] of [['admin-disable', 'disable'], ['admin-enable', 'enable'], ['admin-delete-project', 'delete']]) {
  byId(id).addEventListener('click', () => projectAction(action));
}

byId('admin-action-close').addEventListener('click', () => actionDialog.close());
actionForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = byId('admin-action-submit');
  button.disabled = true;
  byId('admin-action-error').textContent = '';
  try {
    await state.action(actionForm.elements.value.value);
    actionDialog.close();
    notice('操作已完成。');
    await loadAccounts();
  } catch (error) {
    if (actionDialog.open) byId('admin-action-error').textContent = error.message;
    else report(error);
  } finally { button.disabled = false; }
});
byId('admin-chat').addEventListener('click', async () => {
  const project = state.project;
  if (!project) return;
  try {
    const { messages } = await api(projectPath(project.id) + '/messages');
    if (state.project !== project) return;
    byId('admin-chat-title').textContent = project.name + ' · 聊天';
    const labels = { user: '用户', assistant: 'Agent', status: '状态' };
    byId('admin-messages').replaceChildren(...messages.map(entry => {
      const article = node('article', '', 'admin-chat-entry');
      article.append(node('strong', labels[entry.role] || '消息'), node('p', entry.text));
      return article;
    }));
    if (!messages.length) byId('admin-messages').append(node('p', '暂无聊天记录。', 'muted'));
    byId('admin-chat-dialog').showModal();
  } catch (error) { report(error); }
});
byId('admin-chat-close').addEventListener('click', () => byId('admin-chat-dialog').close());
previewForm.elements.mode.addEventListener('change', renderProject);
previewForm.addEventListener('submit', event => {
  event.preventDefault();
  const isCommand = previewForm.elements.mode.value === 'command';
  void previewAction('preview', isCommand ? { command: previewForm.elements.command.value }
    : { directory: previewForm.elements.directory.value });
});
byId('admin-stop-preview').addEventListener('click', () => void previewAction('preview/stop', {}));

agentForm.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await api('admin/settings', { agent: agentForm.elements.agent.value });
    notice('全局 Agent 已更新。');
  } catch (error) { report(error); }
});
byId('create-account').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const account = await api('admin/accounts', Object.fromEntries(new FormData(form)));
    form.reset();
    notice('账号已创建。');
    await loadAccounts(account.id);
  } catch (error) { report(error); }
  finally { button.disabled = false; }
});
byId('admin-logout').addEventListener('click', async () => {
  try { await api('logout', {}); location.replace('/'); }
  catch (error) { report(error); }
});

try {
  const { agents, defaultAgent } = await api('admin/settings');
  agentForm.elements.agent.replaceChildren(...agents.map(agent => {
    const option = node('option', agent.label + (agent.available ? '' : '（' + agent.reason + '）'));
    option.value = agent.id;
    option.disabled = !agent.available;
    return option;
  }));
  agentForm.elements.agent.value = defaultAgent;
  await loadAccounts();
} catch (error) { report(error); }
