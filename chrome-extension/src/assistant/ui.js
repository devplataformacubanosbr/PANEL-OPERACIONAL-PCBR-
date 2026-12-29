import { chatWithAssistant, clearChatHistory, loadChatHistory, saveChatHistory, stripClientTags } from './chat.js';
import { getAuthenticatedContext } from './session.js';

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = String(str ?? '');
  return div.innerHTML;
}

function renderMarkdownLite(text) {
  return escapeHtml(stripClientTags(text)).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
}

export async function mountAssistant(root, { compact = false } = {}) {
  if (!root) return;

  root.innerHTML = `
    <div class="ai-shell ${compact ? 'ai-shell-compact' : ''}">
      <div class="ai-toolbar">
        <div>
          <div class="ai-title">Asistente IA</div>
          <div class="ai-subtitle" id="aiContextLine">Cargando contexto...</div>
        </div>
        <div class="ai-toolbar-actions">
          ${compact ? '<button type="button" class="ai-icon-btn" id="aiOpenPanel" title="Abrir panel lateral">⧉</button>' : ''}
          <button type="button" class="ai-icon-btn" id="aiClearChat" title="Limpiar chat">⌫</button>
        </div>
      </div>
      <div class="ai-suggestions" id="aiSuggestions">
        <button type="button" data-q="¿Qué datos tiene el cliente activo?">Cliente activo</button>
        <button type="button" data-q="¿Qué campos tiene este formulario?">Este formulario</button>
        <button type="button" data-q="Rellená este formulario con el cliente activo">Autocompletar</button>
        <button type="button" data-q="Armá el enlace del formulario con el ID de lead">Enviar formulario</button>
      </div>
      <div class="ai-messages" id="aiMessages"></div>
      <form class="ai-composer" id="aiComposer">
        <textarea id="aiInput" rows="2" placeholder="Preguntá por un cliente o pedí ayuda con este formulario..."></textarea>
        <button type="submit" id="aiSend">Enviar</button>
      </form>
    </div>
  `;

  const messagesEl = root.querySelector('#aiMessages');
  const inputEl = root.querySelector('#aiInput');
  const sendBtn = root.querySelector('#aiSend');
  const composer = root.querySelector('#aiComposer');
  const contextLine = root.querySelector('#aiContextLine');
  let messages = await loadChatHistory();
  let busy = false;

  const render = () => {
    messagesEl.innerHTML = messages.map((msg) => `
      <div class="ai-msg ai-msg-${msg.role === 'user' ? 'user' : 'assistant'}">
        ${renderMarkdownLite(msg.content)}
      </div>
    `).join('');
    messagesEl.scrollTop = messagesEl.scrollHeight;
  };

  const refreshContext = async () => {
    try {
      await getAuthenticatedContext();
      const { activeClient } = await chrome.storage.local.get(['activeClient']);
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const page = tabs[0]?.title || tabs[0]?.url || 'Sin página';
      contextLine.textContent = activeClient?.nombre
        ? `${activeClient.nombre} · ${page}`
        : `Sin cliente activo · ${page}`;
    } catch (err) {
      contextLine.textContent = err.message;
    }
  };

  const setBusy = (value) => {
    busy = value;
    sendBtn.disabled = value;
    inputEl.disabled = value;
    sendBtn.textContent = value ? '...' : 'Enviar';
  };

  const send = async (text) => {
    const trimmed = String(text || '').trim();
    if (!trimmed || busy) return;
    messages = [...messages, { role: 'user', content: trimmed }];
    await saveChatHistory(messages);
    render();
    inputEl.value = '';
    setBusy(true);
    try {
      const reply = await chatWithAssistant(messages);
      messages = [...messages, { role: 'assistant', content: reply }];
    } catch (err) {
      messages = [...messages, { role: 'assistant', content: err.message || 'No pude responder ahora.' }];
    } finally {
      await saveChatHistory(messages);
      setBusy(false);
      render();
      refreshContext();
    }
  };

  composer.addEventListener('submit', (e) => {
    e.preventDefault();
    send(inputEl.value);
  });

  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send(inputEl.value);
    }
  });

  root.querySelector('#aiClearChat').addEventListener('click', async () => {
    messages = await clearChatHistory();
    render();
  });

  const openPanelBtn = root.querySelector('#aiOpenPanel');
  if (openPanelBtn) {
    openPanelBtn.addEventListener('click', async () => {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tabs[0]?.id) {
        await chrome.sidePanel.open({ tabId: tabs[0].id });
        window.close();
      }
    });
  }

  root.querySelectorAll('#aiSuggestions button').forEach((btn) => {
    btn.addEventListener('click', () => send(btn.dataset.q));
  });

  chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local' && (changes.activeClient || changes.extensionAiChatMessages)) {
      if (changes.extensionAiChatMessages?.newValue) {
        messages = changes.extensionAiChatMessages.newValue;
        render();
      }
      refreshContext();
    }
  });

  render();
  refreshContext();
}
