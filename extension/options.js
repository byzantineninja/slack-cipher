const keys = document.querySelector('#keys'), status = document.querySelector('#status');
const dialog = document.querySelector('#delete-dialog');
let deleteId = '';
async function request(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result.ok) throw new Error(result.error);
  return result;
}
function keyButton(label, id, className, fn) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.setAttribute('aria-label', `${label} ${id}`);
  action(button, fn);
  return button;
}
function keyRow(id, defaultKeyId) {
  const row = document.createElement('li');
  const name = document.createElement('code');
  const actions = document.createElement('div');
  row.className = 'key-row';
  actions.className = 'key-actions';
  name.textContent = id;
  row.append(name, actions);
  if (id === defaultKeyId) {
    const badge = document.createElement('span');
    badge.className = 'key-default';
    badge.textContent = '預設';
    name.after(badge);
  } else {
    actions.append(keyButton('設為預設', id, 'secondary', async () => {
      await request({type:'set-default', id});
      await refresh();
      status.textContent = '已更新所有對話的預設金鑰';
    }));
  }
  actions.append(keyButton('複製', id, 'secondary', async () => {
    const {value} = await request({type:'export', id});
    await navigator.clipboard.writeText(value);
    status.textContent = '金鑰已複製到剪貼簿';
  }), keyButton('刪除', id, 'danger', () => {
    deleteId = id;
    document.querySelector('#delete-warning').textContent = `確定移除金鑰 ${id}？若為預設金鑰，加密送出將暫停，直到重新選擇金鑰。`;
    dialog.showModal();
  }));
  return row;
}
async function refresh() {
  const {ids, defaultKeyId, overlayVisible} = await request({type:'state'});
  keys.replaceChildren(...ids.map(id => keyRow(id, defaultKeyId)));
  if (!ids.length) {
    const empty = document.createElement('li');
    empty.textContent = '目前沒有金鑰';
    keys.append(empty);
  }
  document.querySelector('#default-key').hidden = Boolean(defaultKeyId) || !ids.length;
  document.querySelector('#show-overlay').checked = overlayVisible !== false;
  document.querySelector('#overlay-state').textContent = overlayVisible !== false ? '已顯示覆蓋輸入框，可在輸入框內切換加密或明文' : '已隱藏覆蓋輸入框，使用 Slack 原生輸入框';
  await refreshDrafts();
}
async function refreshDrafts() {
  const entries = Object.entries(await chrome.storage.session.get(null)).filter(([key]) => key.startsWith('draft:'));
  document.querySelector('#drafts').replaceChildren(...entries.map(([,draft]) => {
    const section = document.createElement('section'), label = document.createElement('p'), text = document.createElement('textarea');
    label.textContent = draft.scope + (draft.thread ? ` / 對話串 ${draft.thread}` : ''); text.value = draft.text; text.readOnly = true; text.setAttribute('aria-label', `${draft.scope} 草稿`);
    section.append(label,text); return section;
  }));
}
chrome.storage.onChanged.addListener((_, area) => { if (area === 'session') refreshDrafts().catch(() => {}); });
function action(button, fn) {
  button.addEventListener('click', async () => {
    button.disabled = true; status.textContent = '';
    try { await fn(); } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });
}
action(document.querySelector('#create'), async () => {
  const {id} = await request({type:'create'});
  await refresh(); status.textContent = `已建立 ${id}`;
});
action(document.querySelector('#import'), async () => {
  const input = document.querySelector('#import-key');
  const {id} = await request({type:'import',value:input.value});
  input.value = ''; await refresh(); status.textContent = `已匯入 ${id}`;
});
document.querySelector('#cancel-delete').addEventListener('click', () => dialog.close());
action(document.querySelector('#confirm-delete'), async () => {
  const id = deleteId;
  await request({type:'delete-key', id});
  dialog.close(); await refresh(); status.textContent = `已移除金鑰 ${id}`;
});
refresh().catch(error => { status.textContent = error.message; });
document.querySelector('#show-overlay').addEventListener('change', async event => {
  const checkbox = event.target; checkbox.disabled = true;
  try { await request({type:'set-overlay', visible:checkbox.checked}); await refresh(); status.textContent = '覆蓋輸入框顯示設定已更新'; }
  catch (error) { checkbox.checked = !checkbox.checked; status.textContent = error.message; }
  finally { checkbox.disabled = false; }
});
