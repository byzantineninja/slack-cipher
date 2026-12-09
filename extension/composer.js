const params = new URLSearchParams(location.hash.slice(1));
const scope = params.get('scope'), composer = params.get('composer'), thread = params.get('thread') || '';
const form = document.querySelector('form'), text = document.querySelector('textarea');
const status = document.querySelector('#status'), send = document.querySelector('#send');
const encryptToggle = document.querySelector('#encrypt');
const nativeDraftPanel = document.querySelector('#native-draft');
const preview = nativeDraftPanel.querySelector('pre'), clearDraftButton = document.querySelector('#clear-native-draft');
const placeholder = params.get('placeholder')?.trim() || (thread ? '回覆對話串…' : '輸入訊息…');
function placeholderIcon(part) {
  if (typeof part.svg === 'string' && part.svg.length <= 8000 && /^<svg[\s>]/.test(part.svg)) {
    // SVG is rendered as an image, outside the extension document's DOM.
    return `data:image/svg+xml,${encodeURIComponent(part.svg)}`;
  }
  if (typeof part.src === 'string' && part.src.length <= 12000 &&
      /^data:image\/(?:svg\+xml|png|gif|webp)(?:;[^,]*)?,/i.test(part.src)) return part.src;
  try {
    const url = new URL(part.src);
    if (url.protocol === 'https:' && /^(?:[a-z0-9-]+\.)*(?:slack\.com|slack-edge\.com|slack-imgs\.com)$/.test(url.hostname)) return url.href;
  } catch {}
  return '';
}
function renderPlaceholder() {
  text.placeholder = placeholder;
  let parts;
  try { parts = JSON.parse(params.get('placeholderParts')); } catch { return; }
  if (!Array.isArray(parts)) return;
  const rich = document.querySelector('#rich-placeholder');
  let hasIcon = false;
  for (const part of parts) {
    if (typeof part === 'string') {
      rich.append(part);
    } else if (part && typeof part === 'object') {
      const src = placeholderIcon(part);
      const marker = part.marker === 'lock' || part.marker === 'hash' ? part.marker : '';
      if (!src && !marker) {
        if (typeof part.label === 'string') rich.append(part.label);
        continue;
      }
      const icon = document.createElement('span');
      icon.className = 'placeholder-icon';
      const image = `url("${src.replaceAll('"', '%22')}")`;
      if (!src && marker === 'lock') {
        icon.classList.add('placeholder-mask', 'placeholder-lock');
      } else if (!src && marker === 'hash') {
        icon.classList.add('placeholder-hash');
        icon.textContent = '#';
      } else if (part.mask === true) {
        icon.classList.add('placeholder-mask');
        icon.style.maskImage = image;
      } else {
        icon.style.backgroundImage = image;
        icon.style.backgroundPosition = part.position || 'center';
        icon.style.backgroundSize = part.size || 'contain';
      }
      rich.append(icon);
      hasIcon = true;
    }
  }
  if (hasIcon) text.parentElement.classList.add('has-rich-placeholder');
}
let busy = false, state = null, nativeDraft = '', clearingDraft = false;
function showNativeDraft(value) {
  nativeDraft = value;
  preview.textContent = value;
  nativeDraftPanel.hidden = !value.trim();
}
async function requestNativeDraft(type, expected) {
  const result = await chrome.runtime.sendMessage({type, scope, composer, expected});
  if (!result.ok) throw new Error(result.error);
  return result.draft || '';
}
clearDraftButton.addEventListener('click', async () => {
  if (busy || clearingDraft || !nativeDraft.trim()) return;
  clearingDraft = true;
  render();
  try {
    const expected = nativeDraft;
    showNativeDraft(await requestNativeDraft('clear-native-draft', expected));
    status.textContent = !nativeDraft.trim() ? '已清除 Slack 原生草稿' :
      nativeDraft === expected ? '無法清除 Slack 原生草稿' : '原生草稿已變更，請確認目前內容';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    clearingDraft = false;
    render();
    if (nativeDraftPanel.hidden) text.focus();
  }
});
function render() {
  const encrypted = encryptToggle.checked, id = state?.defaultKeyId;
  document.querySelector('#mode-title').textContent = encrypted ? (thread ? '🔒 加密回覆對話串' : '🔒 加密訊息') : (thread ? '明文回覆對話串' : '明文訊息');
  document.querySelector('#key').textContent = !scope ? '無法辨識此對話，已阻止送出' : state?.overlayVisible === false ? '覆蓋輸入框已隱藏' : !encrypted ? '這則訊息將以明文送出' : id ? `Key: ${id}` : '尚未設定金鑰：請至擴充套件設定產生或匯入金鑰';
  send.textContent = encrypted ? '加密並送出' : '明文送出';
  clearDraftButton.disabled = busy || clearingDraft;
  encryptToggle.disabled = busy;
  send.disabled = busy || clearingDraft || !state || !scope || state.overlayVisible === false || (encrypted && !id);
}
// Each main/thread composer starts encrypted; changing mode preserves its draft.
encryptToggle.addEventListener('change', () => { if (nativeDraftPanel.hidden) status.textContent = ''; render(); });
let draftWrites = Promise.resolve();
const draftKey = `draft:${composer}`;
function saveDraft(value) {
  draftWrites = draftWrites.catch(() => {}).then(() => value ?
    chrome.storage.session.set({[draftKey]:{scope,thread,text:value,updated:Date.now()}}) :
    chrome.storage.session.remove(draftKey));
  return draftWrites;
}
text.addEventListener('input', () => {
  saveDraft(text.value).catch(() => { status.textContent = '草稿備份失敗，切換頁面前請自行保存'; });
});
async function refresh() {
  try {
    const result = await chrome.runtime.sendMessage({type:'state'});
    if (!result.ok) throw new Error(result.error);
    state = result; render();
  } catch { state = null; encryptToggle.disabled = busy; status.textContent = '擴充套件已失效，請重新整理 Slack'; send.disabled = true; }
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !text.value.trim() || send.disabled) return;
  const draft = text.value;
  busy = true; text.readOnly = true; send.disabled = true; encryptToggle.disabled = true; status.textContent = encryptToggle.checked ? '加密送出中…' : '明文送出中…';
  try {
    const result = await chrome.runtime.sendMessage({type:'send', scope, composer, encrypt:encryptToggle.checked, text:draft});
    if (!result.ok) throw new Error(result.error);
    showNativeDraft('');
    text.value = ''; await saveDraft(''); status.textContent = 'Slack 已清空輸入框，請確認訊息送達';
  } catch (error) {
    status.textContent = error.message;
    try { showNativeDraft(await requestNativeDraft('native-draft')); } catch {}
  }
  finally { busy = false; text.readOnly = false; encryptToggle.disabled = false; await refresh(); }
});
text.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault(); form.requestSubmit();
  }
});
chrome.storage.onChanged.addListener((_, area) => { if (area === 'local') refresh(); });
async function initialize() {
  if (scope) {
    try {
      showNativeDraft(await requestNativeDraft('native-draft'));
      if (!nativeDraftPanel.hidden) status.textContent = 'Slack 原生輸入框有草稿或待確認密文';
    } catch { /* The send path checks the editor again. */ }
  }
  await refresh();
}
renderPlaceholder();
render();
initialize();
