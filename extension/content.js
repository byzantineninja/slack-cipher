(() => {
  const EDITOR = '.ql-editor[contenteditable="true"]';
  const ROOT = '[data-qa="message_input_container"], .p-message_input';
  const THREAD = '.p-thread_view, .p-thread_flexpane, .p-threads_view__thread, [data-qa="thread_view"], [data-qa="thread_flexpane"]';
  const CONVERSATION = '.p-view_contents';
  const MESSAGE = '[data-qa="message-text"], .c-message_kit__text';
  const PLACEHOLDER = '.ql-placeholder, [class*="texty_input__placeholder"], [data-qa="texty_placeholder"], [data-qa="texty_input_placeholder"]';
  const LOCK_ICON = [
    '[class*="icon--lock"]', '[class*="icon--channel-private"]', '[data-icon="lock"]', '[data-icon="lock-small"]',
    '[data-qa="lock"]', '[data-qa*="channel_lock"]', '[data-qa*="private_channel_icon"]', '[data-qa="private-channel-icon"]',
    'use[href*="lock"]', 'use[xlink\\:href*="lock"]'
  ].join(', ');
  const HASH_ICON = [
    '[class*="icon--channel"]', '[class*="icon--hashtag"]', '[class*="icon--hash"]',
    '[data-icon="channel"]', '[data-icon="hashtag"]', '[data-icon="hash"]',
    '[data-qa="channel_hash"]', 'use[href*="hashtag"]', 'use[href*="hash"]'
  ].join(', ');
  const CHANNEL_HEADER = '.p-view_header__channel_title, [data-qa="channel_header"], [data-qa="channel_name"], [data-qa="channel_name_button"]';
  const SEND = '[data-qa="texty_send_button"]';
  const composers = new Map();
  const rendered = new Map();
  let route = '', scheduled = false, overlayVisible = true, stopped = false;
  let extensionId, composerUrl, scanTimer, pollTimer, observer;
  const reloadMessage = 'Slack Cipher 已更新或停用，請先複製未送出草稿，再重新整理 Slack。';
  function invalidate() {
    if (stopped) return;
    stopped = true; scheduled = false;
    clearTimeout(scanTimer); clearInterval(pollTimer); observer?.disconnect();
    window.removeEventListener('popstate', schedule);
    restoreMessages();
    const notice = document.createElement('div'); notice.className = 'slackenc-reload-notice'; notice.setAttribute('role','alert');
    const text = document.createElement('span'); text.textContent = reloadMessage;
    const button = document.createElement('button'); button.textContent = '重新整理 Slack';
    button.addEventListener('click', () => location.reload());
    notice.append(text,button); document.documentElement.append(notice);
  }
  function runtimeAvailable() {
    if (stopped) return false;
    try { if (extensionId && chrome.runtime.id === extensionId) return true; } catch {}
    invalidate(); return false;
  }
  function workspace() { return location.pathname.match(/^\/client\/(T[A-Z0-9]+)(?:\/|$)/)?.[1] || ''; }
  function currentScope() {
    const match = location.pathname.match(/^\/client\/(T[A-Z0-9]+)\/([CDG][A-Z0-9]+)(?:\/|$)/);
    return match ? `${match[1]}/${match[2]}` : '';
  }
  function composerRoot(editor) {
    // Thread composers need not have the main channel's p-message_input wrapper.
    for (let node = editor.parentElement; node && node !== document.body; node = node.parentElement) {
      if (node.querySelectorAll(EDITOR).length !== 1) return null;
      if (node.querySelector(SEND)) return node;
    }
    return null;
  }
  function context(node) {
    let pane = node.closest(THREAD);
    if (!pane) {
      // New threads may expose only the root timestamp link, without thread_ts.
      // Require a composer in the pane so links inside message text cannot define it.
      for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const editors = parent.querySelectorAll(EDITOR).length;
        if (editors > 1 || parent.matches(ROOT) || parent.querySelector(ROOT)) break;
        if (editors === 1 && parent.querySelector('a[href*="/archives/"][href*="/p"]')) { pane = parent; break; }
      }
    }
    if (pane) {
      const targets = new Map();
      for (const link of pane.querySelectorAll('a[href*="/archives/"]')) {
        let url;
        try { url = new URL(link.getAttribute('href'), location.href); } catch { continue; }
        const channel = url.pathname.match(/^\/archives\/([CDG][A-Z0-9]+)\//)?.[1];
        const thread = url.searchParams.get('thread_ts');
        if (channel && /^\d+\.\d+$/.test(thread || '')) {
          targets.set(`${channel}/${thread}`, {scope:`${workspace()}/${channel}`,thread,pane});
        }
      }
      if (!targets.size) {
        const link = pane.querySelector('a[href*="/archives/"][href*="/p"]');
        const match = link?.getAttribute('href').match(/\/archives\/([CDG][A-Z0-9]+)\/p(\d{10})(\d{6})(?:[?#]|$)/);
        if (match) targets.set('root', {scope:`${workspace()}/${match[1]}`,thread:`${match[2]}.${match[3]}`,pane});
      }
      // An unidentifiable or mixed thread pane must never fall back to the main channel.
      return workspace() && targets.size === 1 ? [...targets.values()][0] : null;
    }
    if (node.matches(EDITOR) && !node.closest(ROOT)) return null;
    pane = node.closest(CONVERSATION);
    if (pane) {
      const channels = new Set();
      for (const message of pane.querySelectorAll('[data-qa="message_container"]')) {
        // Keep nested conversations, threads and message text outside this pane's identity.
        if (message.closest(CONVERSATION) !== pane || message.closest(THREAD) || message.closest(MESSAGE)) continue;
        const channel = message.getAttribute('data-msg-channel-id');
        if (!/^[CDG][A-Z0-9]+$/.test(channel || '')) return null;
        channels.add(channel);
      }
      if (channels.size) {
        return workspace() && channels.size === 1 ? {scope:`${workspace()}/${[...channels][0]}`,thread:'',pane} : null;
      }
      // An empty sidebar must not borrow the main route's conversation.
      if (pane.matches('[role="dialog"]')) return null;
    }
    const scope = currentScope();
    return scope ? {scope,thread:'',pane} : null;
  }
  function sameContext(item) {
    const next = context(item.editor);
    return !next ? !item.scope : next.scope === item.scope && next.thread === item.thread && next.pane === item.pane;
  }
  async function request(message) {
    if (!runtimeAvailable()) throw new Error(reloadMessage);
    try {
      const result = await chrome.runtime.sendMessage(message);
      if (!runtimeAvailable()) throw new Error(reloadMessage);
      if (!result?.ok) throw new Error(result?.error || '擴充套件無回應');
      return result;
    } catch (error) {
      if (/extension context invalidated/i.test(error.message) || !runtimeAvailable()) { invalidate(); throw new Error(reloadMessage); }
      throw error;
    }
  }
  function removeComposer({root, host, editor, frame, toggle}) {
    root.classList.remove('slackenc-secure');
    editor.classList.remove('slackenc-editor-covered');
    host.classList.remove('slackenc-editor-host');
    frame.remove();
    toggle.remove();
  }
  function restoreComposers() {
    for (const item of composers.values()) removeComposer(item);
    composers.clear();
  }
  function restoreMessages() {
    for (const [node, record] of rendered) { node.classList.remove('slackenc-hidden'); record.view.remove(); }
    rendered.clear();
  }
  function nativeDraft(editor) {
    const covered = editor.classList.contains('slackenc-editor-covered') && !editor.classList.contains('slackenc-editing');
    if (covered) editor.classList.add('slackenc-editing');
    try {
      return editor.innerText ?? editor.textContent;
    } finally {
      if (covered) editor.classList.remove('slackenc-editing');
    }
  }
  function selectEditor(editor) {
    editor.focus();
    const selection = window.getSelection(), range = document.createRange();
    range.selectNodeContents(editor);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  function channelIcon(node) {
    if (node.matches(LOCK_ICON)) return 'lock';
    if (node.matches(HASH_ICON)) return 'hash';
    const symbol = node.querySelector('use');
    if (symbol?.matches(LOCK_ICON)) return 'lock';
    if (symbol?.matches(HASH_ICON)) return 'hash';
    return '';
  }
  function placeholderParts(node) {
    if (!node) return [];
    if (node.nodeType === Node.TEXT_NODE) return [node.textContent];
    if (!(node instanceof Element)) return [];
    const marker = channelIcon(node);
    if (node.namespaceURI === 'http://www.w3.org/2000/svg' && node.localName === 'svg') {
      if (marker && node.querySelector('use')) return [{marker}];
      const svg = new XMLSerializer().serializeToString(node);
      const label = node.getAttribute('aria-label') || '';
      return svg.length <= 8000 ? [{svg,label,marker}] : [label];
    }
    if (node instanceof HTMLImageElement) return [{src:node.currentSrc || node.src,label:node.alt}];
    if (node.matches('[data-stringify-emoji], [class*="emoji"], [class*="icon"]')) {
      const style = getComputedStyle(node);
      const background = style.backgroundImage.match(/^url\("?(.*?)"?\)$/)?.[1];
      const mask = style.maskImage?.match(/^url\("?(.*?)"?\)$/)?.[1];
      const label = node.getAttribute('aria-label') || '';
      if (background) return [{src:background,label,marker,position:style.backgroundPosition,size:style.backgroundSize}];
      if (mask) return [{src:mask,label,marker,mask:true}];
    }
    const children = Array.from(node.childNodes).flatMap(placeholderParts);
    return marker && !children.some(part => typeof part === 'object') ? [{marker}, ...children] : children;
  }
  function headerChannelMarker(placeholder, root, target) {
    if (!target?.scope || target.thread || !/\/[CG]/.test(target.scope)) return null;
    const name = placeholder.match(/[^\s]+$/)?.[0];
    if (!name || name.startsWith('#')) return null;
    // Slack exposes the public channel prefix in the header's accessible name.
    const pane = target.pane || root.closest(CONVERSATION);
    const searchRoot = target.scope === currentScope() && !pane?.matches('[role="dialog"]') ? document : pane;
    if (!searchRoot) return null;
    const selector = `${CHANNEL_HEADER}, :is(.p-view_header, [role="toolbar"]) [aria-label]`;
    for (const header of searchRoot.querySelectorAll(selector)) {
      if (header.closest(THREAD) || header.closest(EDITOR) || header.closest(MESSAGE)) continue;
      if (searchRoot === document && header.closest('[role="dialog"]')) continue;
      if (pane && header.closest(CONVERSATION) && header.closest(CONVERSATION) !== pane) continue;
      const labelledBy = (header.getAttribute('aria-labelledby') || '').split(/\s+/)
        .map(id => document.getElementById(id)?.textContent || '').join(' ');
      const label = header.getAttribute('aria-label') || labelledBy.trim() || header.textContent.trim();
      if (!label) continue;
      const tokens = label.split(/\s+/);
      if (tokens.includes(`#${name}`)) return {marker:'hash',name};
      if ((tokens.includes(name) || header.textContent.trim() === name) &&
          (header.matches(LOCK_ICON) || header.querySelector(LOCK_ICON))) return {marker:'lock',name};
    }
    return null;
  }
  function composerPlaceholderParts(nativePlaceholder, placeholder, root, editor, target) {
    const parts = placeholderParts(nativePlaceholder);
    if (parts.some(part => part?.marker) || /(?:^|\s)#\S/.test(nativePlaceholder?.textContent || '')) return parts;
    if (!placeholder || target?.thread || /\/D/.test(target?.scope || '') || /(?:^|\s)#\S/.test(placeholder)) return parts;
    const icon = [...root.querySelectorAll(`${LOCK_ICON}, ${HASH_ICON}`)].find(node => !editor.contains(node));
    const channel = icon ? {marker:channelIcon(icon),name:placeholder.match(/[^\s]+$/)?.[0]} :
      headerChannelMarker(placeholder, root, target);
    if (!channel?.marker || !channel.name) return parts;
    const message = parts.length ? parts : [placeholder];
    const index = message.findLastIndex(part => typeof part === 'string' && part.trimEnd().endsWith(channel.name));
    if (index === -1) return message;
    const part = message[index], offset = part.lastIndexOf(channel.name);
    return [...message.slice(0,index), part.slice(0,offset), {marker:channel.marker}, part.slice(offset), ...message.slice(index+1)];
  }
  function installComposers() {
    for (const [id,item] of composers) {
      if (!item.root.contains(item.editor) || !item.frame.isConnected ||
          item.frame.parentElement !== item.host || item.toggle.parentElement !== item.host ||
          item.editor.parentElement !== item.host || !sameContext(item)) {
        removeComposer(item);
        composers.delete(id);
      }
    }
    if (!workspace() || !overlayVisible) { restoreComposers(); return; }
    document.querySelectorAll(EDITOR).forEach(editor => {
      const root = composerRoot(editor);
      if (!root || [...composers.values()].some(item => item.root === root)) return;
      const target = context(editor);
      const id = crypto.randomUUID();
      const frame = document.createElement('iframe');
      frame.className = 'slackenc-frame'; frame.title = target?.thread ? 'Slack Cipher 對話串安全輸入框' : 'Slack Cipher 安全輸入框';
      const host = editor.parentElement;
      const nativePlaceholder = root.querySelector(PLACEHOLDER);
      const placeholder = nativePlaceholder?.textContent.trim() || editor.getAttribute('data-placeholder') ||
        editor.getAttribute('aria-placeholder') || host.getAttribute('data-placeholder') || '';
      const params = new URLSearchParams({scope:target?.scope || '', thread:target?.thread || '', composer:id, placeholder});
      const parts = composerPlaceholderParts(nativePlaceholder, placeholder, root, editor, target);
      if (parts.some(part => typeof part === 'object')) params.set('placeholderParts', JSON.stringify(parts));
      frame.src = composerUrl + '#' + params;
      frame.id = `slackenc-${id}`;

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'slackenc-composer-toggle';
      toggle.setAttribute('aria-controls', frame.id);
      const item = {root,editor,host,frame,toggle,scope:target?.scope || '',thread:target?.thread || '',pane:target?.pane || null};
      function setExpanded(expanded) {
        frame.classList.toggle('slackenc-hidden', !expanded);
        host.classList.toggle('slackenc-editor-host', expanded);
        root.classList.toggle('slackenc-secure', expanded);
        editor.classList.toggle('slackenc-editor-covered', expanded);
        toggle.textContent = expanded ? '−' : '🔒';
        toggle.title = expanded ? '收合安全輸入框，使用 Slack 原生輸入框' : '展開安全輸入框';
        toggle.setAttribute('aria-label', toggle.title);
        toggle.setAttribute('aria-expanded', String(expanded));
      }
      toggle.addEventListener('click', event => {
        event.stopPropagation();
        if (root.classList.contains('slackenc-sending') || !sameContext(item)) return;
        const expanded = frame.classList.contains('slackenc-hidden');
        setExpanded(expanded);
        if (expanded) frame.focus();
        else editor.focus();
      });
      setExpanded(true);
      editor.after(frame, toggle);
      composers.set(id, item);
    });
  }
  function readMessages() {
    for (const [node,record] of rendered) {
      if (!node.isConnected || node.textContent !== record.source || record.scope !== context(node)?.scope) {
        node.classList.remove('slackenc-hidden'); record.view.remove(); rendered.delete(node);
      }
    }
    document.querySelectorAll(MESSAGE).forEach(node => {
      if (rendered.has(node) || node.closest(ROOT) || node.closest(EDITOR) || node.parentElement?.closest(MESSAGE)) return;
      const source = node.textContent;
      const wire = source.trim();
      if (!/^(?:⚿:|[\u3400-\u4dbf])/.test(wire)) return;
      const view = document.createElement('div'); view.className = 'slackenc-plaintext'; view.textContent = '🔒 解密中…';
      const target = context(node);
      if (!target) return;
      const record = {source,view,scope:target.scope}; rendered.set(node,record);
      node.classList.add('slackenc-hidden'); node.after(view);
      request({type:'decrypt',text:wire,scope:target.scope}).then(result => {
        if (rendered.get(node) !== record || node.textContent !== source || context(node)?.scope !== record.scope) return;
        view.textContent = result.text; view.title = '已在本機解密';
      }).catch(error => {
        if (rendered.get(node) !== record) return;
        // Keep the ciphertext available when a key is missing or verification fails.
        node.classList.remove('slackenc-hidden'); view.className = 'slackenc-error'; view.textContent = `🔒 ${error.message}`;
      });
    });
  }
  function scan() {
    scheduled = false;
    if (!runtimeAvailable()) return;
    const nextRoute = location.pathname;
    if (route !== nextRoute) { restoreComposers(); restoreMessages(); route = nextRoute; }
    installComposers();
    if (workspace()) readMessages();
  }
  function schedule() { if (!stopped && !scheduled) { scheduled = true; scanTimer = setTimeout(scan, 100); } }
  // Prevent native input from interfering while Slack handles an extension delivery.
  for (const type of ['keydown','beforeinput','paste','drop','click','submit']) {
    document.addEventListener(type, event => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      if (event.target.closest('.slackenc-sending') || event.target.closest(SEND)?.closest('.slackenc-secure')) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, true);
  }
  const onMessage = (message, sender, respond) => {
    if (sender.id !== extensionId) return;
    const reply = result => { try { respond(result); } catch { invalidate(); } };
    if (!runtimeAvailable()) { reply({ok:false,error:reloadMessage}); return; }
    if (message.type === 'settings-changed') {
      overlayVisible = message.overlayVisible !== false;
      if (!overlayVisible) restoreComposers();
      restoreMessages(); schedule(); reply({ok:true}); return;
    }
    if (!['deliver', 'native-draft', 'clear-native-draft'].includes(message.type)) return;
    const item = composers.get(message.composer);
    if (!overlayVisible || !item || !item.scope || !item.frame.isConnected || item.frame.classList.contains('slackenc-hidden') ||
        item.root.classList.contains('slackenc-sending') ||
        item.scope !== message.scope || !item.root.contains(item.editor) || !sameContext(item)) {
      reply({ok:false,error:'頻道或輸入框已變更，草稿已保留'});
      return;
    }
    if (message.type !== 'deliver') {
      const draft = nativeDraft(item.editor);
      if (message.type === 'native-draft' || !draft.trim() || draft !== message.expected) {
        reply({ok:true,draft});
        return;
      }
      item.editor.classList.add('slackenc-editing');
      try {
        selectEditor(item.editor);
        if (!item.root.contains(item.editor) || !sameContext(item)) throw new Error('頻道或輸入框已變更');
        if (nativeDraft(item.editor) === draft) document.execCommand('delete');
        reply({ok:true,draft:nativeDraft(item.editor)});
      } catch {
        reply({ok:false,error:'無法清除 Slack 原生草稿'});
      } finally {
        item.editor.classList.remove('slackenc-editing');
        item.frame.focus();
      }
      return;
    }
    async function deliver() {
      if (typeof message.encrypted !== 'boolean' || typeof message.text !== 'string' || !message.text.trim()) throw new Error('無效的訊息送出模式');
      if (message.encrypted && !/^(?:⚿:[A-Za-z0-9]{12}:[\u4e00-\u8dff]+[\u4e00-\u4e0d]|[\u3400-\u4dbf]{13}[\u4e00-\u8dff]+[\u3400-\u4dbf])$/.test(message.text)) throw new Error('拒絕傳送非密文');
      if (nativeDraft(item.editor).trim()) throw new Error('Slack 原生輸入框有草稿或待確認密文。請先確認下方草稿內容，再清除或到 Slack 原生輸入框處理');
      try {
        item.root.classList.add('slackenc-sending');
        item.editor.classList.add('slackenc-editing');
        selectEditor(item.editor);
        // execCommand updates Slack's contenteditable model and emits its input event.
        if (!document.execCommand('insertText', false, message.text)) throw new Error('無法填入 Slack 輸入框');
        await new Promise(resolve => setTimeout(resolve, 100));
        if (!runtimeAvailable()) throw new Error(reloadMessage);
        if (!overlayVisible || !item.frame.isConnected || !sameContext(item) || !item.editor.isConnected || (item.editor.innerText ?? item.editor.textContent).trim() !== message.text.trim()) throw new Error('Slack 輸入內容不符，已停止送出');
        const button = item.root.querySelector(SEND);
        if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') throw new Error('找不到可用的 Slack 送出按鈕');
        button.click();
        // A click is not an acknowledgement: wait for Slack to consume the draft.
        for (let i = 0; i < 40; i++) {
          await new Promise(resolve => setTimeout(resolve, 100));
          if (!runtimeAvailable()) throw new Error(reloadMessage);
          if (!sameContext(item) || !item.editor.isConnected) throw new Error('頁面已切換，請確認是否送達，避免重複送出');
          if (!item.editor.textContent.trim()) return;
        }
        throw new Error('Slack 尚未清空密文草稿，請確認是否送達；不會自動重送');
      } finally {
        item.root.classList.remove('slackenc-sending');
        item.editor.classList.remove('slackenc-editing');
        item.frame.focus();
      }
    }
    deliver().then(() => reply({ok:true}), error => reply({ok:false,error:error.message}));
    return true;
  };
  async function refresh() {
    try { const state = await request({type:'state'}); overlayVisible = state.overlayVisible !== false; restoreMessages(); schedule(); }
    catch { /* Composer delivery requires a response from the worker. */ }
  }
  try {
    extensionId = chrome.runtime.id;
    composerUrl = chrome.runtime.getURL('composer.html');
    if (!runtimeAvailable()) return;
    chrome.runtime.onMessage.addListener(onMessage);
  } catch { invalidate(); return; }
  observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, {childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['href','data-msg-channel-id']});
  window.addEventListener('popstate', schedule);
  pollTimer = setInterval(schedule, 1000);
  schedule();
  refresh();
})();
