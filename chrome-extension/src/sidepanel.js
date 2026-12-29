import { mountAssistant } from './assistant/ui.js';
import { getAuthenticatedContext } from './assistant/session.js';

const gate = document.getElementById('sidepanelGate');
const root = document.getElementById('sidepanelRoot');

async function boot() {
  try {
    await getAuthenticatedContext();
    gate.style.display = 'none';
    root.style.display = 'block';
    await mountAssistant(root, { compact: false });
  } catch (err) {
    root.style.display = 'none';
    gate.style.display = 'block';
    gate.textContent = err.message;
  }
}

boot();
